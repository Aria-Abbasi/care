/**
 * Real Chromium browser QA for CARE v2.5.6 Admin System Health dashboard.
 * Uses isolated synthetic DB + synthetic host metrics snapshots across 9 viewports,
 * light & dark themes, warning/critical/unavailable states, and role checks.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const { signToken } = require("../src/lib/session");
const { prisma } = require("../src/lib/prisma");

const BASE_URL = process.env.CARE_PUBLIC_ORIGIN || "http://127.0.0.1:3726";
const METRICS_FILE = process.env.CARE_HOST_METRICS_FILE;
const SHOTS_DIR = process.env.QA_HEALTH_SHOTS;

function makeSnapshot(variant) {
  const now = new Date().toISOString();
  if (variant === "normal") {
    return {
      schemaVersion: 1,
      collectedAt: now,
      host: {
        uptimeSeconds: 8294400,
        cpu: { utilizationPercent: 14.2, sustainedPercent: 12.8, sampleCount: 5, cores: 2, load1m: 0.14, load5m: 0.16, load15m: 0.15 },
        memory: { totalBytes: 2040109465, availableBytes: 1320000000, usedBytes: 720109465, usedPercent: 35.3 },
        swap: { totalBytes: 2147483648, usedBytes: 340000000, freeBytes: 1807483648, usedPercent: 15.8 },
        disk: { totalBytes: 50839412736, usedBytes: 10800000000, availableBytes: 40039412736, usedPercent: 21.2, inodesTotal: 6146560, inodesUsed: 235000, inodesFree: 5911560, inodesUsedPercent: 3.8 },
      },
      storage: {
        measuredAt: now,
        databaseBytes: 1280000,
        databaseWalBytes: 32768,
        clinicalUploadsBytes: 4120000,
        medicalDocumentsBytes: 1580000,
        otherAppDataBytes: 64000,
        backupsBytes: 92274688,
        dockerStorageBytes: 1850000000,
        journalBytes: 512000000,
      },
      database: { integrityStatus: "ok", integrityCheckedAt: now },
      backups: { hostEncryptedBackupCount: 3, latestHostBackupAt: now, latestHostBackupBytes: 5412000, totalBackupBytes: 92274688 },
      infrastructure: {
        measuredAt: now,
        releaseShaShort: "a1b2c3d4",
        lastDeployAt: now,
        rollbackAvailableCount: 2,
        lastStorageAuditAt: now,
        buildkitAvailable: true,
        dockerImagesCount: 4,
        storageMaintenanceStatus: "ok",
        container: { available: true, running: true, health: "healthy", uptimeSeconds: 86400, restartCount: 0, oomKilled: false },
      },
    };
  }
  if (variant === "disk_warning") {
    const s = makeSnapshot("normal");
    s.host.disk.usedPercent = 84.5;
    s.host.disk.usedBytes = 42959000000;
    s.host.disk.availableBytes = 7880000000;
    s.infrastructure.storageMaintenanceStatus = "warning";
    return s;
  }
  if (variant === "critical") {
    const s = makeSnapshot("normal");
    s.host.disk.usedPercent = 96.2;
    s.host.disk.usedBytes = 48900000000;
    s.host.disk.availableBytes = 900000000;
    s.host.memory.usedPercent = 93.8;
    s.host.memory.availableBytes = 126000000;
    s.host.memory.usedBytes = 1914000000;
    s.host.cpu.utilizationPercent = 96.0;
    s.host.cpu.sustainedPercent = 94.5;
    s.host.cpu.sampleCount = 5;
    s.infrastructure.storageMaintenanceStatus = "emergency";
    s.infrastructure.rollbackAvailableCount = 1;
    return s;
  }
  return null;
}

function writeSnapshot(variant) {
  if (variant === "missing") {
    if (fs.existsSync(METRICS_FILE)) fs.unlinkSync(METRICS_FILE);
  } else {
    fs.writeFileSync(METRICS_FILE, JSON.stringify(makeSnapshot(variant)), "utf8");
  }
}

async function run() {
  assert(METRICS_FILE, "CARE_HOST_METRICS_FILE required");
  assert(SHOTS_DIR, "QA_HEALTH_SHOTS required");
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  const admin = await prisma.user.create({
    data: { role: "ADMIN", username: "qa_health_admin", fullName: "مدیر آزمایشی سلامت", passwordHash: "unused" },
  });
  const nurse = await prisma.user.create({
    data: { role: "NURSE", username: "qa_health_nurse", fullName: "پرستار آزمایشی", passwordHash: "unused" },
  });
  const viewer = await prisma.user.create({
    data: { role: "VIEWER", username: "qa_health_viewer", fullName: "مشاهده‌گر آزمایشی", passwordHash: "unused" },
  });
  await prisma.backupJob.create({
    data: {
      ownerId: admin.id,
      actor: admin.fullName,
      kind: "full",
      status: "ready",
      progress: 100,
      bytes: 5412000,
      expiresAt: new Date(Date.now() + 86400_000),
      downloadedAt: new Date(),
    },
  });

  const adminToken = await signToken({ id: admin.id, username: admin.username, fullName: admin.fullName, role: "ADMIN" }, admin.updatedAt);
  const nurseToken = await signToken({ id: nurse.id, username: nurse.username, fullName: nurse.fullName, role: "NURSE" }, nurse.updatedAt);
  const viewerToken = await signToken({ id: viewer.id, username: viewer.username, fullName: viewer.fullName, role: "VIEWER" }, viewer.updatedAt);

  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  try {
    // 1. Verify anonymous, NURSE and VIEWER cannot access /system-health or /api/admin/system-health
    const anonCtx = await browser.newContext();
    const anonApi = await anonCtx.request.get(`${BASE_URL}/api/admin/system-health`);
    assert.equal(anonApi.status(), 401, "Anonymous should receive 401 from /api/admin/system-health");
    await anonCtx.close();

    for (const [role, tok] of [["NURSE", nurseToken], ["VIEWER", viewerToken]]) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addCookies([{ name: "care_token", value: tok, url: BASE_URL }]);
      const apiResp = await ctx.request.get(`${BASE_URL}/api/admin/system-health`);
      assert.equal(apiResp.status(), 403, `${role} should receive 403 from /api/admin/system-health`);
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/system-health`, { waitUntil: "networkidle" });
      assert(!page.url().includes("/system-health"), `${role} was not redirected away from /system-health!`);
      await ctx.close();
    }

    // 2. Admin context across all 9 required viewports + light/dark + states
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: "care_token", value: adminToken, url: BASE_URL }]);
    const page = await ctx.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    let apiReqCount = 0;
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("request", (req) => {
      if (req.url().includes("/api/admin/system-health")) apiReqCount++;
    });

    // Normal state on desktop 1440px (light)
    writeSnapshot("normal");
    await page.goto(`${BASE_URL}/system-health`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="overall-status-badge"]');

    // Check RTL, Persian digits, progressbars, zero horizontal overflow
    const meta = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      badge: document.querySelector('[data-testid="overall-status-badge"]')?.textContent?.trim(),
      bars: document.querySelectorAll('[role="progressbar"]').length,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      bodyText: document.body.innerText,
    }));
    assert.equal(meta.dir, "rtl");
    assert(meta.badge?.includes("سالم"), `Unexpected badge: ${meta.badge}`);
    assert.equal(meta.bars, 4, "Expected 4 resource progress bars");
    assert.equal(meta.overflow, false, "Horizontal overflow on 1440px!");
    assert(/[۰-۹]/.test(meta.bodyText), "Expected Persian digits");

    // 1. Desktop normal health
    await page.screenshot({ path: path.join(SHOTS_DIR, "01-desktop-normal.png"), fullPage: true });

    // 9. Expanded infrastructure details
    await page.click('[data-testid="toggle-infra-details"]');
    await page.waitForSelector('[data-testid="infra-technical-details"]');
    await page.locator('[data-testid="infra-technical-details"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS_DIR, "09-expanded-infra-details.png"), fullPage: false });

    // 8. Backup section
    await page.locator('[data-testid="backup-section"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS_DIR, "08-backup-section.png"), fullPage: false });
    await page.click('[data-testid="toggle-infra-details"]'); // collapse back

    // 10. Manual refresh test (no duplicate overlapping requests)
    const beforeRefresh = apiReqCount;
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-testid="refresh-health-btn"]');
    await page.waitForTimeout(400);
    assert.equal(apiReqCount, beforeRefresh + 1, "Manual refresh should issue exactly 1 request");
    await page.screenshot({ path: path.join(SHOTS_DIR, "10-successful-refresh.png"), fullPage: false });

    // 2. Desktop dark mode
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(SHOTS_DIR, "02-desktop-dark.png"), fullPage: true });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    // All 9 required viewports overflow check + Tablet & Mobile screenshots
    const viewports = [
      [375, 812],
      [390, 844],
      [430, 932],
      [768, 1024],
      [820, 1180],
      [1024, 768],
      [1280, 800],
      [1440, 900],
      [1920, 1080],
    ];
    for (const [w, h] of viewports) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(100);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(ov, false, `Horizontal overflow detected at ${w}x${h}!`);
      if (w === 820) {
        await page.screenshot({ path: path.join(SHOTS_DIR, "03-tablet-health.png"), fullPage: true });
      }
      if (w === 390) {
        await page.screenshot({ path: path.join(SHOTS_DIR, "04-mobile-normal.png"), fullPage: true });
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });

    // 5. Disk warning state
    writeSnapshot("disk_warning");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="warning-disk_warning"]');
    await page.screenshot({ path: path.join(SHOTS_DIR, "05-disk-warning.png"), fullPage: true });

    // 6. Critical resource condition
    writeSnapshot("critical");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="warning-disk_emergency"]');
    await page.waitForSelector('[data-testid="warning-memory_critical"]');
    await page.waitForSelector('[data-testid="warning-cpu_critical"]');
    await page.screenshot({ path: path.join(SHOTS_DIR, "06-critical-resource.png"), fullPage: true });

    // 7. Monitoring unavailable
    writeSnapshot("missing");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="monitoring-unavailable-card"]');
    await page.screenshot({ path: path.join(SHOTS_DIR, "07-monitoring-unavailable.png"), fullPage: true });

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);

    await ctx.close();
    console.log(`PASS: browserHealth256 (9 viewports, light/dark, 10 screenshots in ${SHOTS_DIR}, 0 console/page errors)`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
