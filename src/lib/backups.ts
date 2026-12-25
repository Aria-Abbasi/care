import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, statfs, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { comparePassword, getUserFromRequest } from "./auth";
import { verifyBankKeyReadiness } from "./hrBank";
import { prisma } from "./prisma";
import pkg from "../../package.json";

export const error = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
export const hour = 3600000;
const attempts = new Map<string, { until: number; count: number }>();

export type BackupAuditAction =
  | "backup_requested"
  | "backup_succeeded"
  | "backup_failed"
  | "backup_downloaded"
  | "verification_succeeded"
  | "verification_failed";

export async function recordBackupAudit(entry: {
  jobId?: string | null;
  ownerId: string;
  actor: string;
  action: BackupAuditAction;
  outcome: "ok" | "failed";
  detail?: string | null;
}) {
  const safeDetail = entry.detail ? entry.detail.slice(0, 120).replace(/[\r\n\0]/g, " ") : null;
  try {
    await prisma.backupAudit.create({
      data: {
        jobId: entry.jobId ?? null,
        ownerId: entry.ownerId,
        actor: entry.actor,
        action: entry.action,
        outcome: entry.outcome,
        detail: safeDetail,
      },
    });
  } catch {
    console.error("Backup audit write failed");
  }
}

export async function authorize(request: NextRequest, password: unknown) {
  const user = await getUserFromRequest(request);
  if (!user) return error("دوباره وارد شوید.", 401);
  if (user.role !== "ADMIN") return error("فقط مدیر دسترسی دارد.", 403);
  if (typeof password !== "string" || !password || password.length > 512) return error("رمز ورود الزامی است.");
  let limit = attempts.get(user.id);
  if (!limit || limit.until <= Date.now()) {
    limit = { until: Date.now() + 300000, count: 0 };
    attempts.set(user.id, limit);
  }
  if (++limit.count > 5) return error("چند دقیقه دیگر دوباره تلاش کنید.", 429);
  const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await comparePassword(password, account.passwordHash))) return error("رمز ورود نادرست است.", 403);
  attempts.delete(user.id);
  return user;
}

function database() {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("file:")) throw Error("SQLite required");
  return path.resolve("prisma", url.slice(5).split("?")[0]);
}

export function backupDirectory() {
  return path.resolve(process.env.CARE_BACKUP_DIR || path.join(path.dirname(database()), ".care-backups"));
}

function directory(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid job");
  return path.join(backupDirectory(), id);
}

export const archive = (id: string) => path.join(directory(id), "backup.carebak");

// Estimate full export space on the archive volume. The Python exporter
// performs a second exact check with its snapshot and referenced files.
async function treeBytes(dir: string, skip: string): Promise<number> {
  if (dir === skip || dir === backupDirectory()) return 0;
  const info = await lstat(dir).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (!info || info.isSymbolicLink()) return 0;
  if (!info.isDirectory()) return info.isFile() ? info.size : 0;
  let bytes = 0;
  for (const name of await readdir(dir)) bytes += await treeBytes(path.join(dir, name), skip);
  return bytes;
}

export async function storage(kind = "full") {
  await mkdir(backupDirectory(), { recursive: true, mode: 0o700 });
  const { bsize, blocks, bavail } = await statfs(backupDirectory());
  const free = bsize * bavail;
  const uploads = path.resolve(process.env.CARE_UPLOAD_DIR || "uploads");
  const docs = path.resolve(process.env.CARE_MEDICAL_DOCS_DIR || path.join(uploads, "medical-documents"));
  const legacy = path.resolve("public/uploads");
  const attachments =
    kind === "database"
      ? 0
      : (await treeBytes(uploads, docs)) +
        (await treeBytes(docs, "")) +
        (legacy === uploads ? 0 : await treeBytes(legacy, docs));
  const required = 100 * 1024 ** 2 + 3 * (await stat(database())).size + 2 * attachments;
  return { disk: { total: bsize * blocks, free, required }, healthy: free > required };
}

export async function cleanup() {
  const stale = await prisma.backupJob.findMany({
    where: {
      OR: [
        { status: "ready", expiresAt: { lte: new Date() } },
        { status: "running", createdAt: { lt: new Date(Date.now() - 10 * 60000) } },
      ],
    },
    select: { id: true, status: true },
  });
  for (const job of stale) {
    if (job.status === "running") {
      const heartbeat = await stat(directory(job.id)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      if (heartbeat && heartbeat.mtimeMs > Date.now() - 10 * 60000) continue;
    }
    // Claim before deletion so a racing transition to ready cannot lose its archive.
    const claimed = await prisma.backupJob.updateMany({
      where: job,
      data: { lock: null, status: job.status === "ready" ? "expired" : "failed" },
    });
    if (claimed.count) await rm(directory(job.id), { recursive: true, force: true });
  }
}

const FAILURE_MESSAGES: Record<string, string> = {
  NO_SPACE: "فضای آزاد دیسک برای ساخت و بررسی پشتیبان کافی نیست.",
  BANK_KEY_MISSING: "کلید رمزگذاری اطلاعات بانکی در سامانه تنظیم نشده است.",
  BANK_KEY_INVALID: "فرمت کلید رمزگذاری اطلاعات بانکی نامعتبر است.",
  BANK_KEY_CONFLICT: "کلید رمزگذاری بانکی باید مستقل از کلید نشست سامانه باشد.",
  BANK_DECRYPT_FAILED: "کلید بانکی فعلی قادر به رمزگشایی رکوردهای بانکی ثبت‌شده نیست.",
  BANK_RECOVERY_AUTH_FAILED: "تأیید بستهٔ بازیابی بانکی پس از ساخت ناموفق بود.",
  ATTACHMENT_MISMATCH: "یکپارچگی یکی از اسناد یا پیوست‌های پزشکی با پایگاه داده تطابق نداشت.",
  CONCURRENT_MOD: "یکی از فایل‌ها همزمان با ساخت پشتیبان تغییر کرد؛ دوباره تلاش کنید.",
  DB_INTEGRITY: "بررسی یکپارچگی فایل پایگاه داده (integrity check) ناموفق بود.",
  DB_FK: "بررسی ارجاع‌های پایگاه داده (foreign key check) ناموفق بود.",
};

interface VerifiedBackupMeta {
  formatVersion: number;
  appVersion: string;
  selfContained: boolean;
  includesBankRecovery: boolean;
  verificationStatus: string;
  bankRecoveryVerified: boolean;
}

export async function runBackup(
  job: { id: string; kind: string; ownerId: string; actor: string },
  passphrase: string,
) {
  const where = { id: job.id, status: "running" };
  let heartbeat: NodeJS.Timeout | undefined;
  let failureCode = "BACKUP_FAILED";
  const jobDir = directory(job.id);
  const metaPath = path.join(jobDir, "meta.json");

  try {
    const bankReadiness = await verifyBankKeyReadiness();
    if (!bankReadiness.ready) {
      failureCode = !bankReadiness.configured
        ? "BANK_KEY_MISSING"
        : !bankReadiness.distinctFromJwt
          ? "BANK_KEY_CONFLICT"
          : "BANK_DECRYPT_FAILED";
      throw new Error(failureCode);
    }
    const bankKeyHex = (process.env.CARE_BANK_KEY || "").trim();

    await mkdir(jobDir, { mode: 0o700 });
    heartbeat = setInterval(() => {
      const now = new Date();
      void utimes(jobDir, now, now).catch(() => console.error("Backup heartbeat failed"));
    }, 60000);
    heartbeat.unref();

    // Pass CARE_BANK_KEY exclusively through private fd 3 — never in argv, env, or temp files.
    const child = spawn(
      "python3",
      [
        "-B",
        "scripts/portable_backup.py",
        "create",
        "--db",
        database(),
        "--uploads",
        path.resolve(process.env.CARE_UPLOAD_DIR || "uploads"),
        "--kind",
        job.kind,
        "--output",
        archive(job.id),
        "--bank-key-fd",
        "3",
        "--meta-out",
        metaPath,
      ],
      {
        timeout: 90 * 60000,
        env: {
          NODE_ENV: process.env.NODE_ENV,
          PATH: process.env.PATH,
          CARE_MEDICAL_DOCS_DIR: process.env.CARE_MEDICAL_DOCS_DIR,
          CARE_APP_VERSION: pkg.version,
          PYTHONUTF8: "1",
        },
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      },
    );

    let stderrSnippet = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrSnippet.length < 512) {
        stderrSnippet += chunk.toString("utf8", 0, Math.min(chunk.length, 512 - stderrSnippet.length));
      }
    });

    const done = new Promise<boolean>((resolve) => {
      child.once("error", () => resolve(false));
      child.once("close", (code) => resolve(code === 0));
    });

    child.stdin.on("error", () => {});
    child.stdin.end(passphrase + "\n");

    const keyPipe = child.stdio[3] as Writable | null;
    if (!keyPipe) {
      failureCode = "BANK_KEY_PIPE";
      child.kill("SIGTERM");
      throw new Error("BANK_KEY_PIPE");
    }
    keyPipe.on("error", () => {});
    keyPipe.end(bankKeyHex + "\n");

    for await (const line of createInterface({ input: child.stdout })) {
      const progress = Number(line);
      if (Number.isInteger(progress) && progress > 0 && progress < 100) {
        await prisma.backupJob.updateMany({ where, data: { progress } }).catch(() => {});
      }
    }

    if (!(await done)) {
      const codeMatch = stderrSnippet.match(/Care backup failed \(([A-Z0-9_]+)\):/);
      failureCode = codeMatch ? codeMatch[1] : "VERIFICATION_FAILED";
      throw new Error(failureCode);
    }

    const rawMeta = await readFile(metaPath, "utf8");
    await unlink(metaPath).catch(() => {});
    const meta = JSON.parse(rawMeta) as Partial<VerifiedBackupMeta>;

    const verifiedOk =
      meta.formatVersion === 2 &&
      meta.includesBankRecovery === true &&
      meta.bankRecoveryVerified === true &&
      (meta.verificationStatus === "full_verified" || meta.verificationStatus === "bank_verified");

    if (!verifiedOk) {
      failureCode = "VERIFICATION_INCOMPLETE";
      throw new Error(failureCode);
    }

    await chmod(archive(job.id), 0o600).catch(() => {});
    const { size } = await stat(archive(job.id));
    const verifiedAt = new Date();
    await prisma.backupJob.updateMany({
      where,
      data: {
        status: "ready",
        bytes: size,
        progress: 100,
        lock: null,
        formatVersion: meta.formatVersion,
        appVersion: typeof meta.appVersion === "string" ? meta.appVersion.slice(0, 32) : pkg.version,
        selfContained: Boolean(meta.selfContained),
        includesBankRecovery: Boolean(meta.includesBankRecovery),
        verificationStatus: meta.verificationStatus,
        verifiedAt,
      },
    });

    await recordBackupAudit({
      jobId: job.id,
      ownerId: job.ownerId,
      actor: job.actor,
      action: "verification_succeeded",
      outcome: "ok",
      detail: `${meta.verificationStatus}:v${meta.formatVersion}`,
    });
    await recordBackupAudit({
      jobId: job.id,
      ownerId: job.ownerId,
      actor: job.actor,
      action: "backup_succeeded",
      outcome: "ok",
      detail: `${job.kind}:v${meta.formatVersion}:${meta.selfContained ? "self_contained" : "db_only"}`,
    });
  } catch {
    await rm(jobDir, { recursive: true, force: true }).catch(() => {});
    const safeError =
      FAILURE_MESSAGES[failureCode] ||
      "ساخت یا بررسی مستقل فایل پشتیبان ناموفق بود. فضای دیسک، کلید بانکی و پیوست‌ها را بررسی کنید.";
    await prisma.backupJob
      .updateMany({
        where,
        data: {
          status: "failed",
          lock: null,
          verificationStatus: "failed",
          error: safeError,
        },
      })
      .catch(() => {});
    const preflightFailures = new Set(["BANK_KEY_MISSING", "BANK_KEY_INVALID", "BANK_KEY_CONFLICT", "NO_SPACE"]);
    if (!preflightFailures.has(failureCode)) {
      await recordBackupAudit({
        jobId: job.id,
        ownerId: job.ownerId,
        actor: job.actor,
        action: "verification_failed",
        outcome: "failed",
        detail: failureCode,
      });
    }
    await recordBackupAudit({
      jobId: job.id,
      ownerId: job.ownerId,
      actor: job.actor,
      action: "backup_failed",
      outcome: "failed",
      detail: failureCode,
    });
  } finally {
    clearInterval(heartbeat);
  }
}
