import { readFile } from "node:fs/promises";
import { GET as readPublicHealth } from "@/app/api/health/route";
import { prisma } from "@/lib/prisma";

export type HealthSeverity = "ok" | "warning" | "critical" | "emergency" | "unavailable";

export interface ResourceWarning {
  id: string;
  severity: "warning" | "critical" | "emergency";
  category: "disk" | "memory" | "cpu" | "swap" | "database" | "hr" | "storage" | "backup" | "monitoring" | "infrastructure";
  title: string;
  detail: string;
}

export interface HostCpuMetrics {
  utilizationPercent: number | null;
  sustainedPercent: number | null;
  sampleCount: number | null;
  cores: number | null;
  load1m: number | null;
  load5m: number | null;
  load15m: number | null;
}

export interface HostMemoryMetrics {
  totalBytes: number | null;
  availableBytes: number | null;
  usedBytes: number | null;
  usedPercent: number | null;
}

export interface HostSwapMetrics {
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
  usedPercent: number | null;
}

export interface HostDiskMetrics {
  totalBytes: number | null;
  usedBytes: number | null;
  availableBytes: number | null;
  usedPercent: number | null;
  inodesTotal: number | null;
  inodesUsed: number | null;
  inodesFree: number | null;
  inodesUsedPercent: number | null;
}

export interface StorageBreakdownMetrics {
  measuredAt: string | null;
  databaseBytes: number | null;
  databaseWalBytes: number | null;
  clinicalUploadsBytes: number | null;
  medicalDocumentsBytes: number | null;
  otherAppDataBytes: number | null;
  backupsBytes: number | null;
  dockerStorageBytes: number | null;
  journalBytes: number | null;
}

export interface ContainerRuntimeMetrics {
  available: boolean;
  running: boolean | null;
  health: string | null;
  uptimeSeconds: number | null;
  restartCount: number | null;
  oomKilled: boolean | null;
}

export interface HostMetricsSnapshot {
  schemaVersion: number;
  collectedAt: string;
  ageSeconds: number;
  stale: boolean;
  host: {
    uptimeSeconds: number | null;
    cpu: HostCpuMetrics;
    memory: HostMemoryMetrics;
    swap: HostSwapMetrics;
    disk: HostDiskMetrics;
  };
  storage: StorageBreakdownMetrics;
  database: {
    integrityStatus: "ok" | "error" | null;
    integrityCheckedAt: string | null;
  };
  backups: {
    hostEncryptedBackupCount: number | null;
    latestHostBackupAt: string | null;
    latestHostBackupBytes: number | null;
    totalBackupBytes: number | null;
  };
  infrastructure: {
    measuredAt: string | null;
    releaseShaShort: string | null;
    lastDeployAt: string | null;
    rollbackAvailableCount: number | null;
    lastStorageAuditAt: string | null;
    buildkitAvailable: boolean | null;
    dockerImagesCount: number | null;
    storageMaintenanceStatus: HealthSeverity | null;
    container: ContainerRuntimeMetrics;
  };
}

export interface HostSnapshotResult {
  status: "ok" | "stale" | "missing" | "malformed" | "unsupported_version";
  snapshot: HostMetricsSnapshot | null;
}

export interface AdminSystemHealthPayload {
  generatedAt: string;
  overallStatus: "ok" | "warning" | "critical" | "unavailable";
  application: {
    status: "ok" | "error";
    version: string;
    uptimeSeconds: number;
    timestamp: string;
  };
  database: {
    accessible: boolean;
    latencyMs: number | null;
    schemaReady: boolean;
    hrReady: boolean;
    bankKeyConfigured: boolean;
    bankKeyDistinct: boolean;
    bankKeyVerified: boolean;
    integrityStatus: "ok" | "error" | null;
    integrityCheckedAt: string | null;
    uploadsWritable: boolean;
    documentsWritable: boolean;
    backupsWritable: boolean;
    spaceAvailable: boolean;
  };
  monitoring: {
    status: HostSnapshotResult["status"];
    collectedAt: string | null;
    ageSeconds: number | null;
    stale: boolean;
    source: "host_collector" | "unavailable";
  };
  host: HostMetricsSnapshot["host"] | null;
  storageBreakdown: StorageBreakdownMetrics | null;
  backups: {
    available: boolean;
    encryptionReady: boolean;
    reminderDays: number;
    lastSuccessfulBackupAt: string | null;
    latestBackupBytes: number | null;
    availableBackupsCount: number;
    totalBackupBytes: number | null;
    lastDownloadAt: string | null;
    lastRestoreVerifiedAt: string | null;
  };
  infrastructure: HostMetricsSnapshot["infrastructure"] | null;
  warnings: ResourceWarning[];
}

const SUPPORTED_SCHEMA_VERSION = 1;
const STALE_THRESHOLD_SECONDS = 300; // 5 minutes
const GIB = 1024 ** 3;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validNonNegNumber(v: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) return null;
  return v;
}

function validPercent(v: unknown): number | null {
  return validNonNegNumber(v, 100);
}

function validNonNegInt(v: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  const n = validNonNegNumber(v, max);
  return n !== null && Number.isInteger(n) ? n : null;
}

function validIsoDate(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 10 || v.length > 40) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function validBool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function validShortSha(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return /^[0-9a-fA-F]{7,12}$/.test(v) ? v.toLowerCase() : null;
}

function validMaintStatus(v: unknown): HealthSeverity | null {
  if (v === "ok" || v === "warning" || v === "critical" || v === "emergency") return v;
  return null;
}

/**
 * Strictly validate an untrusted JSON metrics snapshot using an explicit allowlist.
 * Never fabricates zero values when fields are missing or invalid.
 */
export function parseHostMetricsSnapshot(rawText: string, nowMs = Date.now()): HostSnapshotResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { status: "malformed", snapshot: null };
  }
  if (!isRecord(parsed)) return { status: "malformed", snapshot: null };

  if (parsed.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    return { status: "unsupported_version", snapshot: null };
  }

  const collectedAt = validIsoDate(parsed.collectedAt);
  if (!collectedAt) return { status: "malformed", snapshot: null };

  const collectedMs = Date.parse(collectedAt);
  const ageSeconds = Math.max(0, Math.round((nowMs - collectedMs) / 1000));
  const stale = ageSeconds > STALE_THRESHOLD_SECONDS;

  const hostRaw = isRecord(parsed.host) ? parsed.host : {};
  const cpuRaw = isRecord(hostRaw.cpu) ? hostRaw.cpu : {};
  const memRaw = isRecord(hostRaw.memory) ? hostRaw.memory : {};
  const swapRaw = isRecord(hostRaw.swap) ? hostRaw.swap : {};
  const diskRaw = isRecord(hostRaw.disk) ? hostRaw.disk : {};
  const storageRaw = isRecord(parsed.storage) ? parsed.storage : {};
  const dbRaw = isRecord(parsed.database) ? parsed.database : {};
  const backupsRaw = isRecord(parsed.backups) ? parsed.backups : {};
  const infraRaw = isRecord(parsed.infrastructure) ? parsed.infrastructure : {};
  const containerRaw = isRecord(infraRaw.container) ? infraRaw.container : {};

  const swapTotal = validNonNegNumber(swapRaw.totalBytes);
  const swapUsed = validNonNegNumber(swapRaw.usedBytes);
  const swapFree = validNonNegNumber(swapRaw.freeBytes);
  const swapPct = swapTotal !== null && swapTotal > 0 ? validPercent(swapRaw.usedPercent) : null;

  const integrityStatus =
    dbRaw.integrityStatus === "ok" || dbRaw.integrityStatus === "error" ? dbRaw.integrityStatus : null;

  const snapshot: HostMetricsSnapshot = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    collectedAt,
    ageSeconds,
    stale,
    host: {
      uptimeSeconds: validNonNegInt(hostRaw.uptimeSeconds),
      cpu: {
        utilizationPercent: validPercent(cpuRaw.utilizationPercent),
        sustainedPercent: validPercent(cpuRaw.sustainedPercent),
        sampleCount: validNonNegInt(cpuRaw.sampleCount, 100),
        cores: validNonNegInt(cpuRaw.cores, 1024),
        load1m: validNonNegNumber(cpuRaw.load1m, 10000),
        load5m: validNonNegNumber(cpuRaw.load5m, 10000),
        load15m: validNonNegNumber(cpuRaw.load15m, 10000),
      },
      memory: {
        totalBytes: validNonNegNumber(memRaw.totalBytes),
        availableBytes: validNonNegNumber(memRaw.availableBytes),
        usedBytes: validNonNegNumber(memRaw.usedBytes),
        usedPercent: validPercent(memRaw.usedPercent),
      },
      swap: {
        totalBytes: swapTotal,
        usedBytes: swapUsed,
        freeBytes: swapFree,
        usedPercent: swapPct,
      },
      disk: {
        totalBytes: validNonNegNumber(diskRaw.totalBytes),
        usedBytes: validNonNegNumber(diskRaw.usedBytes),
        availableBytes: validNonNegNumber(diskRaw.availableBytes),
        usedPercent: validPercent(diskRaw.usedPercent),
        inodesTotal: validNonNegInt(diskRaw.inodesTotal),
        inodesUsed: validNonNegInt(diskRaw.inodesUsed),
        inodesFree: validNonNegInt(diskRaw.inodesFree),
        inodesUsedPercent: validPercent(diskRaw.inodesUsedPercent),
      },
    },
    storage: {
      measuredAt: validIsoDate(storageRaw.measuredAt),
      databaseBytes: validNonNegNumber(storageRaw.databaseBytes),
      databaseWalBytes: validNonNegNumber(storageRaw.databaseWalBytes),
      clinicalUploadsBytes: validNonNegNumber(storageRaw.clinicalUploadsBytes),
      medicalDocumentsBytes: validNonNegNumber(storageRaw.medicalDocumentsBytes),
      otherAppDataBytes: validNonNegNumber(storageRaw.otherAppDataBytes),
      backupsBytes: validNonNegNumber(storageRaw.backupsBytes),
      dockerStorageBytes: validNonNegNumber(storageRaw.dockerStorageBytes),
      journalBytes: validNonNegNumber(storageRaw.journalBytes),
    },
    database: {
      integrityStatus,
      integrityCheckedAt: validIsoDate(dbRaw.integrityCheckedAt),
    },
    backups: {
      hostEncryptedBackupCount: validNonNegInt(backupsRaw.hostEncryptedBackupCount, 100000),
      latestHostBackupAt: validIsoDate(backupsRaw.latestHostBackupAt),
      latestHostBackupBytes: validNonNegNumber(backupsRaw.latestHostBackupBytes),
      totalBackupBytes: validNonNegNumber(backupsRaw.totalBackupBytes),
    },
    infrastructure: {
      measuredAt: validIsoDate(infraRaw.measuredAt),
      releaseShaShort: validShortSha(infraRaw.releaseShaShort),
      lastDeployAt: validIsoDate(infraRaw.lastDeployAt),
      rollbackAvailableCount: validNonNegInt(infraRaw.rollbackAvailableCount, 1000),
      lastStorageAuditAt: validIsoDate(infraRaw.lastStorageAuditAt),
      buildkitAvailable: validBool(infraRaw.buildkitAvailable),
      dockerImagesCount: validNonNegInt(infraRaw.dockerImagesCount, 100000),
      storageMaintenanceStatus: validMaintStatus(infraRaw.storageMaintenanceStatus),
      container: {
        available: containerRaw.available === true,
        running: validBool(containerRaw.running),
        health:
          typeof containerRaw.health === "string" && /^[a-z-]{2,20}$/.test(containerRaw.health)
            ? containerRaw.health
            : null,
        uptimeSeconds: validNonNegInt(containerRaw.uptimeSeconds),
        restartCount: validNonNegInt(containerRaw.restartCount, 100000),
        oomKilled: validBool(containerRaw.oomKilled),
      },
    },
  };

  return { status: stale ? "stale" : "ok", snapshot };
}

export async function readHostMetricsSnapshot(nowMs = Date.now()): Promise<HostSnapshotResult> {
  const filePath = (process.env.CARE_HOST_METRICS_FILE || "/app/monitor/metrics.json").trim();
  if (!filePath) return { status: "missing", snapshot: null };
  try {
    const raw = await readFile(filePath, "utf8");
    return parseHostMetricsSnapshot(raw, nowMs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing", snapshot: null };
    }
    return { status: "malformed", snapshot: null };
  }
}

export function evaluateSystemWarnings(input: {
  appOk: boolean;
  dbUp: boolean;
  hrReady: boolean;
  uploadsWritable: boolean;
  documentsWritable: boolean;
  backupsWritable: boolean;
  spaceAvailable: boolean;
  backupAvailable: boolean;
  hostResult: HostSnapshotResult;
}): { warnings: ResourceWarning[]; overallStatus: AdminSystemHealthPayload["overallStatus"] } {
  const warnings: ResourceWarning[] = [];

  if (!input.dbUp) {
    warnings.push({
      id: "db_down",
      severity: "critical",
      category: "database",
      title: "پایگاه داده در دسترس نیست",
      detail: "ارتباط برنامه با پایگاه دادهٔ SQLite برقرار نشد.",
    });
  }

  if (!input.hrReady) {
    warnings.push({
      id: "hr_not_ready",
      severity: "critical",
      category: "hr",
      title: "آمادگی ماژول منابع انسانی برقرار نیست",
      detail: "ساختار پایگاه داده یا کلید رمزگذاری اطلاعات بانکی منابع انسانی تأیید نشد.",
    });
  }

  if (!input.uploadsWritable || !input.documentsWritable || !input.backupsWritable) {
    warnings.push({
      id: "storage_unwritable",
      severity: "critical",
      category: "storage",
      title: "خطای نوشتن در مسیرهای ذخیره‌سازی برنامه",
      detail: "دسترسی نوشتن در پوشهٔ فایل‌ها، اسناد پزشکی یا پشتیبان‌گیری دچار اختلال است.",
    });
  }

  if (!input.spaceAvailable) {
    warnings.push({
      id: "app_space_critical",
      severity: "emergency",
      category: "disk",
      title: "فضای دیسک برنامه کمتر از حداقل مجاز است",
      detail: "کمتر از ۱۰۰ مگابایت فضای آزاد برای ذخیره‌سازی برنامه باقی مانده است.",
    });
  }

  if (!input.backupAvailable) {
    warnings.push({
      id: "backup_unavailable",
      severity: "warning",
      category: "backup",
      title: "نسخهٔ پشتیبان معتبر ثبت نشده است",
      detail: "هنوز هیچ نسخهٔ پشتیبان کامل رمزگذاری‌شده در سامانه یا سرور یافت نشد.",
    });
  }

  const { status: hostStatus, snapshot } = input.hostResult;
  if (hostStatus === "missing" || hostStatus === "malformed" || hostStatus === "unsupported_version") {
    warnings.push({
      id: "monitoring_unavailable",
      severity: "warning",
      category: "monitoring",
      title: "داده‌های پایش سرور در دسترس نیست",
      detail:
        hostStatus === "unsupported_version"
          ? "نسخهٔ فایل پایش سرور با این نسخه از برنامه سازگار نیست."
          : "اسنپ‌شات منابع میزبان خوانده نشد؛ عملکرد بالینی و مالی سامانه بدون اختلال ادامه دارد.",
    });
  } else if (hostStatus === "stale" && snapshot) {
    warnings.push({
      id: "monitoring_stale",
      severity: "warning",
      category: "monitoring",
      title: "داده‌های پایش سرور به‌روز نیست",
      detail: "آخرین به‌روزرسانی پایش سرور بیش از ۵ دقیقه قبل بوده است.",
    });
  }

  if (snapshot) {
    // 1. Disk percentage AND absolute free-space thresholds
    const diskPct = snapshot.host.disk.usedPercent;
    const diskAvail = snapshot.host.disk.availableBytes;
    if ((diskPct !== null && diskPct >= 95) || (diskAvail !== null && diskAvail < 1 * GIB)) {
      warnings.push({
        id: "disk_emergency",
        severity: "emergency",
        category: "disk",
        title: "وضعیت اضطراری فضای دیسک سرور",
        detail: "مصرف دیسک به ۹۵ درصد یا بیشتر رسیده یا فضای آزاد کمتر از ۱ گیگابایت است. پاکسازی فوری ضروری است.",
      });
    } else if ((diskPct !== null && diskPct >= 90) || (diskAvail !== null && diskAvail < 2 * GIB)) {
      warnings.push({
        id: "disk_critical",
        severity: "critical",
        category: "disk",
        title: "مصرف بحرانی فضای دیسک سرور",
        detail: "مصرف دیسک بالای ۹۰ درصد یا فضای آزاد کمتر از ۲ گیگابایت است. پیش از انتشار بعدی پاکسازی انجام دهید.",
      });
    } else if ((diskPct !== null && diskPct >= 80) || (diskAvail !== null && diskAvail < 5 * GIB)) {
      warnings.push({
        id: "disk_warning",
        severity: "warning",
        category: "disk",
        title: "هشدار افزایش مصرف دیسک سرور",
        detail: "مصرف دیسک از ۸۰ درصد گذشته یا فضای آزاد کمتر از ۵ گیگابایت است.",
      });
    }

    // 2. RAM pressure based on MemAvailable (never alarms on Linux page cache)
    const memPct = snapshot.host.memory.usedPercent;
    const memAvail = snapshot.host.memory.availableBytes;
    if ((memPct !== null && memPct >= 92) || (memAvail !== null && memAvail < 150 * 1024 * 1024)) {
      warnings.push({
        id: "memory_critical",
        severity: "critical",
        category: "memory",
        title: "فشار شدید حافظهٔ رم سرور",
        detail: "حافظهٔ در دسترس سرور بسیار کم است و ممکن است باعث کندی یا توقف سرویس شود.",
      });
    } else if (memPct !== null && memPct >= 85) {
      warnings.push({
        id: "memory_warning",
        severity: "warning",
        category: "memory",
        title: "مصرف بالای حافظهٔ رم سرور",
        detail: "بیش از ۸۵ درصد حافظهٔ واقعی سرور (با کسر کش سیستم‌عامل) در حال استفاده است.",
      });
    }

    // 3. Sustained CPU utilization (never alarms on a single short spike)
    const cpuSustained = snapshot.host.cpu.sustainedPercent;
    const cpuSamples = snapshot.host.cpu.sampleCount ?? 0;
    if (cpuSustained !== null && cpuSamples >= 3) {
      if (cpuSustained >= 92) {
        warnings.push({
          id: "cpu_critical",
          severity: "critical",
          category: "cpu",
          title: "بار پایدار بحرانی پردازندهٔ سرور",
          detail: "میانگین مصرف پردازنده در چند نمونهٔ متوالی بالای ۹۲ درصد بوده است.",
        });
      } else if (cpuSustained >= 80) {
        warnings.push({
          id: "cpu_warning",
          severity: "warning",
          category: "cpu",
          title: "بار پایدار بالای پردازندهٔ سرور",
          detail: "میانگین مصرف پردازنده در چند نمونهٔ متوالی بالای ۸۰ درصد بوده است.",
        });
      }
    }

    // 4. Swap pressure (handles zero total swap safely; distinguishes idle allocation from pressure)
    const swapTotal = snapshot.host.swap.totalBytes;
    const swapPct = snapshot.host.swap.usedPercent;
    if (swapTotal !== null && swapTotal > 0 && swapPct !== null) {
      if (swapPct >= 85 && (memPct === null || memPct >= 75)) {
        warnings.push({
          id: "swap_critical",
          severity: "critical",
          category: "swap",
          title: "فشار شدید حافظهٔ Swap",
          detail: "بیش از ۸۵ درصد فضای Swap همراه با مصرف بالای رم اشغال شده است.",
        });
      } else if (swapPct >= 75 && (memPct === null || memPct >= 70)) {
        warnings.push({
          id: "swap_warning",
          severity: "warning",
          category: "swap",
          title: "افزایش استفاده از حافظهٔ Swap",
          detail: "استفادهٔ مداوم از فضای Swap می‌تواند نشانهٔ فشار حافظهٔ سرور باشد.",
        });
      }
    }

    // 5. Database integrity snapshot
    if (snapshot.database.integrityStatus === "error") {
      warnings.push({
        id: "db_integrity_error",
        severity: "critical",
        category: "database",
        title: "خطا در آخرین بررسی یکپارچگی پایگاه داده",
        detail: "بررسی دوره‌ای سلامت فایل پایگاه داده خطا گزارش کرده است؛ بررسی فوری لازم است.",
      });
    }

    // 6. Rollback depth
    const rbCount = snapshot.infrastructure.rollbackAvailableCount;
    if (rbCount !== null && rbCount < 2) {
      warnings.push({
        id: "rollback_insufficient",
        severity: "warning",
        category: "infrastructure",
        title: "تعداد نسخه‌های بازگشت کمتر از ۲ است",
        detail: "برای بازگشت امن به نسخه‌های قبلی نگهداری حداقل ۲ تصویر نسخهٔ قبلی توصیه می‌شود.",
      });
    }

    // 7. Container restart / OOM activity
    const container = snapshot.infrastructure.container;
    if (container.oomKilled === true) {
      warnings.push({
        id: "container_oom",
        severity: "critical",
        category: "infrastructure",
        title: "توقف قبلی کانتینر به دلیل کمبود حافظه (OOM)",
        detail: "سابقهٔ توقف کانتینر بر اثر کمبود حافظه ثبت شده است.",
      });
    } else if (container.restartCount !== null && container.restartCount > 0) {
      warnings.push({
        id: "container_restarts",
        severity: "warning",
        category: "infrastructure",
        title: "راه‌اندازی مجدد غیرعادی کانتینر برنامه",
        detail: "کانتینر برنامه پس از آخرین استقرار دچار راه‌اندازی مجدد شده است.",
      });
    }
  }

  // Compute overall status: nonessential monitoring absence must NEVER mark clinical app critical
  const hasCriticalOrEmergency = warnings.some((w) => w.severity === "critical" || w.severity === "emergency");
  const hasWarning = warnings.some((w) => w.severity === "warning");

  let overallStatus: AdminSystemHealthPayload["overallStatus"];
  if (!input.appOk || !input.dbUp || !input.hrReady || hasCriticalOrEmergency) {
    overallStatus = "critical";
  } else if (hasWarning) {
    overallStatus = "warning";
  } else {
    overallStatus = "ok";
  }

  return { warnings, overallStatus };
}

export async function getAdminSystemHealth(adminUserId: string): Promise<AdminSystemHealthPayload> {
  const [healthResp, hostResult, backupSummary] = await Promise.all([
    readPublicHealth(),
    readHostMetricsSnapshot(),
    (async () => {
      try {
        const [pref, readyJobs, latestDownloaded, latestVerified] = await Promise.all([
          prisma.backupPreference.findUnique({ where: { ownerId: adminUserId } }),
          prisma.backupJob.findMany({
            where: { status: "ready" },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: { bytes: true, createdAt: true, downloadedAt: true },
          }),
          prisma.backupJob.findFirst({
            where: { downloadedAt: { not: null } },
            orderBy: { downloadedAt: "desc" },
            select: { downloadedAt: true, bytes: true },
          }),
          prisma.backupJob.findFirst({
            where: {
              verifiedAt: { not: null },
              verificationStatus: { in: ["full_verified", "bank_verified"] },
            },
            orderBy: { verifiedAt: "desc" },
            select: { verifiedAt: true },
          }),
        ]);
        return {
          reminderDays: pref?.reminderDays ?? 7,
          readyCount: readyJobs.length,
          latestReadyAt: readyJobs[0]?.createdAt?.toISOString() ?? null,
          latestReadyBytes: readyJobs[0]?.bytes ?? null,
          lastDownloadAt: latestDownloaded?.downloadedAt?.toISOString() ?? null,
          lastDownloadBytes: latestDownloaded?.bytes ?? null,
          lastRestoreVerifiedAt: latestVerified?.verifiedAt?.toISOString() ?? null,
        };
      } catch {
        return {
          reminderDays: 7,
          readyCount: 0,
          latestReadyAt: null,
          latestReadyBytes: null,
          lastDownloadAt: null,
          lastDownloadBytes: null,
          lastRestoreVerifiedAt: null,
        };
      }
    })(),
  ]);

  const pub = await healthResp.json();
  const appOk = pub.status === "ok";
  const dbUp = pub.db ? pub.db.status === "up" : Boolean(pub.storage || pub.hr);
  const hrReady = Boolean(pub.hr?.ready);
  const uploadsWritable = Boolean(pub.storage?.uploadsWritable);
  const documentsWritable = Boolean(pub.storage?.documentsWritable);
  const backupsWritable = Boolean(pub.storage?.backupsWritable);
  const spaceAvailable = Boolean(pub.storage?.spaceAvailable);

  const hostSnap = hostResult.snapshot;
  const hostBakCount = hostSnap?.backups.hostEncryptedBackupCount ?? 0;
  const hostBakAt = hostSnap?.backups.latestHostBackupAt ?? null;
  const hostBakBytes = hostSnap?.backups.latestHostBackupBytes ?? null;

  // Choose the most recent authoritative backup between app BackupJob and host encrypted backups
  const candidates: Array<{ at: string; bytes: number | null }> = [];
  if (backupSummary.latestReadyAt) {
    candidates.push({ at: backupSummary.latestReadyAt, bytes: backupSummary.latestReadyBytes });
  }
  if (backupSummary.lastDownloadAt) {
    candidates.push({ at: backupSummary.lastDownloadAt, bytes: backupSummary.lastDownloadBytes });
  }
  if (hostBakAt) {
    candidates.push({ at: hostBakAt, bytes: hostBakBytes });
  }
  candidates.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const mostRecent = candidates[0] ?? null;

  const availableBackupsCount = Math.max(backupSummary.readyCount, hostBakCount);
  const backupAvailable = availableBackupsCount > 0 || mostRecent !== null;

  const { warnings, overallStatus } = evaluateSystemWarnings({
    appOk,
    dbUp,
    hrReady,
    uploadsWritable,
    documentsWritable,
    backupsWritable,
    spaceAvailable,
    backupAvailable,
    hostResult,
  });

  return {
    generatedAt: new Date().toISOString(),
    overallStatus,
    application: {
      status: appOk ? "ok" : "error",
      version: typeof pub.version === "string" ? pub.version : "unknown",
      uptimeSeconds: typeof pub.uptimeSeconds === "number" ? pub.uptimeSeconds : 0,
      timestamp: typeof pub.timestamp === "string" ? pub.timestamp : new Date().toISOString(),
    },
    database: {
      accessible: dbUp,
      latencyMs: typeof pub.db?.latencyMs === "number" ? pub.db.latencyMs : null,
      schemaReady: Boolean(pub.hr?.schemaReady),
      hrReady,
      bankKeyConfigured: Boolean(pub.hr?.bankKeyConfigured),
      bankKeyDistinct: Boolean(pub.hr?.bankKeyDistinct),
      bankKeyVerified: Boolean(pub.hr?.bankKeyVerified),
      integrityStatus: hostSnap?.database.integrityStatus ?? null,
      integrityCheckedAt: hostSnap?.database.integrityCheckedAt ?? null,
      uploadsWritable,
      documentsWritable,
      backupsWritable,
      spaceAvailable,
    },
    monitoring: {
      status: hostResult.status,
      collectedAt: hostSnap?.collectedAt ?? null,
      ageSeconds: hostSnap?.ageSeconds ?? null,
      stale: hostSnap?.stale ?? false,
      source: hostSnap ? "host_collector" : "unavailable",
    },
    host: hostSnap?.host ?? null,
    storageBreakdown: hostSnap?.storage ?? null,
    backups: {
      available: backupAvailable,
      encryptionReady: backupsWritable && Boolean(pub.hr?.bankKeyVerified),
      reminderDays: backupSummary.reminderDays,
      lastSuccessfulBackupAt: mostRecent?.at ?? null,
      latestBackupBytes: mostRecent?.bytes ?? null,
      availableBackupsCount,
      totalBackupBytes: hostSnap?.backups.totalBackupBytes ?? null,
      lastDownloadAt: backupSummary.lastDownloadAt,
      lastRestoreVerifiedAt: backupSummary.lastRestoreVerifiedAt,
    },
    infrastructure: hostSnap?.infrastructure ?? null,
    warnings,
  };
}
