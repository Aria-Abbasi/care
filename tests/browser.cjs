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
  p.setDefaultTimeout(5500);
  p.on("pageerror", () => errors++);
  p.on("console", (m) => {
    if (m.type() === "error") errors++;
  });

  await p.goto(url + "/hr");
  await p.getByText("افزودن از کاربران سامانه").click();
  await p.locator("[name=userId]").selectOption(u.id);
  const submitHr = async (op, fields = {}) => {
    const form = p.locator('form:has(input[name=action][value="' + op + '"])');
    for (const [key, value] of Object.entries(fields))
      await form.locator('[name="' + key + '"]').fill(value);
    await Promise.all([p.waitForNavigation(), form.locator("button").click()]);
    assert.match(p.url(), /hr\?id=/);
  };
  await submitHr("create", {
    firstName: "کاربر",
    lastName: "آزمایشی",
    birth: "1990-01-01",
    start: "2020-01-01",
  });
  await p.getByText("تنظیم حقوق", { exact: true }).click();
  await submitHr("salary", { effective: "2024-01-01", base: "10000" });
  await submitHr("draft", { month: "2024-01" });
  await submitHr("review");
  await submitHr("finalize");
  const download = p.waitForEvent("download");
  await p.getByText("دریافت فیش PDF").click();
  assert.equal((await download).suggestedFilename(), "payslip-2024-01.pdf");
  console.log("HR browser checks passed");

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
    await p.addInitScript((t) => localStorage.setItem("care_theme", t), theme);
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
  assert.equal(await prisma.activeTimer.count(), 2);
  assert.equal(errors, 0);
  await b.close();
}
run().catch((e) => {
  console.error(e.message.slice(0, 550));
  process.exit(1);
});
