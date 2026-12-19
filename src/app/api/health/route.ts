import { NextResponse } from "next/server";
import { accessSync, constants } from "node:fs";
import path from "node:path";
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

function checkUploadsWritable(): boolean {
  try {
    const dir = path.resolve(process.env.CARE_UPLOAD_DIR || "uploads");
    accessSync(dir, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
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
    const uploadsOk = checkUploadsWritable();
    await prisma.$queryRaw`SELECT occurrenceKey, stockDeducted, restockHistoryId FROM TaskLog LIMIT 1`;
    await prisma.$queryRaw`SELECT status FROM BackupJob LIMIT 1`;
    await prisma.$queryRaw`SELECT jobId FROM BackupDownload LIMIT 1`;
    await prisma.$queryRaw`SELECT reminderDays FROM BackupPreference LIMIT 1`;
    if (!jwtOk || !uploadsOk) {
      return NextResponse.json(
        { ...base, status: "error", auth: { configured: jwtOk }, storage: { uploadsWritable: uploadsOk } },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        ...base,
        status: "ok",
        db: { status: "up", latencyMs: Date.now() - startedAt },
        storage: { uploadsWritable: uploadsOk },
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
