import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { GET as publicHealthGet } from "../src/app/api/health/route";
import { GET as adminHealthGet } from "../src/app/api/admin/system-health/route";
import { middleware } from "../src/middleware";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { evaluateSystemWarnings, parseHostMetricsSnapshot } from "../src/lib/systemHealth";

function baseSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    collectedAt: new Date().toISOString(),
    host: {
      uptimeSeconds: 864000,
      cpu: { utilizationPercent: 18.5, sustainedPercent: 16.2, sampleCount: 5, cores: 2, load1m: 0.2, load5m: 0.18, load15m: 0.15 },
      memory: { totalBytes: 2 * 1024 ** 3, availableBytes: 1.3 * 1024 ** 3, usedBytes: 0.7 * 1024 ** 3, usedPercent: 35.0 },
      swap: { totalBytes: 2 * 1024 ** 3, usedBytes: 300 * 1024 ** 2, freeBytes: 1.7 * 1024 ** 3, usedPercent: 15.0 },
      disk: { totalBytes: 48 * 1024 ** 3, usedBytes: 10 * 1024 ** 3, availableBytes: 38 * 1024 ** 3, usedPercent: 21.0, inodesTotal: 6000000, inodesUsed: 240000, inodesFree: 5760000, inodesUsedPercent: 4.0 },
    },
    storage: {
      measuredAt: new Date().toISOString(),
      databaseBytes: 1200000,
      databaseWalBytes: 4096,
      clinicalUploadsBytes: 4000000,
      medicalDocumentsBytes: 1500000,
      otherAppDataBytes: 50000,
      backupsBytes: 90000000,
      dockerStorageBytes: 3500000000,
      journalBytes: 500000000,
    },
    database: { integrityStatus: "ok", integrityCheckedAt: new Date().toISOString() },
    backups: { hostEncryptedBackupCount: 2, latestHostBackupAt: new Date().toISOString(), latestHostBackupBytes: 5400000, totalBackupBytes: 90000000 },
    infrastructure: {
      measuredAt: new Date().toISOString(),
      releaseShaShort: "81f08677",
      lastDeployAt: new Date().toISOString(),
      rollbackAvailableCount: 2,
      lastStorageAuditAt: new Date().toISOString(),
      buildkitAvailable: true,
      dockerImagesCount: 5,
      storageMaintenanceStatus: "ok",
      container: { available: true, running: true, health: "healthy", uptimeSeconds: 72000, restartCount: 0, oomKilled: false },
    },
    ...overrides,
  };
}

function evalWithSnap(snapResult: ReturnType<typeof parseHostMetricsSnapshot>, extra: Partial<Parameters<typeof evaluateSystemWarnings>[0]> = {}) {
  return evaluateSystemWarnings({
    appOk: true,
    dbUp: true,
    hrReady: true,
    uploadsWritable: true,
    documentsWritable: true,
    backupsWritable: true,
    spaceAvailable: true,
    backupAvailable: true,
    hostResult: snapResult,
    ...extra,
  });
}

async function run() {
  // 1. Valid snapshot parsing
  const valid = parseHostMetricsSnapshot(JSON.stringify(baseSnapshot()));
  assert.equal(valid.status, "ok");
  assert.equal(valid.snapshot?.stale, false);
  const okEval = evalWithSnap(valid);
  assert.equal(okEval.overallStatus, "ok");
  assert.equal(okEval.warnings.length, 0);

  // 2. Malformed JSON & unsupported schema version
  assert.equal(parseHostMetricsSnapshot("{broken").status, "malformed");
  assert.equal(parseHostMetricsSnapshot(JSON.stringify(baseSnapshot({ schemaVersion: 99 }))).status, "unsupported_version");

  // 3. Stale snapshot (> 5 minutes old)
  const oldTime = new Date(Date.now() - 600_000).toISOString();
  const stale = parseHostMetricsSnapshot(JSON.stringify(baseSnapshot({ collectedAt: oldTime })));
  assert.equal(stale.status, "stale");
  const staleEval = evalWithSnap(stale);
  assert.equal(staleEval.overallStatus, "warning");
  assert(staleEval.warnings.some((w) => w.id === "monitoring_stale"));

  // 4. Missing monitoring snapshot -> clinical app stays operational (warning, not critical)
  const missEval = evalWithSnap({ status: "missing", snapshot: null });
  assert.equal(missEval.overallStatus, "warning");
  assert(missEval.warnings.some((w) => w.id === "monitoring_unavailable"));

  // 5. Partial metrics & unsupported metric values -> invalid fields become null, never fabricated 0
  const weird = baseSnapshot();
  (weird.host.cpu as Record<string, unknown>).utilizationPercent = 150;
  (weird.host.memory as Record<string, unknown>).totalBytes = -50;
  (weird.storage as Record<string, unknown>).dockerStorageBytes = null;
  (weird.infrastructure.container as Record<string, unknown>).available = false;
  (weird.infrastructure.container as Record<string, unknown>).restartCount = null;
  const parsedWeird = parseHostMetricsSnapshot(JSON.stringify(weird));
  assert.equal(parsedWeird.status, "ok");
  assert.equal(parsedWeird.snapshot?.host.cpu.utilizationPercent, null);
  assert.equal(parsedWeird.snapshot?.host.memory.totalBytes, null);
  assert.equal(parsedWeird.snapshot?.storage.dockerStorageBytes, null);
  assert.equal(parsedWeird.snapshot?.infrastructure.container.available, false);

  // 6. Zero total Swap -> usedPercent null and no swap warnings
  const zeroSwap = baseSnapshot();
  zeroSwap.host.swap = { totalBytes: 0, usedBytes: 0, freeBytes: 0, usedPercent: 0 };
  const zsParsed = parseHostMetricsSnapshot(JSON.stringify(zeroSwap));
  assert.equal(zsParsed.snapshot?.host.swap.totalBytes, 0);
  assert.equal(zsParsed.snapshot?.host.swap.usedPercent, null);
  assert.equal(evalWithSnap(zsParsed).warnings.length, 0);

  // 7. Disk warning / critical / emergency + absolute free-space check
  for (const [pct, availGb, expectedId, expectedOverall] of [
    [83, 8, "disk_warning", "warning"],
    [91, 4, "disk_critical", "critical"],
    [96, 1.5, "disk_emergency", "critical"],
    [55, 1.5, "disk_critical", "critical"], // absolute free space < 2GiB
  ] as const) {
    const s = baseSnapshot();
    s.host.disk.usedPercent = pct;
    s.host.disk.availableBytes = availGb * 1024 ** 3;
    const ev = evalWithSnap(parseHostMetricsSnapshot(JSON.stringify(s)));
    assert(ev.warnings.some((w) => w.id === expectedId), `Expected ${expectedId} for ${pct}%/${availGb}G`);
    assert.equal(ev.overallStatus, expectedOverall);
  }

  // 8. Sustained CPU vs single short spike
  const spike = baseSnapshot();
  spike.host.cpu.utilizationPercent = 98;
  spike.host.cpu.sustainedPercent = 98;
  spike.host.cpu.sampleCount = 1;
  assert(!evalWithSnap(parseHostMetricsSnapshot(JSON.stringify(spike))).warnings.some((w) => w.category === "cpu"));

  const sustainedCpu = baseSnapshot();
  sustainedCpu.host.cpu.utilizationPercent = 95;
  sustainedCpu.host.cpu.sustainedPercent = 94;
  sustainedCpu.host.cpu.sampleCount = 4;
  assert(evalWithSnap(parseHostMetricsSnapshot(JSON.stringify(sustainedCpu))).warnings.some((w) => w.id === "cpu_critical"));

  // 9. Memory pressure (available-based)
  const memHigh = baseSnapshot();
  memHigh.host.memory.usedPercent = 93;
  memHigh.host.memory.availableBytes = 120 * 1024 ** 2;
  assert(evalWithSnap(parseHostMetricsSnapshot(JSON.stringify(memHigh))).warnings.some((w) => w.id === "memory_critical"));

  // 10. Rollback depth & restart warnings
  const lowRb = baseSnapshot();
  lowRb.infrastructure.rollbackAvailableCount = 1;
  lowRb.infrastructure.container.restartCount = 2;
  const rbEv = evalWithSnap(parseHostMetricsSnapshot(JSON.stringify(lowRb)));
  assert(rbEv.warnings.some((w) => w.id === "rollback_insufficient"));
  assert(rbEv.warnings.some((w) => w.id === "container_restarts"));

  // 11. Authorization & API contract & secret non-leakage & parallel refreshes
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "care-mon-test-"));
  const prevMetricsFile = process.env.CARE_HOST_METRICS_FILE;
  try {
    const metricsFile = path.join(tmpDir, "metrics.json");
    writeFileSync(metricsFile, JSON.stringify(baseSnapshot()), "utf8");
    process.env.CARE_HOST_METRICS_FILE = metricsFile;

    const admin = await prisma.user.create({
      data: { username: "syshealth_admin", fullName: "مدیر پایش", role: "ADMIN", passwordHash: "unused" },
    });
    const nurse = await prisma.user.create({
      data: { username: "syshealth_nurse", fullName: "پرستار پایش", role: "NURSE", passwordHash: "unused" },
    });
    const viewer = await prisma.user.create({
      data: { username: "syshealth_viewer", fullName: "بازدیدکننده پایش", role: "VIEWER", passwordHash: "unused" },
    });

    const mkReq = async (user?: { id: string; username: string; fullName: string; role: string; updatedAt: Date }) => {
      const headers = new Headers();
      if (user) {
        const tok = await signToken({ id: user.id, username: user.username, fullName: user.fullName, role: user.role as "ADMIN" | "NURSE" | "VIEWER" }, user.updatedAt);
        headers.set("cookie", `care_token=${tok}`);
      }
      return new NextRequest("http://localhost:3000/api/admin/system-health", { headers });
    };

    // Anonymous -> 401
    assert.equal((await adminHealthGet(await mkReq())).status, 401);
    assert.equal((await middleware(await mkReq())).status, 401);

    // NURSE -> 403 (both route and middleware)
    assert.equal((await adminHealthGet(await mkReq(nurse))).status, 403);
    assert.equal((await middleware(await mkReq(nurse))).status, 403);

    // VIEWER -> 403 (both route and middleware)
    assert.equal((await adminHealthGet(await mkReq(viewer))).status, 403);
    assert.equal((await middleware(await mkReq(viewer))).status, 403);

    // ADMIN -> 200 with private, no-store, no host paths, no secrets
    const adminResp = await adminHealthGet(await mkReq(admin));
    assert.equal(adminResp.status, 200);
    assert.match(adminResp.headers.get("cache-control") || "", /private.*no-store/i);
    const bodyText = await adminResp.text();
    assert(!bodyText.includes(tmpDir), "Host path leaked into admin health payload!");
    if (process.env.CARE_BANK_KEY) assert(!bodyText.includes(process.env.CARE_BANK_KEY));
    if (process.env.JWT_SECRET) assert(!bodyText.includes(process.env.JWT_SECRET));
    const body = JSON.parse(bodyText);
    assert.equal(body.overallStatus, "ok");
    assert.equal(body.host.cpu.cores, 2);
    assert.equal(body.infrastructure.rollbackAvailableCount, 2);

    // Parallel refreshes (5 concurrent requests)
    const parallel = await Promise.all(
      Array.from({ length: 5 }, async () => (await adminHealthGet(await mkReq(admin))).status)
    );
    assert.deepEqual(parallel, [200, 200, 200, 200, 200]);

    // Public /api/health must NOT expose detailed host metrics
    const pubResp = await publicHealthGet();
    assert.equal(pubResp.status, 200);
    const pubJson = await pubResp.json();
    assert.equal(pubJson.host, undefined);
    assert.equal(pubJson.storageBreakdown, undefined);
    assert.equal(pubJson.infrastructure, undefined);
  } finally {
    if (prevMetricsFile === undefined) delete process.env.CARE_HOST_METRICS_FILE;
    else process.env.CARE_HOST_METRICS_FILE = prevMetricsFile;
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log("PASS: systemHealth256 (validation, warnings, auth, parallel refreshes, public isolation)");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
