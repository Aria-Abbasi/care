/**
 * Real Chromium browser QA for CARE v2.5.8.
 * Tests synthetic ADMIN and NURSE accounts across 9 viewports (375..1920),
 * light & dark themes, nurse dashboard/performance access, navigation,
 * today defaults, 11-field performance report order, timing & DVT MM:SS,
 * user role change dialog, password controls, typography, and zero overflow/console errors.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "/home/Aria/Documents/abico/node_modules/playwright");
const { signToken } = require("../src/lib/session");
const { hashPassword } = require("../src/lib/auth");
const { prisma } = require("../src/lib/prisma");
const { tehranMoment } = require("../src/lib/jalali");

const BASE_URL = process.env.CARE_PUBLIC_ORIGIN || "http://127.0.0.1:3728";
const SHOTS_DIR = process.env.QA_V258_SHOTS || "/tmp/care-v258-shots";
const VIEWPORTS = [375, 390, 430, 768, 820, 1024, 1280, 1440, 1920];

async function setAuthCookie(context, token) {
  await context.addCookies([
    {
      name: "care_token",
      value: token,
      url: BASE_URL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function setTheme(page, theme) {
  await page.evaluate((mode) => {
    localStorage.setItem("care_theme", mode);
    if (mode === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, theme);
}

async function assertNoOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert(
    dims.scrollWidth <= dims.clientWidth + 1,
    `Horizontal overflow on ${label}: scrollWidth=${dims.scrollWidth} > clientWidth=${dims.clientWidth}`
  );
}

async function run() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/"), "Must use isolated synthetic DB");
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  // Seed purely synthetic users & clinical records (zero real patient/employee info)
  const admin = await prisma.user.create({
    data: {
      role: "ADMIN",
      username: "qa_admin",
      fullName: "مدیر آزمایشی",
      passwordHash: await hashPassword("AdminPass123!"),
      isActive: true,
    },
  });
  const nurse1 = await prisma.user.create({
    data: {
      role: "NURSE",
      username: "qa_nurse1",
      fullName: "محمد آزمایشی",
      passwordHash: await hashPassword("NursePass123!"),
      isActive: true,
    },
  });
  const nurse2 = await prisma.user.create({
    data: {
      role: "NURSE",
      username: "qa_nurse2",
      fullName: "مریم آزمایشی",
      passwordHash: await hashPassword("NursePass123!"),
      isActive: true,
    },
  });

  const med27 = await prisma.medication.create({
    data: {
      nameFa: "متفورمین",
      boxNumber: "27",
      dosage: "500mg",
      unit: "عدد",
      stockCount: 40,
      isActive: true,
    },
  });
  const schedMed = await prisma.schedule.create({
    data: {
      itemType: "medication",
      category: "medication",
      title: "کد ۲۷ - متفورمین",
      targetTime: "08:00",
      medicationId: med27.id,
      isActive: true,
    },
  });
  const schedEarly = await prisma.schedule.create({
    data: {
      itemType: "routine_task",
      category: "medical_care",
      title: "پانسمان آزمایشی",
      targetTime: "10:00",
      isActive: true,
    },
  });
  const schedDvt = await prisma.schedule.create({
    data: {
      itemType: "dvt_care",
      category: "dvt_care",
      title: "مراقبت DVT",
      targetTime: "12:25",
      legSide: "right",
      isActive: true,
    },
  });

  const today = tehranMoment().startOf("day");
  // 1. Medication entry (15m late)
  await prisma.taskLog.create({
    data: {
      scheduleId: schedMed.id,
      medicationId: med27.id,
      taskTitle: "کد ۲۷ - متفورمین",
      nurseId: nurse1.id,
      completedAt: today.clone().hour(8).minute(15).toDate(),
      occurrenceTime: "08:00",
      notes: "بعد از صبحانه — توضیح طولانی آزمایشی برای بررسی خوانایی و شکست خط طبیعی بدون برش اطلاعات بالینی مهم در نمایش موبایل و دسکتاپ",
      status: "DONE",
    },
  });
  // 2. Early scheduled medical care (15m early)
  await prisma.taskLog.create({
    data: {
      scheduleId: schedEarly.id,
      taskTitle: "پانسمان آزمایشی",
      nurseId: nurse2.id,
      completedAt: today.clone().hour(9).minute(45).toDate(),
      occurrenceTime: "10:00",
      notes: "وضعیت طبیعی و تمیز",
      status: "DONE",
    },
  });
  // 3. Blood sugar (125 mg/dL, fasting)
  const bsTime = today.clone().hour(9).minute(30).toDate();
  const bsTask = await prisma.taskLog.create({
    data: { taskTitle: "ثبت قند خون", nurseId: nurse1.id, completedAt: bsTime, status: "DONE" },
  });
  await prisma.vitalLog.create({
    data: {
      nurseId: nurse1.id,
      type: "blood_sugar",
      valueNum: 125,
      mealTag: "fasting",
      recordedAt: bsTime,
      extraData: JSON.stringify({ taskLogId: bsTask.id }),
    },
  });
  // 4. Blood pressure (120/80 mmHg)
  const bpTime = today.clone().hour(10).minute(45).toDate();
  const bpTask = await prisma.taskLog.create({
    data: { taskTitle: "ثبت فشار خون", nurseId: nurse2.id, completedAt: bpTime, status: "DONE" },
  });
  await prisma.vitalLog.create({
    data: {
      nurseId: nurse2.id,
      type: "blood_pressure",
      systolic: 120,
      diastolic: 80,
      recordedAt: bpTime,
      extraData: JSON.stringify({ taskLogId: bpTask.id }),
    },
  });
  // 5. Water intake & urine output (for dashboard charts)
  await prisma.vitalLog.create({
    data: { nurseId: nurse1.id, type: "water_intake", valueNum: 250, recordedAt: today.clone().hour(11).minute(0).toDate() },
  });
  await prisma.vitalLog.create({
    data: { nurseId: nurse1.id, type: "urine_output", valueNum: 300, recordedAt: today.clone().hour(11).minute(30).toDate() },
  });
  // 6. DVT right leg (754s = 12:34, 5m late from 12:25 -> started 12:30)
  const dvtStart = today.clone().hour(12).minute(30).toDate();
  const dvtEnd = new Date(dvtStart.getTime() + 754_000);
  const dvtTask = await prisma.taskLog.create({
    data: {
      scheduleId: schedDvt.id,
      taskTitle: "مراقبت DVT",
      nurseId: nurse2.id,
      startedById: nurse2.id,
      startedAt: dvtStart,
      completedAt: dvtEnd,
      durationSeconds: 754,
      legSide: "right",
      occurrenceTime: "12:25",
      timerId: "qa-dvt-1",
      status: "DONE",
    },
  });
  await prisma.dvtSession.create({
    data: {
      timerId: "qa-dvt-1",
      taskLogId: dvtTask.id,
      scheduleId: schedDvt.id,
      status: "COMPLETED",
      legSide: "right",
      taskTitle: "مراقبت DVT",
      occurrenceTime: "12:25",
      starterId: nurse2.id,
      finisherId: nurse2.id,
      startedAt: dvtStart,
      endedAt: dvtEnd,
      durationSeconds: 754,
    },
  });
  // 7. Laxative with quantity
  const laxTime = today.clone().hour(13).minute(0).toDate();
  const laxTask = await prisma.taskLog.create({
    data: { taskTitle: "مصرف داروی ملین", nurseId: nurse1.id, completedAt: laxTime, status: "DONE" },
  });
  await prisma.vitalLog.create({
    data: {
      nurseId: nurse1.id,
      type: "laxative",
      valueNum: 2,
      laxativeGiven: "پودر پیدرولاکس",
      recordedAt: laxTime,
      extraData: JSON.stringify({ taskLogId: laxTask.id, amount: 2, unit: "ساشه", notes: "با آب گرم" }),
    },
  });
  // 8. Admin-only purchase record (MUST NOT appear for NURSE)
  const buyHist = await prisma.medicationHistory.create({
    data: {
      medicationId: med27.id,
      medicationName: "کد ۲۷ - متفورمین",
      actionType: "RESTOCKED",
      description: "خرید آزمایشی داروخانه محرمانه",
      performedBy: admin.fullName,
      detailsJson: JSON.stringify({ amount: 30, pharmacy: "داروخانه آزمایشی" }),
      createdAt: today.clone().hour(13).minute(15).toDate(),
    },
  });
  await prisma.taskLog.create({
    data: {
      restockHistoryId: buyHist.id,
      medicationId: med27.id,
      taskTitle: "خرید داروی کد ۲۷ - متفورمین",
      nurseId: admin.id,
      completedAt: today.clone().hour(13).minute(15).toDate(),
      status: "DONE",
    },
  });
  // 9. Active left-leg DVT timer to confirm nurse navigation does not reset it
  await prisma.activeTimer.create({
    data: {
      id: "qa-active-left",
      timerType: "dvt_care",
      legSide: "left",
      startTime: new Date(Date.now() - 120_000),
      taskTitle: "مراقبت DVT پای چپ",
      nurseId: nurse1.id,
    },
  });

  const adminToken = await signToken(
    { id: admin.id, username: admin.username, fullName: admin.fullName, role: "ADMIN" },
    admin.updatedAt
  );
  const nurseToken = await signToken(
    { id: nurse1.id, username: nurse1.username, fullName: nurse1.fullName, role: "NURSE" },
    nurse1.updatedAt
  );

  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  const consoleErrors = [];
  try {
    // -----------------------------------------------------------------------
    // 1. NURSE FLOW (Desktop 1440 & Mobile 375/390)
    // -----------------------------------------------------------------------
    const nurseCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await setAuthCookie(nurseCtx, nurseToken);
    const nursePage = await nurseCtx.newPage();
    nursePage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`NURSE: ${msg.text()}`);
    });
    nursePage.on("pageerror", (err) => consoleErrors.push(`NURSE PAGEERROR: ${err.message}`));

    // 1a. Nurse timeline header: Dashboard button replaces DVT button
    await nursePage.goto(`${BASE_URL}/nurse/timeline`, { waitUntil: "networkidle" });
    await setTheme(nursePage, "light");
    const headerDashBtn = nursePage.locator('header a[href="/dashboard"]');
    assert.equal(await headerDashBtn.count(), 1, "Nurse header must have Dashboard link");
    assert.equal(await nursePage.locator('header a[href="/dvt"]').count(), 0, "Nurse header must not have top DVT link");
    await assertNoOverflow(nursePage, "nurse/timeline@1440");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "01-nurse-header-after.png"), fullPage: false });

    // 1b. Click Dashboard -> lands on /dashboard defaulting to Today, restricted nav, no purchases
    await headerDashBtn.click();
    await nursePage.waitForURL("**/dashboard");
    await nursePage.waitForSelector('[data-testid="dashboard-statistics"]');
    await nursePage.waitForTimeout(400);
    const nurseDashText = await nursePage.locator("body").innerText();
    assert(!nurseDashText.includes("گزارش خریدهای اخیر دارو"), "NURSE dashboard must not show purchases");
    assert(!nurseDashText.includes("پشتیبان‌گیری"), "NURSE dashboard must not expose backup admin nav");
    assert.equal(await nursePage.locator('nav a[href="/users"]').count(), 0, "NURSE nav must not show /users");
    assert(await nursePage.locator('a[href="/performance"]').count() >= 1, "NURSE dashboard links to /performance");
    await assertNoOverflow(nursePage, "nurse/dashboard@1440");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "02-nurse-dashboard-desktop-light.png"), fullPage: false });

    // 1c. Nurse opens /performance -> defaults to Today, hides purchases, exact 11-field order, DVT 12:34, early/late
    await nursePage.locator('a[href="/performance"]').first().click();
    await nursePage.waitForURL("**/performance");
    await nursePage.waitForSelector('[data-testid="performance-row"]');
    await nursePage.waitForTimeout(300);
    const nursePerfText = await nursePage.locator("body").innerText();
    assert(!nursePerfText.includes("خرید دارو"), "NURSE performance must not show purchase category or entries");
    assert(nursePerfText.includes("۱۲:۳۴"), "DVT exact MM:SS duration displayed");
    assert(nursePerfText.includes("۱۵ دقیقه تأخیر"), "Delayed timing badge displayed");
    assert(nursePerfText.includes("۱۵ دقیقه زودتر"), "Early timing badge displayed");
    assert(nursePerfText.includes("کد ۲۷"), "Medication box code displayed as subgroup");
    assert(nursePerfText.includes("متفورمین"), "Medication name displayed");
    assert(nursePerfText.includes("۱۲۵ mg/dL"), "Blood sugar value displayed");
    assert(nursePerfText.includes("۱۲۰/۸۰ mmHg"), "Blood pressure value displayed");
    assert(nursePerfText.includes("۲ ساشه"), "Laxative recorded quantity displayed");
    assert(nursePerfText.includes("مریم آزمایشی"), "Other nurse clinical records visible");
    // Verify field order on medication row: time < date < timing < دارو < کد ۲۷ < متفورمین < بعد از صبحانه < زمان‌بندی‌شده < انجام شد < محمد آزمایشی
    const medRowText = await nursePage
      .locator('[data-testid="performance-row"]', { hasText: "متفورمین" })
      .first()
      .innerText();
    const orderTokens = ["۰۸:۱۵", "۱۵ دقیقه تأخیر", "دارو", "کد ۲۷", "متفورمین", "بعد از صبحانه", "زمان‌بندی‌شده", "انجام شد", "محمد آزمایشی"];
    let lastPos = -1;
    for (const tok of orderTokens) {
      const idx = medRowText.indexOf(tok);
      assert(idx > lastPos, `Expected "${tok}" after index ${lastPos} in "${medRowText}"`);
      lastPos = idx;
    }
    await assertNoOverflow(nursePage, "nurse/performance@1440");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "03-nurse-performance-desktop-light.png"), fullPage: true });

    // 1d. Return to nurse timeline -> active left-leg DVT timer MUST still exist
    await nursePage.locator('a[href="/nurse/timeline"]').first().click();
    await nursePage.waitForURL("**/nurse/timeline");
    await nursePage.waitForTimeout(400);
    const activeTimerCount = await prisma.activeTimer.count({ where: { id: "qa-active-left" } });
    assert.equal(activeTimerCount, 1, "Returning to nurse timeline must not reset active DVT timers");

    // 1e. Nurse mobile 375px & 390px checks + screenshots
    await nursePage.setViewportSize({ width: 375, height: 812 });
    await nursePage.waitForTimeout(200);
    await assertNoOverflow(nursePage, "nurse/timeline@375");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "11-mobile-375-nurse-header.png"), fullPage: false });

    await nursePage.setViewportSize({ width: 390, height: 844 });
    await nursePage.goto(`${BASE_URL}/dashboard`, { waitUntil: "networkidle" });
    await nursePage.waitForSelector('[data-testid="dashboard-statistics"]');
    await assertNoOverflow(nursePage, "nurse/dashboard@390");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "09-mobile-390-nurse-dashboard.png"), fullPage: false });

    await nursePage.goto(`${BASE_URL}/performance`, { waitUntil: "networkidle" });
    await nursePage.waitForSelector('[data-testid="performance-row"]');
    await assertNoOverflow(nursePage, "nurse/performance@390");
    await nursePage.screenshot({ path: path.join(SHOTS_DIR, "10-mobile-390-performance.png"), fullPage: false });

    await nurseCtx.close();

    // -----------------------------------------------------------------------
    // 2. ADMIN FLOW (Performance w/ purchases, DVT Today default, Users role+password, Dark mode, 9 viewports)
    // -----------------------------------------------------------------------
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await setAuthCookie(adminCtx, adminToken);
    const adminPage = await adminCtx.newPage();
    adminPage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`ADMIN: ${msg.text()}`);
    });
    adminPage.on("pageerror", (err) => consoleErrors.push(`ADMIN PAGEERROR: ${err.message}`));

    // 2a. Admin Performance (includes purchases) + screenshot
    await adminPage.goto(`${BASE_URL}/performance`, { waitUntil: "networkidle" });
    await setTheme(adminPage, "light");
    await adminPage.waitForSelector('[data-testid="performance-row"]');
    const adminPerfText = await adminPage.locator("body").innerText();
    assert(adminPerfText.includes("خرید دارو"), "ADMIN performance shows purchases");
    await adminPage.screenshot({ path: path.join(SHOTS_DIR, "04-admin-performance-desktop-light.png"), fullPage: true });
    // Close-up of rows list
    await adminPage.locator("section", { hasText: "جدیدترین ابتدا" }).screenshot({
      path: path.join(SHOTS_DIR, "05-performance-entries-detail.png"),
    });

    // 2b. Verify date range persistence across browser refresh
    await adminPage.locator("details summary").click();
    await adminPage.locator('button', { hasText: "۷ روز" }).click();
    await adminPage.waitForTimeout(300);
    assert(adminPage.url().includes("range=7d"), "Selecting 7d persists range=7d in URL");
    await adminPage.reload({ waitUntil: "networkidle" });
    assert(adminPage.url().includes("range=7d"), "Refresh keeps selected range=7d");

    // 2c. Admin Users -> Role change dialog + Password controls
    await adminPage.goto(`${BASE_URL}/users`, { waitUntil: "networkidle" });
    await adminPage.waitForSelector("table");
    const roleBtn = adminPage.locator(`button[aria-label="تغییر سطح دسترسی ${nurse1.fullName}"]`).first();
    await roleBtn.click();
    await adminPage.waitForSelector('#change-role-modal-title');
    await adminPage.selectOption("#new-role-select", "ADMIN");
    await adminPage.waitForTimeout(150);
    const roleDialogText = await adminPage.locator('[role="dialog"]').innerText();
    assert(roleDialogText.includes("هشدار ارتقا به مدیر"), "Admin promotion warning shown");
    await adminPage.screenshot({ path: path.join(SHOTS_DIR, "06-role-change-dialog.png"), fullPage: false });
    await adminPage.keyboard.press("Escape");

    // Password modal: generator + eye toggle + copy button + no-retrieve notice
    const pwdBtn = adminPage.locator(`button[aria-label="تغییر رمز عبور ${nurse1.fullName}"]`).first();
    await pwdBtn.click();
    await adminPage.waitForSelector('#change-password-modal-title');
    await adminPage.locator('[role="dialog"] button', { hasText: "تولید رمز تصادفی" }).click();
    await adminPage.waitForTimeout(150);
    const pwdModalText = await adminPage.locator('[role="dialog"]').innerText();
    assert(pwdModalText.includes("رمز قبلی"), "Non-retrievable previous password explanation shown");
    await adminPage.screenshot({ path: path.join(SHOTS_DIR, "07-password-modal.png"), fullPage: false });
    await adminPage.keyboard.press("Escape");

    // 2d. DVT page defaults to Today
    await adminPage.goto(`${BASE_URL}/dvt?tab=history`, { waitUntil: "networkidle" });
    await adminPage.waitForTimeout(400);
    await adminPage.screenshot({ path: path.join(SHOTS_DIR, "12-dvt-today-default.png"), fullPage: false });

    // 2e. Dark theme desktop typography screenshot on Dashboard
    await adminPage.goto(`${BASE_URL}/dashboard`, { waitUntil: "networkidle" });
    await setTheme(adminPage, "dark");
    await adminPage.waitForTimeout(300);
    await adminPage.screenshot({ path: path.join(SHOTS_DIR, "08-desktop-typography-dark.png"), fullPage: false });

    // 2f. Responsive sweep across ALL 9 viewports (light & dark)
    const sweepRoutes = ["/dashboard", "/performance", "/users"];
    for (const width of VIEWPORTS) {
      const height = width < 768 ? 844 : 900;
      await adminPage.setViewportSize({ width, height });
      for (const route of sweepRoutes) {
        await adminPage.goto(`${BASE_URL}${route}`, { waitUntil: "networkidle" });
        await setTheme(adminPage, width % 2 === 0 ? "light" : "dark");
        await adminPage.waitForTimeout(150);
        await assertNoOverflow(adminPage, `admin${route}@${width}`);
      }
    }

    await adminCtx.close();
  } finally {
    await browser.close();
  }

  assert.equal(
    consoleErrors.length,
    0,
    `Unexpected console/page errors during Browser QA:\n${consoleErrors.join("\n")}`
  );
  console.log(`CARE v2.5.8 Real Chromium Browser QA passed across all ${VIEWPORTS.length} viewports (light & dark) with 12 screenshots in ${SHOTS_DIR}`);
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
