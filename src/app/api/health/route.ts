import { NextResponse } from "next/server";
import { accessSync, constants, statfsSync, statSync } from "node:fs";
import path from "node:path";
import { backupDirectory } from "@/lib/backups";
import { verifyBankKeyReadiness } from "@/lib/hrBank";
import { prisma } from "@/lib/prisma";
import packageJson from "../../../../package.json";

// Never cache a liveness/database probe.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

function checkJwtConfigured(): boolean {
  const secret = (process.env.JWT_SECRET || "").trim();
  if (secret.length < 32) return false;
  return !/super-secret-care-key|change-in-production/i.test(secret);
}

function volume(dir: string, mayCreate = false) {
  // Upload subfolders and the backup folder are created lazily.
  try {
    let parent=dir;
    while (true) {
      try { if (!statSync(parent).isDirectory()) throw Error(); break; }
      catch (e) {
        if (!mayCreate || (e as NodeJS.ErrnoException).code !== "ENOENT" || parent===path.dirname(parent)) throw e;
        parent=path.dirname(parent);
      }
    }
    accessSync(parent, constants.R_OK | constants.W_OK | constants.X_OK);
    const { bavail,bsize }=statfsSync(parent);
    return { writable: true, free: bavail*bsize };
  } catch { return { writable: false, free: 0 }; }
}

export async function GET() {
  const startedAt = Date.now();
  const uptimeSeconds = Math.round(process.uptime());
  const base = {
    app: "care-web",
    version: packageJson.version,
    uptime: uptimeSeconds,
    uptimeSeconds,
    timestamp: new Date().toISOString(),
  };

  try {
    await prisma.$queryRaw`SELECT timerId FROM TimerEvent LIMIT 1`;
    await prisma.$queryRaw`SELECT deletedAt FROM ClinicalNote LIMIT 1`;
    await prisma.$queryRaw`SELECT status FROM DvtSession LIMIT 1`;
    await prisma.$queryRaw`SELECT registrationNumber FROM MedicalDocument LIMIT 1`;
    const jwtOk = checkJwtConfigured();
    const dir = path.resolve(process.env.CARE_UPLOAD_DIR || "uploads");
    const uploads = volume(dir);
    const docs = volume(path.resolve(process.env.CARE_MEDICAL_DOCS_DIR || path.join(dir, "medical-documents")),true);
    const backups = volume(backupDirectory(),true);
    const uploadsOk = uploads.writable;
    const storage = { uploadsWritable: uploadsOk, documentsWritable: docs.writable, backupsWritable: backups.writable,
      spaceAvailable: Math.min(uploads.free, docs.free, backups.free) > 100*1024**2 };
    await prisma.$queryRaw`SELECT occurrenceKey, stockDeducted, restockHistoryId FROM TaskLog LIMIT 1`;
    await prisma.$queryRaw`SELECT status FROM BackupJob LIMIT 1`;
    await prisma.$queryRaw`SELECT jobId FROM BackupDownload LIMIT 1`;
    await prisma.$queryRaw`SELECT reminderDays FROM BackupPreference LIMIT 1`;
    let hrSchemaReady = false;
    try {
      await prisma.$queryRaw`SELECT id FROM Personnel LIMIT 1`;
      await prisma.$queryRaw`SELECT id FROM DailySalaryRate LIMIT 1`;
      await prisma.$queryRaw`SELECT key FROM HrIdempotency LIMIT 1`;
      await prisma.$queryRaw`SELECT dueMonth FROM LoanInstallment LIMIT 1`;
      await prisma.$queryRaw`SELECT settlementDate FROM FinalSettlement LIMIT 1`;
      await prisma.$queryRaw`SELECT calculationMode, carryForwardDebt FROM PayrollRecord LIMIT 1`;
      hrSchemaReady = true;
    } catch {
      hrSchemaReady = false;
    }
    const bankKey = await verifyBankKeyReadiness();
    const hr = {
      schemaReady: hrSchemaReady,
      bankKeyConfigured: bankKey.configured,
      bankKeyDistinct: bankKey.distinctFromJwt,
      bankKeyVerified: bankKey.verifiedAgainstRecords,
      ready: hrSchemaReady && bankKey.ready,
    };
    if (!jwtOk || !uploadsOk || !hr.ready) {
      return NextResponse.json(
        { ...base, status: "error", auth: { configured: jwtOk }, storage, hr },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        ...base,
        status: "ok",
        db: { status: "up", latencyMs: Date.now() - startedAt },
        storage,
        hr,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Health check database ping failed:", error);
    return NextResponse.json(
      {
        ...base,
        status: "error",
        db: { status: "down" },
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}
