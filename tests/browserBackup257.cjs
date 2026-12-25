// Real Chromium responsive & light/dark QA for CARE v2.5.7 Admin Backup Panel.
// Uses isolated synthetic DB & synthetic data only.
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const pwPath = process.env.PLAYWRIGHT_PATH || "playwright";
const { chromium } = require(pwPath);

const REPO = path.resolve(__dirname, "..");
const OUT_DIR = process.env.QA_OUT_DIR || path.join(os.tmpdir(), "care-qa-backup-257");
fs.mkdirSync(OUT_DIR, { recursive: true });

const VIEWPORTS = [375, 390, 430, 768, 820, 1024, 1280, 1440, 1920];
const PORT = Number(process.env.QA_PORT || 3157);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ADMIN_PASS = "Admin-QA-257-Pass!";
const BACKUP_PASS = "رمز-آزمایشی-مرورگر-۲۵۷-قوی!";

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await new Promise((resolve) => {
        const req = http.get(url, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        });
        req.on("error", () => resolve(false));
        req.setTimeout(1500, () => {
          req.destroy();
          resolve(false);
        });
      });
      if (ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for server at " + url);
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "care-browser-257-"));
  let serverProc = null;
  let browser = null;
  try {
    const dbPath = path.join(work, "qa.db");
    const uploads = path.join(work, "uploads");
    const docs = path.join(uploads, "medical-documents");
    const backups = path.join(work, "backups");
    fs.mkdirSync(docs, { recursive: true });
    fs.mkdirSync(backups, { recursive: true });

    const bankKey = crypto.randomBytes(32).toString("hex");
    const jwtSecret = crypto.randomBytes(32).toString("hex");
    const env = {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(PORT),
      HOSTNAME: "127.0.0.1",
      DATABASE_URL: `file:${dbPath}`,
      CARE_UPLOAD_DIR: uploads,
      CARE_MEDICAL_DOCS_DIR: docs,
      CARE_BACKUP_DIR: backups,
      CARE_BANK_KEY: bankKey,
      JWT_SECRET: jwtSecret,
    };

    // Push schema & seed synthetic admin + legacy backup history + failed backup history + synthetic photo
    execFileSync("npx", ["prisma", "db", "push", "--skip-generate"], { cwd: REPO, env, stdio: "pipe" });
    execFileSync("python3", ["-B", "scripts/migrate_v2.py", dbPath], { cwd: REPO, env, stdio: "pipe" });

    const photoName = "qa_257_photo.jpg";
    fs.writeFileSync(path.join(uploads, photoName), Buffer.from("synthetic-qa-photo"));

    const seedCode = `
      import { prisma } from "./src/lib/prisma";
      import { hashPassword } from "./src/lib/auth";
      import { bankFingerprint, sealBankPayload } from "./src/lib/hrBank";
      async function main() {
        const hash = await hashPassword(${JSON.stringify(ADMIN_PASS)});
        const admin = await prisma.user.create({
          data: { username: "admin_qa", fullName: "مدیر آزمایشی", role: "ADMIN", passwordHash: hash },
        });
        const nurse = await prisma.user.create({
          data: { username: "nurse_qa", fullName: "پرستار آزمایشی", role: "NURSE", passwordHash: hash },
        });
        const person = await prisma.personnel.create({
          data: { userId: nurse.id, firstName: "مریم", lastName: "نمونه", birth: "1992-01-01", start: "2024-01-01" },
        });
        const spec = { iban: "IR062960000000100324200001", card: "6037991122334452", number: "0102030405001" };
        await prisma.bankAccount.create({
          data: {
            id: "ba_qa_1",
            personId: person.id,
            bank: "بانک آزمایشی",
            priority: 1,
            sealed: sealBankPayload(spec, person.id + "/ba_qa_1"),
            fingerprint: bankFingerprint(person.id, spec),
          },
        });
        await prisma.clinicalNote.create({
          data: { nurseId: nurse.id, category: "general", noteText: "یادداشت آزمایشی", photoUrl: "/api/photos/${photoName}" },
        });
        // Seed one legacy v1 history row and one failed history row to verify UI indicators
        await prisma.backupJob.create({
          data: {
            ownerId: admin.id,
            actor: admin.fullName,
            kind: "full",
            status: "expired",
            progress: 100,
            bytes: 2_450_000,
            createdAt: new Date(Date.now() - 3 * 86400_000),
            expiresAt: new Date(Date.now() - 2 * 86400_000),
            downloadedAt: new Date(Date.now() - 3 * 86400_000 + 600_000),
            formatVersion: 1,
            appVersion: "2.5.6",
            selfContained: false,
            includesBankRecovery: false,
            verificationStatus: null,
          },
        });
        await prisma.backupJob.create({
          data: {
            ownerId: admin.id,
            actor: admin.fullName,
            kind: "full",
            status: "failed",
            progress: 40,
            bytes: 0,
            createdAt: new Date(Date.now() - 2 * 86400_000),
            expiresAt: new Date(Date.now() - 86400_000),
            verificationStatus: "failed",
            error: "فضای آزاد دیسک برای ساخت و بررسی پشتیبان کافی نیست.",
          },
        });
        await prisma.$disconnect();
      }
      main().catch((e) => { console.error(e); process.exit(1); });
    `;
    execFileSync("npx", ["tsx", "-e", seedCode], { cwd: REPO, env, stdio: "inherit" });

    // Start built standalone server
    serverProc = spawn("node", [".next/standalone/server.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    await waitForServer(`${BASE_URL}/api/health`);

    const launchOpts = { headless: true };
    if (fs.existsSync("/usr/bin/google-chrome")) launchOpts.executablePath = "/usr/bin/google-chrome";
    browser = await chromium.launch(launchOpts);

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "fa-IR" });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    // Login via API so we open /backups directly without aborting /dashboard's initial fetch
    const loginRes = await context.request.post(`${BASE_URL}/api/auth/login`, {
      data: { username: "admin_qa", password: ADMIN_PASS },
    });
    assert.equal(loginRes.status(), 200, "Admin login failed");

    // Navigate to backup page
    await page.goto(`${BASE_URL}/backups`, { waitUntil: "networkidle" });
    await page.waitForSelector('text=پشتیبان‌گیری و بازیابی اضطراری', { timeout: 15000 });

    // Verify Persian warnings and full-backup description
    const bodyText = await page.innerText("body");
    assert(bodyText.includes("پشتیبان کامل سامانه"), "Missing full-backup description");
    assert(bodyText.includes("در صورت فراموشی رمز، امکان بازیابی این فایل وجود ندارد"), "Missing password loss warning");
    assert(bodyText.includes("می‌تواند اطلاعات ذخیره‌شده از جمله اطلاعات بانکی را بازیابی کند"), "Missing access warning");
    assert(bodyText.includes("پشتیبان قدیمی"), "Missing legacy history label");
    assert(bodyText.includes("نیازمند کلید بانکی قبلی"), "Missing legacy bank key notice");
    assert(bodyText.includes("وضعیت بازیابی بررسی نشده"), "Missing unverified legacy label");
    assert(bodyText.includes("فضای آزاد دیسک برای ساخت و بررسی پشتیبان کافی نیست"), "Missing failed item error message");
    assert(!bodyText.includes(bankKey), "CARE_BANK_KEY leaked in DOM!");

    // Test password visibility toggle & mismatch validation
    await page.fill('input[name="passphrase"]', BACKUP_PASS);
    await page.fill('input[name="confirm"]', "mismatch-password-999");
    await page.waitForSelector("text=دو رمز فایل پشتیبان یکسان نیستند");
    const toggleBtn = page.locator('button[aria-label="نمایش رمز فایل پشتیبان"]').first();
    await toggleBtn.click();
    assert.equal(await page.locator('input[name="passphrase"]').getAttribute("type"), "text");
    await page.locator('button[aria-label="پنهان کردن رمز فایل پشتیبان"]').first().click();
    assert.equal(await page.locator('input[name="passphrase"]').getAttribute("type"), "password");

    // Screenshot 01: Desktop Light (validation visible)
    await page.screenshot({ path: path.join(OUT_DIR, "01-desktop-light-validation.png"), fullPage: true });

    // Create a real self-contained full backup via UI!
    await page.fill('input[name="password"]', ADMIN_PASS);
    await page.fill('input[name="passphrase"]', BACKUP_PASS);
    await page.fill('input[name="confirm"]', BACKUP_PASS);
    await page.click('button:has-text("ساخت نسخهٔ پشتیبان")');

    // Wait for verified ready backup row with self-contained badges!
    await page.waitForSelector("text=پشتیبان کامل و مستقل", { timeout: 45000 });
    await page.waitForSelector("text=اطلاعات بانکی قابل بازیابی", { timeout: 15000 });
    await page.waitForSelector("text=صحت پشتیبان تأیید شده (بازیابی کامل و بانکی)", { timeout: 15000 });

    // Confirm passwords cleared from inputs and never saved in storage
    assert.equal(await page.locator('input[name="passphrase"]').inputValue(), "");
    assert.equal(await page.locator('input[name="confirm"]').inputValue(), "");
    const storageCheck = await page.evaluate(() => ({
      ls: JSON.stringify(localStorage),
      ss: JSON.stringify(sessionStorage),
      url: location.href,
    }));
    assert(!storageCheck.ls.includes(BACKUP_PASS) && !storageCheck.ss.includes(BACKUP_PASS) && !storageCheck.url.includes(BACKUP_PASS));

    // Screenshot 02: Desktop Light Ready + Verified History
    await page.screenshot({ path: path.join(OUT_DIR, "02-desktop-light-verified.png"), fullPage: true });

    // Open download confirmation form & capture screenshot
    await page.click('button:has-text("دانلود فایل پشتیبان")');
    await page.waitForSelector('text=تأیید و دانلود فایل');
    await page.screenshot({ path: path.join(OUT_DIR, "03-desktop-download-reauth.png"), fullPage: true });
    await page.click('button:has-text("انصراف")');

    // Switch to Dark Mode and capture
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT_DIR, "04-desktop-dark-verified.png"), fullPage: true });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    // Verify ALL 9 viewports (375..1920) have zero horizontal overflow
    for (const width of VIEWPORTS) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(overflow <= 1, `Horizontal overflow ${overflow}px at viewport ${width}px`);
      if (width === 375) {
        await page.screenshot({ path: path.join(OUT_DIR, "05-mobile-375-light.png"), fullPage: true });
        await page.evaluate(() => document.documentElement.classList.add("dark"));
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(OUT_DIR, "06-mobile-375-dark.png"), fullPage: true });
        await page.evaluate(() => document.documentElement.classList.remove("dark"));
      }
      if (width === 768) {
        await page.screenshot({ path: path.join(OUT_DIR, "07-tablet-768-light.png"), fullPage: true });
      }
    }

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
    console.log(`PASS: browserBackup257 across ${VIEWPORTS.length} viewports (light+dark, zero overflow, zero errors). Screenshots: ${OUT_DIR}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (serverProc) serverProc.kill("SIGTERM");
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
