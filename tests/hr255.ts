import { mkdirSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";
import {
  addJalaliMonths,
  jalaliMonthInfo,
  tehranTodayIso,
  tehranTodayJalaliMonth,
} from "../src/lib/hrFields";
import { renderReport } from "../src/lib/reportPdf";
import { GET as healthGet } from "../src/app/api/health/route";

async function test() {
  const { run, admin, emp, personId } = await fixture();

  // Register daily rate from 2 months ago
  const curMonth = tehranTodayJalaliMonth();
  const prevMonth = addJalaliMonths(curMonth, -1);
  const twoMonthsAgo = addJalaliMonths(curMonth, -2);
  const startOfTwoMonthsAgo = jalaliMonthInfo(twoMonthsAgo).startIso;

  await run("dailyRate", {
    effective: startOfTwoMonthsAgo,
    dailyRate: "2,000,000",
    explanation: "نرخ اولیه",
  });

  // 1. Live payroll preview distinguishes projection (current incomplete month) vs completed period
  const curInfo = jalaliMonthInfo(curMonth);
  const todayIso = tehranTodayIso();
  const adminCur = await profile(admin, personId, curMonth);
  assert(adminCur?.livePreview?.calculation);
  if (todayIso < curInfo.endIso) {
    assert.equal(adminCur.livePreview.isProjection, true);
    assert.equal(adminCur.livePreview.canFinalizeNow, false);

    // Guard against closing an incomplete payroll period accidentally!
    await run("draft", { month: curMonth });
    const curDraft = await db.payrollRecord.findFirstOrThrow({
      where: { personId, month: curMonth },
    });
    await run("review", { target: curDraft.id });
    await assert.rejects(
      run("finalize", { target: curDraft.id }),
      (err: unknown) =>
        (err as { code?: string })?.code === "INCOMPLETE_PAYROLL_PERIOD",
    );
    // Clean up current month draft before testing completed prevMonth
    await db.payrollRecord.update({
      where: { id: curDraft.id },
      data: { status: "DRAFT" },
    });
    await run("deleteDraft", { target: curDraft.id });
  }

  // Completed previous month IS previewable as actual and finalizable
  const adminPrev = await profile(admin, personId, prevMonth);
  assert(adminPrev?.livePreview?.calculation);
  assert.equal(adminPrev.livePreview.isProjection, false);
  assert.equal(adminPrev.livePreview.canFinalizeNow, true);

  // Add multiple simultaneous loans + standalone bonus to test multipage payslip snapshot & PDF
  for (let i = 1; i <= 2; i++) {
    await run(
      "loan",
      {
        amount: "15,000,000",
        installment: "3,000,000",
        repaymentStartMonth: prevMonth,
        explanation: `وام شماره ${i}`,
      },
      emp,
    );
    const lReq = await db.hrRequest.findFirstOrThrow({
      where: { personId, status: "PENDING", loan: { isNot: null } },
    });
    await run("approve", { target: lReq.id });
    await run("pay", {
      target: lReq.id,
      kind: "loan",
      amount: "15,000,000",
      date: jalaliMonthInfo(prevMonth).startIso,
      title: `پرداخت وام ${i}`,
      location: "بانک",
      reference: `V255-LOAN-${i}`,
    });
  }

  await run("pay", {
    kind: "bonus",
    amount: "1,500,000",
    date: jalaliMonthInfo(prevMonth).startIso,
    title: "پاداش مستقل ویژه",
    location: "بانک",
    reference: "V255-BON-1",
  });

  // 2. Concurrent payroll finalization & duplicate settlement safety
  await run("draft", { month: prevMonth });
  const prevRec = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: prevMonth },
  });
  await run("review", { target: prevRec.id });

  const finRace = await Promise.allSettled([
    run("finalize", { target: prevRec.id }),
    run("finalize", { target: prevRec.id }),
  ]);
  assert.equal(
    finRace.filter((x) => x.status === "fulfilled").length,
    1,
    "Concurrent finalizations without idempotency key must succeed exactly once",
  );

  const snap = await db.payslipSnapshot.findUniqueOrThrow({
    where: { id: prevRec.id },
  });
  const parsed = JSON.parse(snap.content);
  assert.equal(parsed.version, 2);
  assert.equal(parsed.currency, "TOMAN");
  assert(Array.isArray(parsed.lines) && parsed.lines.length >= 10);
  assert.equal(parsed.standalonePaidInPeriod.length, 1);

  // Edit employee's name AFTER finalization — historical payslip MUST remain completely immutable!
  await run("edit", {
    firstName: "محمدحسین‌عبدالرحمن‌طولانی",
    lastName: "شریعت‌پناهی‌اصفهانی",
    birth: "1990-01-01",
    start: "2020-01-01",
  });
  const snapAfterEdit = await db.payslipSnapshot.findUniqueOrThrow({
    where: { id: prevRec.id },
  });
  assert.equal(snapAfterEdit.content, snap.content);
  assert(snapAfterEdit.content.includes("نام تست"));
  assert(!snapAfterEdit.content.includes("محمدحسین"));

  // Multipage / long-content RTL PDF rendering test
  const extraLines = [
    ...parsed.lines,
    ...Array.from({ length: 40 }, (_, i) => `ردیف جزئیات اضافی شماره ${i + 1}: ۲٬۰۰۰٬۰۰۰ تومان`),
  ];
  const pdfBlob = await renderReport(
    "فیش حقوقی — محمدحسین‌عبدالرحمن‌طولانی شریعت‌پناهی‌اصفهانی",
    extraLines.map((text, idx) => ({ text, heading: idx === 0 })),
    createCanvas(1, 1) as unknown as HTMLCanvasElement,
  );
  const pdfText = await pdfBlob.text();
  assert(pdfText.startsWith("%PDF-1.4"));
  const pageCountMatch = pdfText.match(/\/Count (\d+)/);
  assert(
    pageCountMatch && Number(pageCountMatch[1]) >= 2,
    "Expected multipage PDF output",
  );

  // Duplicate settlement check (leave prevRec unpaid for now? No, test duplicate settle on twoMonthsAgo!)
  await run("draft", { month: twoMonthsAgo });
  const twoRec = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: twoMonthsAgo },
  });
  // Out-of-order finalization (earlier than finalized prevMonth) MUST be rejected!
  await run("review", { target: twoRec.id });
  await assert.rejects(
    run("finalize", { target: twoRec.id }),
    (err: unknown) =>
      (err as { code?: string })?.code === "OUT_OF_ORDER_FINALIZE",
  );

  // 3. Final Employment Settlement on Terminated + Disabled-Login Employee
  // Terminate employee today & disable login access!
  await run("terminate", {
    effective: todayIso,
    explanation: "پایان قرارداد",
  });
  await db.user.update({ where: { id: emp.id }, data: { isActive: false } });

  // After termination, even current incomplete month IS finalizable for explicit final settlement!
  await run("draft", { month: curMonth });
  const finalCur = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: curMonth },
  });
  await run("review", { target: finalCur.id });
  await run("finalize", { target: finalCur.id });

  // Duplicate salary settlement rejected
  const settleRace = await Promise.allSettled([
    run("settle", { target: prevRec.id, paidDate: todayIso, location: "انتقال بانکی" }),
    run("settle", { target: prevRec.id, paidDate: todayIso, location: "انتقال بانکی" }),
  ]);
  assert.equal(
    settleRace.filter((x) => x.status === "fulfilled").length,
    1,
    "Concurrent salary settlement must succeed at most once",
  );

  // Inspect Final Settlement Summary:
  // prevRec is PAID; finalCur is FINALIZED (unpaid); both loans have remaining principal!
  const settledProf = await profile(admin, personId);
  assert(settledProf?.settlement);
  assert.equal(settledProf.settlement.isTerminated, true);
  assert.equal(settledProf.settlement.lastWorkingDayIso, todayIso);
  assert.equal(settledProf.settlement.finalMonthFinalized, true);
  assert.equal(settledProf.settlement.unpaidSalariesRial, finalCur.net);
  assert(settledProf.settlement.outstandingLoansRial > 0n);

  // Record immutable FinalSettlement (idempotent!)
  const settlePayload = {
    settlementDate: todayIso,
    explanation: "صورتحساب تسویه نهایی پایان همکاری",
    idempotencyKey: "idem-final-settlement-1",
  };
  await run("recordSettlement", settlePayload);
  await run("recordSettlement", settlePayload); // idempotent retry!
  assert.equal(
    await db.finalSettlement.count({ where: { personId } }),
    1,
  );
  // Recording settlement MUST NOT forgive outstanding loan debt or erase history!
  const afterSettleProf = await profile(admin, personId);
  assert.equal(
    afterSettleProf?.settlement?.outstandingLoansRial,
    settledProf.settlement.outstandingLoansRial,
  );
  assert.equal(afterSettleProf?.settlement?.history.length, 1);
  assert((afterSettleProf?.events.length ?? 0) >= 3);

  // Verify FinalSettlement immutability triggers abort UPDATE & DELETE at DB level
  await assert.rejects(
    db.$executeRaw`UPDATE FinalSettlement SET remainingDebt = 0`,
  );
  await assert.rejects(db.$executeRaw`DELETE FROM FinalSettlement`);

  // 4. Non-sensitive HR readiness check on /api/health
  if (process.env.CARE_UPLOAD_DIR) {
    mkdirSync(process.env.CARE_UPLOAD_DIR, { recursive: true });
  }
  const healthRes = await healthGet();
  const healthJson = await healthRes.json();
  assert.equal(healthRes.status, 200);
  assert.equal(healthJson.hr.schemaReady, true);
  assert.equal(healthJson.hr.bankKeyConfigured, true);
  assert.equal(healthJson.hr.bankKeyDistinct, true);
  assert.equal(healthJson.hr.bankKeyVerified, true);
  assert.equal(healthJson.hr.ready, true);
  assert(!JSON.stringify(healthJson).includes(process.env.CARE_BANK_KEY || "X"));

  console.log("v2.5.5 preview, payslips, multipage PDF, settlement and readiness passed");
}
void test();
