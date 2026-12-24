const assert = require("node:assert/strict");
const { chromium } = require(
  process.env.PLAYWRIGHT_CORE_PATH || "playwright-core",
);
const { signToken } = require("../src/lib/session");
const { prisma } = require("../src/lib/prisma");

async function run() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/care-browser."));
  assert(process.env.CARE_UPLOAD_DIR?.startsWith("/tmp/care-browser."));
  const u = await prisma.user.create({
    data: {
      role: "ADMIN",
      username: "qa",
      fullName: "کاربر آزمایشی",
      passwordHash: "unused",
    },
  });
  const nurse = await prisma.user.create({
    data: {
      role: "NURSE",
      username: "qa_nurse",
      fullName: "پرستار آزمایشی",
      passwordHash: "unused",
    },
  });
  for (let i = 0; i < 4; i++) {
    const common = {
      nurseId: u.id,
      recordedAt: new Date(Date.now() - i * 60000),
    };
    await prisma.vitalLog.create({
      data: {
        ...common,
        type: "blood_sugar",
        valueNum: [0, 99, 120, 80][i],
        valueText: i === 0 ? "نمونه".repeat(65) : null,
      },
    });
    await prisma.vitalLog.create({
      data: {
        ...common,
        type: "blood_pressure",
        systolic: 122 - i,
        diastolic: i === 1 ? null : 80 + i,
      },
    });
  }
  for (const category of ["medical_care", "بهداشتی"]) {
    const a = await prisma.adhocSuggestion.create({
      data: { title: "ثبت دوم آزمایشی" + category, category },
    });
    await prisma.taskLog.create({
      data: { nurseId: u.id, templateId: a.id, taskTitle: a.title },
    });
  }
  const m = await prisma.medication.create({
    data: { boxNumber: "0", nameFa: "داروی آزمایشی", stockCount: 30 },
  });
  for (const notes of ["نسخه قدیمی آزمایشی", "نسخه تازه آزمایشی"]) {
    const rx = await prisma.prescription.create({
      data: { medicationId: m.id, isActive: false, notes },
    });
    await prisma.medication.update({
      where: { id: m.id },
      data: { currentPrescriptionId: rx.id },
    });
  }
  const b = await chromium.launch({
    args: ["--use-fake-device-for-media-stream"],
    executablePath: process.env.CHROMIUM_PATH,
  });
  const c = await b.newContext({ serviceWorkers: "allow" }),
    url = "http://127.0.0.1:3719";
  await c.addCookies([
    { name: "care_token", value: await signToken(u, u.updatedAt), url },
  ]);
  let errors = 0;
  const p = await c.newPage();
  p.setDefaultTimeout(15000);
  p.on("pageerror", (err) => {
    console.error("PAGEERROR:", err.message);
    errors++;
  });
  p.on("console", (msg) => {
    if (msg.type() === "error") {
      console.error("CONSOLE ERROR:", msg.text());
      errors++;
    }
  });
  p.on("dialog", (d) => d.accept());

  // =========================================================================
  // Real Interactive HR & Payroll Browser Workflow (v2.5.3 - v2.5.5)
  // =========================================================================
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.goto(url + "/hr");
  await p.getByText("افزودن پرسنل از کاربران مجاز سامانه").click();
  await p.locator("[name=userId]").selectOption(nurse.id);
  const adminPage = p;
  const submitHr = async (op, fields = {}, p = adminPage) => {
    console.log("HR", op);
    const form = p
      .locator('form:has(input[name=action][value="' + op + '"])')
      .first();
    for (const [key, value] of Object.entries(fields)) {
      const el = form.locator('[name="' + key + '"]');
      const tag = await el.evaluate((n) => n.tagName);
      if (tag === "SELECT") await el.selectOption(value);
      else await el.fill(value);
    }
    await Promise.all([
      p.waitForNavigation(),
      form.locator('button[type="submit"]').click(),
    ]);
    assert.match(p.url(), /hr\?id=/);
  };
  await submitHr("create", {
    firstName: "کاربر",
    lastName: "آزمایشی",
    birth: "1369/01/01",
    start: "1403/01/01",
  });
  const hrProfileUrl = p.url();

  // Register bank account, verify default masked display & audited reveal button
  await p.getByText("افزودن حساب بانکی جدید").click();
  await submitHr("bank", {
    bank: "ملت",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111-1111-1111-1111",
  });
  assert(await p.getByText("••••1111").first().isVisible());
  assert.equal(
    await p.getByText("4111111111111111").count(),
    0,
    "Plaintext card must NOT be in default HTML",
  );
  await p.getByText("نمایش اطلاعات کامل حساب").click();
  await p.getByText("4111111111111111").waitFor();

  await p.getByText("افزودن حساب بانکی جدید").click();
  await submitHr("bank", {
    bank: "دوم",
    number: "۱۲۳۴۵",
    iban: "IR820540102680020817909002",
    card: "4242424242424242",
  });
  await submitHr("default");
  const { recentJalaliMonths } = require("../src/lib/hrCalendar");
  const [current, next, prev] = recentJalaliMonths(3);
  const day = (m, d) =>
    m.key.replace("-", "/") + "/" + String(d).padStart(2, "0");
  const prevMonthOption = prev.key;
  await submitHr("dailyRate", {
    effective: day(prev, 1),
    dailyRate: "۲٬۰۰۰٬۰۰۰",
    explanation: "نرخ پایه",
  });
  await p.getByText(/نرخ حقوق روزانه .*مبتنی/).click();
  await submitHr("dailyRate", {
    effective: day(prev, 11),
    dailyRate: "3000000",
    explanation: "تغییر نرخ",
  });
  const nurseCtx = await b.newContext();
  await nurseCtx.addCookies([
    { name: "care_token", value: await signToken(nurse, nurse.updatedAt), url },
  ]);
  const np = await nurseCtx.newPage();
  np.on("pageerror", (err) => {
    console.error(err.message);
    errors++;
  });
  np.setDefaultTimeout(15000);
  const request = async (op, label, fields) => {
    await np.goto(url + "/hr");
    await np.getByText("ثبت درخواست " + label).click();
    await submitHr(op, { ...fields, explanation: "آزمایشی" }, np);
    await p.goto(hrProfileUrl);
    await submitHr("approve", { note: "تأیید" });
  };
  const profile = async () =>
    (await nurseCtx.request.get(url + "/api/hr")).json();
  const beforeLeave = await profile();
  assert.deepEqual(beforeLeave.accounts, []);
  assert(!JSON.stringify(beforeLeave).includes("4111111111111111"));
  await request("leave", "مرخصی", {
    start: day(current, 1),
    end: day(current, 1),
  });
  assert.equal(
    BigInt(beforeLeave.advanceAvailability.maxAvailableAdvanceRial) -
      BigInt((await profile()).advanceAvailability.maxAvailableAdvanceRial),
    30000000n,
  );
  const disburse = async (amount, reference) => {
    await p.getByText("ثبت پرداخت این درخواست").first().click();
    await submitHr("pay", {
      amount,
      reference,
      date: day(prev, 3),
      title: "پرداخت",
      location: "نقد",
    });
  };
  await request("advance", "مساعده", { amount: "50000000" });
  await disburse("50000000", "ADV");
  await request("loan", "وام", {
    amount: "10000000",
    installment: "3000000",
    repaymentStartMonth: prev.key,
  });
  await disburse("10000000", "LOAN");
  assert.equal((await profile()).loans[0].schedule.length, 4);
  await request("leave", "مرخصی", {
    start: day(prev, 21),
    end: day(prev, prev.daysInMonth),
  });
  await p.goto(hrProfileUrl + "&previewMonth=" + prev.key);
  await submitHr("draft", { month: prevMonthOption });
  await submitHr("review");
  await submitHr("finalize");

  const download = p.waitForEvent("download");
  await p.getByText("دریافت فیش PDF").first().click();
  assert.equal(
    (await download).suggestedFilename(),
    `payslip-${prevMonthOption}.pdf`,
  );

  await (await download).saveAs(process.env.QA_SHOTS + "/payslip.pdf");
  assert.equal((await profile()).payroll[0].carryForwardDebt, "30000000");
  await submitHr("settle", { paidDate: day(next, 1) });
  await submitHr("draft", { month: next.key });
  await submitHr("review");
  await submitHr("finalize");
  const later = (await profile()).payroll[0];
  assert.equal(later.advances, "30000000");
  assert.equal(later.carryForwardDebt, "0");
  await submitHr("settle", { paidDate: day(current, 1), location: "نقد" });
  // Capture key HR interactive workflow screenshots in light & dark mode across all 9 viewports
  const hrMainCount = await p.locator("main").count();
  assert.equal(hrMainCount, 1);

  for (const theme of ["light", "dark"]) {
    await p.evaluate((t) => localStorage.setItem("care_theme", t), theme);
    for (const w of [375, 390, 430, 768, 820, 1024, 1280, 1440, 1920]) {
      await p.setViewportSize({ width: w, height: 1000 });
      await p.goto(hrProfileUrl);
      await p.waitForTimeout(120);
      const layout = await p.evaluate(() => [
        document.documentElement.scrollWidth - innerWidth,
        document.documentElement.dir,
        document.documentElement.classList.contains("dark"),
      ]);
      assert.equal(
        layout[0],
        0,
        `HR horizontal overflow at ${w}-${theme}: ${layout[0]}`,
      );
      assert.equal(layout[1], "rtl", `HR dir mismatch at ${w}-${theme}`);
      assert.equal(
        layout[2],
        theme === "dark",
        `HR theme mismatch at ${w}-${theme}`,
      );
      {
        await p.screenshot({
          path: `${process.env.QA_SHOTS}/${w}-${theme}-hr.png`,
          fullPage: true,
          animations: "disabled",
        });
      }
    }
  }

  await p.getByText("ثبت پایان همکاری", { exact: true }).first().click();
  await submitHr("terminate", {
    effective: day(current, 1),
    explanation: "پایان",
  });
  await submitHr("draft", { month: current.key });
  await submitHr("review");
  await submitHr("finalize");
  await p.getByText(/ثبت سند تسویه نهایی .*غیرقابل/).click();
  await submitHr("recordSettlement", {
    settlementDate: day(current, 1),
    explanation: "سند آزمایشی",
  });
  assert.equal(await prisma.finalSettlement.count(), 1);
  await p.screenshot({
    path: process.env.QA_SHOTS + "/settlement.png",
    fullPage: true,
  });
  await np.goto(url + "/hr");
  assert.equal(await np.getByText("حساب‌های بانکی").count(), 0);
  await nurseCtx.close();

  console.log(
    "HR browser checks passed (9 viewports × light/dark + interactive flows)",
  );

  // =========================================================================
  // Existing Clinical Browser Regression Suite
  // =========================================================================
  const camera = async (setting) =>
    c.grantPermissions(setting === "granted" ? ["camera"] : [], {
      origin: url,
    });
  await camera("denied");
  let name = "";
  const shot = async (s) => {
    await p.waitForTimeout(150);
    const layout = await p.evaluate(() => [
      document.documentElement.scrollWidth - innerWidth,
      document.documentElement.dir,
      document.documentElement.classList.contains("dark"),
    ]);
    if (layout[0] || layout[1] !== "rtl" || layout[2] !== name.includes("dark"))
      throw Error("Layout " + s + name + layout);
    await p.screenshot({
      path: process.env.QA_SHOTS + "/" + name + "-" + s + ".png",
      animations: "disabled",
    });
  };
  const click = async (s) => p.getByText(s, { exact: true }).first().click();
  const start = async () => {
    await p.goto(url + "/dvt");
    await click("شروع تایمر DVT جدید");
  };
  for (const theme of ["light", "dark"]) {
    await p.evaluate((t) => localStorage.setItem("care_theme", t), theme);
    for (const w of [375, 390, 430, 768, 820, 1024, 1280, 1440, 1920]) {
      name = w + "-" + theme;
      await p.setViewportSize({ width: w, height: 1000 });
      await p.goto(url + "/performance");
      await p.locator("ol[aria-label] li").first().waitFor();
      const summary = p.locator("summary").last();
      await summary.click();
      for (const txt of ["قند خون", "فشار خون"])
        await p
          .locator("details button")
          .filter({ hasText: txt })
          .first()
          .click();
      await p.locator("figure").nth(1).waitFor();
      await summary.click();
      const rows = p.locator("ol[aria-label] li");
      assert.match(await rows.first().innerText(), /ثبت‌کننده.*نتیجه.*مقدار/s);
      assert.equal(await rows.locator("td,div").count(), 0);
      for (const figure of await p.locator("figure").all()) {
        const stamps = await figure
          .locator("time")
          .evaluateAll((nodes) => nodes.map((n) => n.dateTime));
        assert.deepEqual(stamps, [...stamps].sort());
        assert.equal(stamps.length, 4);
      }
      await shot("report");
      await summary.click();
      await p.getByRole("searchbox").fill("missingvoid42");
      await p.getByText(/برای این فیلترها/).waitFor();
      await shot("empty");
      await p.goto(url + "/medications");
      await p.getByText("نسخه غیرفعال", { exact: true }).first().waitFor();
      await shot("meds");
      await p.locator('button[title*="تاریخچه نسخه"]').first().click();
      await p
        .getByText(/تاریخچه نسخه‌های قبلی/)
        .first()
        .waitFor();
      await p
        .getByText("نسخه قدیمی آزمایشی", { exact: true })
        .first()
        .waitFor({ state: "attached" });
      await shot("history");
      await start();
      await p.getByText(/دوربین در دسترس نیست/).waitFor();
      await shot("denied");
      console.log("done", name);
    }
  }
  const file = await p.screenshot();
  await p
    .locator("input[type=file]")
    .last()
    .setInputFiles({ name: "test.png", mimeType: "image/png", buffer: file });
  await click("ثبت عکس و شروع تایمر DVT");
  await p
    .getByText("ثبت عکس و شروع تایمر DVT", { exact: true })
    .waitFor({ state: "hidden" });
  await shot("gallery-start");
  await p.getByText("پایان و ثبت فعالیت", { exact: true }).first().waitFor();
  await camera("granted");
  await click("شروع تایمر DVT جدید");
  await p.getByText("گرفتن عکس پای چپ", { exact: true }).waitFor();
  await shot("camera");
  await click("گرفتن عکس پای چپ");
  await click("ثبت عکس و شروع تایمر DVT");
  await p
    .getByText("ثبت عکس و شروع تایمر DVT", { exact: true })
    .waitFor({ state: "hidden" });
  await shot("both");
  assert.deepEqual(
    (await prisma.activeTimer.findMany()).map((t) => t.legSide).sort(),
    ["left", "right"],
  );
  assert.equal(errors, 0);
  await b.close();
}
run().catch((e) => {
  console.error(e.stack.slice(0, 1600));
  process.exit(1);
});
