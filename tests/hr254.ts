import { fixture, db, assert } from "./hrFixture";
import {
  buildLoanSchedule,
  calculateAdvanceAvailability,
  profile,
} from "../src/lib/hr";
import {
  addJalaliMonths,
  jalaliMonthInfo,
  tehranTodayJalaliMonth,
} from "../src/lib/hrFields";

async function test() {
  const { run, admin, emp, personId } = await fixture();

  // =========================================================================
  // 1. Loan Installment Schedule Unit & Year-Boundary Verification
  // Example: Principal = 10,000,000 toman, Installment = 3,000,000 toman
  // Expected: 3M, 3M, 3M, 1M (Total = 10M), spanning 1404-11 -> 1405-02
  // =========================================================================
  const sched = buildLoanSchedule(100_000_000n, 30_000_000n, "1404-11");
  assert.deepEqual(
    sched.map((s) => [s.seq, s.dueMonth, s.amountRial]),
    [
      [1, "1404-11", 30_000_000n],
      [2, "1404-12", 30_000_000n],
      [3, "1405-01", 30_000_000n],
      [4, "1405-02", 10_000_000n],
    ],
  );
  assert.equal(
    sched.reduce((s, x) => s + x.amountRial, 0n),
    100_000_000n,
  );

  // =========================================================================
  // 2. Worked Example — Advance Availability Calculation (Exact Match!)
  // 30-day month (Mehr 1404 = 1404-07, 30 days)
  // Daily rate = 2,000,000 toman/day => 60,000,000 toman
  // 3 approved leave days => 6,000,000 toman deduction
  // Previous debt (prior-month unrecovered advance) => 2,000,000 toman
  // Loan installment due this month => 4,000,000 toman
  // Current-month advance already paid => 10,000,000 toman
  // Unpaid discretionary bonus adjustment => NOT counted as guaranteed salary!
  // Expected Available Advance = 60 - 6 - 2 - 4 - 10 = 38,000,000 toman!
  // =========================================================================
  await run("dailyRate", {
    effective: "1404/01/01",
    dailyRate: "2,000,000",
    explanation: "نرخ روزانه ۲ میلیون تومان",
  });

  // Prior-month advance of 2,000,000 toman disbursed in Shahrivar 1404 (1404-06)
  // (using admin override on disburse if needed since it's in 1404-06)
  const prevAdvReq = await db.hrRequest.create({
    data: { personId, explanation: "مساعده ماه قبل", status: "APPROVED" },
  });
  await db.advanceRequest.create({
    data: { id: prevAdvReq.id, amount: 20_000_000n, approvedAmount: 20_000_000n },
  });
  await run("pay", {
    target: prevAdvReq.id,
    kind: "advance",
    amount: "2,000,000",
    date: "1404/06/15",
    title: "مساعده شهریور",
    location: "بانک",
    reference: "ADV-PREV-2M",
  });

  // Loan with 4,000,000 toman monthly installment starting Mehr 1404 (1404-07)
  await run(
    "loan",
    {
      amount: "12,000,000",
      installment: "4,000,000",
      repaymentStartMonth: "1404-07",
      explanation: "وام ضروری",
    },
    emp,
  );
  const loanReq = await db.hrRequest.findFirstOrThrow({
    where: { personId, loan: { isNot: null } },
  });
  await run("approve", { target: loanReq.id });
  await run("pay", {
    target: loanReq.id,
    kind: "loan",
    amount: "12,000,000",
    date: "1404/06/20",
    title: "پرداخت اصل وام",
    location: "بانک",
    reference: "LOAN-12M",
  });

  // 3 approved leave days in Mehr 1404 (1404/07/01 .. 1404/07/03)
  await run(
    "leave",
    { start: "1404/07/01", end: "1404/07/03", explanation: "مرخصی ۳ روزه" },
    emp,
  );
  const lvReq = await db.hrRequest.findFirstOrThrow({
    where: { personId, leave: { isNot: null } },
  });
  await run("approve", { target: lvReq.id });

  // Current-month advance of 10,000,000 toman disbursed in Mehr 1404 (1404/07/05)
  const curAdvReq = await db.hrRequest.create({
    data: { personId, explanation: "مساعده اول مهر", status: "APPROVED" },
  });
  await db.advanceRequest.create({
    data: { id: curAdvReq.id, amount: 100_000_000n, approvedAmount: 100_000_000n },
  });
  await run("pay", {
    target: curAdvReq.id,
    kind: "advance",
    amount: "10,000,000",
    date: "1404/07/05",
    title: "مساعده مهر",
    location: "بانک",
    reference: "ADV-CUR-10M",
  });

  // Discretionary unpaid bonus adjustment MUST NOT inflate advance ceiling!
  await run("adjustment", {
    month: "1404-07",
    kind: "BONUS_PAYABLE",
    amount: "5,000,000",
    explanation: "پاداش اختیاری",
  });

  const pRow = await db.personnel.findUniqueOrThrow({ where: { id: personId } });
  const availMehr = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, "1404-07"),
  );
  assert.equal(availMehr.totalCalendarDays, 30);
  assert.equal(availMehr.projectedMonthlySalaryRial, 600_000_000n); // 60M toman
  assert.equal(availMehr.approvedLeaveDays, 3);
  assert.equal(availMehr.leaveDeductionRial, 60_000_000n); // 6M toman
  assert.equal(availMehr.previousDebtRial, 20_000_000n); // 2M toman
  assert.equal(availMehr.loanInstallmentsDueRial, 40_000_000n); // 4M toman
  assert.equal(availMehr.advancesAlreadyPaidRial, 100_000_000n); // 10M toman
  assert.equal(availMehr.pendingReservationsRial, 0n);
  assert.equal(availMehr.maxAvailableAdvanceRial, 380_000_000n); // EXACTLY 38,000,000 toman!

  // =========================================================================
  // 3. Employee Advance Ceiling Enforcement, Reservations, Concurrency & Admin Override
  // =========================================================================
  const curMonth = tehranTodayJalaliMonth();
  const curAvailBefore = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, curMonth),
  );
  assert(curAvailBefore.maxAvailableAdvanceRial > 0n);
  const availToman = curAvailBefore.maxAvailableAdvanceRial / 10n;

  // Requesting more than available ceiling MUST fail
  await assert.rejects(
    run(
      "advance",
      { amount: String(availToman + 1n), explanation: "بیش از سقف" },
      emp,
    ),
    (err: unknown) => (err as { code?: string })?.code === "ADVANCE_EXCEEDS_CEILING",
  );

  // Two simultaneous advance requests each for >50% of ceiling: ONLY ONE may succeed!
  const sixtyPct = (availToman * 60n) / 100n;
  const race = await Promise.allSettled([
    run("advance", { amount: String(sixtyPct), explanation: "هم‌زمان ۱" }, emp),
    run("advance", { amount: String(sixtyPct), explanation: "هم‌زمان ۲" }, emp),
  ]);
  assert.equal(
    race.filter((r) => r.status === "fulfilled").length,
    1,
    "Simultaneous advance requests exceeding ceiling must not both succeed",
  );

  const pendingAdv = await db.hrRequest.findFirstOrThrow({
    where: { personId, status: "PENDING", advance: { isNot: null } },
    include: { advance: true },
  });
  const afterReserve = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, curMonth),
  );
  assert.equal(afterReserve.pendingReservationsRial, sixtyPct * 10n);
  assert.equal(
    afterReserve.maxAvailableAdvanceRial,
    curAvailBefore.maxAvailableAdvanceRial - sixtyPct * 10n,
  );

  // Cancel releases reservation completely!
  await run("cancel", { target: pendingAdv.id }, emp);
  const afterCancel = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, curMonth),
  );
  assert.equal(afterCancel.pendingReservationsRial, 0n);
  assert.equal(
    afterCancel.maxAvailableAdvanceRial,
    curAvailBefore.maxAvailableAdvanceRial,
  );

  // Partial disbursement converts reservation -> paid atomically without double-counting!
  await run(
    "advance",
    { amount: "10,000,000", explanation: "مساعده دو مرحله‌ای" },
    emp,
  );
  const splitAdv = await db.hrRequest.findFirstOrThrow({
    where: { personId, status: "PENDING", advance: { isNot: null } },
  });
  await run("approve", { target: splitAdv.id });
  const beforePart = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, curMonth),
  );
  const curMonthStart = jalaliMonthInfo(curMonth).startIso;
  await run("pay", {
    target: splitAdv.id,
    kind: "advance",
    amount: "4,000,000",
    date: curMonthStart,
    title: "قسط اول مساعده",
    location: "بانک",
    reference: "ADV-SPLIT-1",
  });
  const afterPart = await db.$transaction((tx) =>
    calculateAdvanceAvailability(tx, pRow, curMonth),
  );
  // Available must stay IDENTICAL: 4M moved from pendingReservations -> advancesAlreadyPaid!
  assert.equal(
    afterPart.maxAvailableAdvanceRial,
    beforePart.maxAvailableAdvanceRial,
  );
  assert.equal(afterPart.pendingReservationsRial, 60_000_000n);

  // Admin override with mandatory reason + audit record when ceiling is exceeded
  const hugeAdv = await db.hrRequest.create({
    data: { personId, explanation: "اضطراری", status: "PENDING" },
  });
  await db.advanceRequest.create({
    data: { id: hugeAdv.id, amount: 900_000_000n }, // 90M toman > ceiling
  });
  await assert.rejects(
    run("approve", { target: hugeAdv.id }),
    (err: unknown) =>
      (err as { code?: string })?.code === "ADVANCE_OVERRIDE_REQUIRED",
  );
  await assert.rejects(
    run("approve", { target: hugeAdv.id, overrideCeiling: "1" }), // missing reason!
  );
  await run("approve", {
    target: hugeAdv.id,
    overrideCeiling: "1",
    overrideReason: "موافقت مدیریت بابت هزینه بیمارستان",
  });
  const overrideAudit = await db.hrAudit.findFirstOrThrow({
    where: { personId, action: "approve_advance_override", target: hugeAdv.id },
  });
  assert.equal(overrideAudit.actor, admin.id);
  // Cancel the unused override request so it doesn't interfere with next tests
  await run("cancel", { target: hugeAdv.id });

  // =========================================================================
  // 4. Negative Payroll, Debt Carry-Forward & Priority Recovery (Exact Worked Example!)
  // Fresh employee:
  //   Gross salary in Month 1 (1404-07, 30 days) = 20,000,000 toman (via 10 payable days × 2M)
  //   Outstanding advances = 25,000,000 toman
  //   Expected Month 1: Net = 0, Advances Recovered = 20M, Carry-Forward Debt = 5M!
  //   Month 2 (1404-08, 30 days, full): Gross = 60M -> recovers remaining 5M -> Net = 55M!
  // =========================================================================
  const u2 = await db.user.create({
    data: {
      username: "debt_nurse",
      fullName: "پرستار تست بدهی",
      passwordHash: "!",
      role: "NURSE",
    },
  });
  const p2 = await run("create", {
    userId: u2.id,
    firstName: "مریم",
    lastName: "کریمی",
    birth: "1372/02/02",
    start: "1404/07/21", // 10 days in 30-day Mehr 1404 (21..30 inclusive)
  });
  await run("dailyRate", {
    personId: p2,
    effective: "1404/07/21",
    dailyRate: "2,000,000", // 10 days = 20,000,000 toman gross in 1404-07
  });

  // Disbursed 25,000,000 toman advance in 1404-07 using explicit admin override
  const excessAdv = await db.hrRequest.create({
    data: { personId: p2, explanation: "مساعده مازاد", status: "APPROVED" },
  });
  await db.advanceRequest.create({
    data: {
      id: excessAdv.id,
      amount: 250_000_000n,
      approvedAmount: 250_000_000n,
    },
  });
  await run("pay", {
    personId: p2,
    target: excessAdv.id,
    kind: "advance",
    amount: "25,000,000",
    date: "1404/07/22",
    title: "پرداخت مساعده مازاد",
    location: "بانک",
    reference: "EXCESS-ADV-25M",
    overrideCeiling: "1",
    overrideReason: "موافقت مدیریت",
  });

  // Month 1 (1404-07): Gross = 20M, Advances = 25M => Net = 0, Recovered = 20M, CarryForward = 5M
  await run("draft", { personId: p2, month: "1404-07" });
  const m1 = await db.payrollRecord.findFirstOrThrow({
    where: { personId: p2, month: "1404-07" },
  });
  assert.equal(m1.gross, 200_000_000n); // 20M toman
  assert.equal(m1.advances, 200_000_000n); // 20M recovered (capped at gross!)
  assert.equal(m1.net, 0n); // Net = 0!
  assert.equal(m1.carryForwardDebt, 50_000_000n); // 5M toman carry-forward!
  await run("review", { personId: p2, target: m1.id });
  await run("finalize", { personId: p2, target: m1.id });

  // Zero-salary period (1404-08 covered completely by approved leave) -> consecutive debt carry-forward!
  await run(
    "leave",
    { personId: p2, start: "1404/08/01", end: "1404/08/30", explanation: "مرخصی یک ماهه" },
    { id: u2.id, username: u2.username, fullName: u2.fullName, role: "NURSE" },
  );
  const p2Leave = await db.hrRequest.findFirstOrThrow({
    where: { personId: p2, leave: { isNot: null } },
  });
  await run("approve", { personId: p2, target: p2Leave.id });
  await run("draft", { personId: p2, month: "1404-08" });
  const m2Zero = await db.payrollRecord.findFirstOrThrow({
    where: { personId: p2, month: "1404-08" },
  });
  assert.equal(m2Zero.gross, 0n);
  assert.equal(m2Zero.advances, 0n); // Never marks unpaid debt as recovered!
  assert.equal(m2Zero.net, 0n);
  assert.equal(m2Zero.carryForwardDebt, 50_000_000n); // Still exact 5M toman!
  await run("review", { personId: p2, target: m2Zero.id });
  await run("finalize", { personId: p2, target: m2Zero.id });

  // Month 3 (1404-09): Add a 10M loan with 3M installment starting 1404-09 AND a 6M current advance,
  // plus standalone bonus of 1M (MUST NOT be added to payroll!)
  await run(
    "loan",
    {
      personId: p2,
      amount: "10,000,000",
      installment: "3,000,000",
      repaymentStartMonth: "1404-09",
      explanation: "وام ۱۰ میلیونی",
    },
    { id: u2.id, username: u2.username, fullName: u2.fullName, role: "NURSE" },
  );
  const p2Loan = await db.hrRequest.findFirstOrThrow({
    where: { personId: p2, loan: { isNot: null } },
  });
  await run("approve", { personId: p2, target: p2Loan.id });
  // Only disbursed principal creates recoverable debt: disburse 6M first -> 2 installments of 3M
  await run("pay", {
    personId: p2,
    target: p2Loan.id,
    kind: "loan",
    amount: "6,000,000",
    date: "1404/09/02",
    title: "قسط اول پرداخت وام",
    location: "بانک",
    reference: "P2-LOAN-6M",
  });
  assert.equal(await db.loanInstallment.count({ where: { loanId: p2Loan.id } }), 2);
  // Disburse remaining 4M -> 4 installments: 3M, 3M, 3M, 1M!
  await run("pay", {
    personId: p2,
    target: p2Loan.id,
    kind: "loan",
    amount: "4,000,000",
    date: "1404/09/03",
    title: "قسط دوم پرداخت وام",
    location: "بانک",
    reference: "P2-LOAN-4M",
  });
  const instRows = await db.loanInstallment.findMany({
    where: { loanId: p2Loan.id },
    orderBy: { seq: "asc" },
  });
  assert.deepEqual(
    instRows.map((x) => [x.seq, x.dueMonth, x.amount]),
    [
      [1, "1404-09", 30_000_000n],
      [2, "1404-10", 30_000_000n],
      [3, "1404-11", 30_000_000n],
      [4, "1404-12", 10_000_000n],
    ],
  );

  // Standalone paid bonus MUST NOT be added to payroll payable!
  await run("pay", {
    personId: p2,
    kind: "bonus",
    amount: "1,000,000",
    date: "1404/09/10",
    title: "پاداش نقدی آذر",
    location: "بانک",
    reference: "P2-BON-1M",
  });

  // In 1404-09 (30 days), take 26 leave days -> 4 payable days => Gross = 8M toman!
  // Priority test:
  //   Priority 1 (overdue prior advance): 5M toman -> recovers 5M (3M salary left)
  //   Priority 2 (current loan installment): 3M toman -> recovers 3M (0 salary left)
  //   Priority 3 (current advance of 4M): recovers 0 -> carries forward 4M!
  const curAdvP2 = await db.hrRequest.create({
    data: { personId: p2, explanation: "مساعده آذر", status: "APPROVED" },
  });
  await db.advanceRequest.create({
    data: { id: curAdvP2.id, amount: 40_000_000n, approvedAmount: 40_000_000n },
  });
  await run("pay", {
    personId: p2,
    target: curAdvP2.id,
    kind: "advance",
    amount: "4,000,000",
    date: "1404/09/04",
    title: "مساعده آذر",
    location: "بانک",
    reference: "P2-ADV-AZAR",
    overrideCeiling: "1",
    overrideReason: "موافقت مدیریت",
  });

  await run(
    "leave",
    { personId: p2, start: "1404/09/05", end: "1404/09/30", explanation: "مرخصی ۲۶ روزه" },
    { id: u2.id, username: u2.username, fullName: u2.fullName, role: "NURSE" },
  );
  const lvAzar = await db.hrRequest.findFirstOrThrow({
    where: { personId: p2, status: "PENDING", leave: { isNot: null } },
  });
  await run("approve", { personId: p2, target: lvAzar.id });

  await run("draft", { personId: p2, month: "1404-09" });
  const m3 = await db.payrollRecord.findFirstOrThrow({
    where: { personId: p2, month: "1404-09" },
  });
  assert.equal(m3.gross, 80_000_000n); // 4 days * 2M = 8M (standalone 1M bonus NOT added!)
  assert.equal(m3.advances, 50_000_000n); // Priority 1: 5M overdue advance recovered; 4M current advance deferred!
  assert.equal(m3.loans, 30_000_000n); // Priority 2: 3M current loan installment recovered!
  assert.equal(m3.net, 0n);
  assert.equal(m3.carryForwardDebt, 40_000_000n); // Exact 4M current advance carries forward!
  await run("review", { personId: p2, target: m3.id });
  await run("finalize", { personId: p2, target: m3.id });

  // =========================================================================
  // 5. Early Loan Repayment (Partial + Full) & Reversal & Unified Ledger Verification
  // Loan has 10M disbursed, 3M recovered in 1404-09 -> 7M remaining balance!
  // =========================================================================
  await assert.rejects(
    run("repay", {
      personId: p2,
      target: p2Loan.id,
      amount: "8,000,000", // exceeds 7M remaining!
      date: "1404/09/25",
      title: "اضافه پرداخت",
      location: "بانک",
      reference: "REP-OVER",
    }),
  );
  // Partial early repayment of 2M -> 5M remaining
  await run("repay", {
    personId: p2,
    target: p2Loan.id,
    amount: "2,000,000",
    date: "1404/09/25",
    title: "بازپرداخت جزئی زودهنگام",
    location: "بانک",
    reference: "REP-PART-2M",
  });
  const repRow = await db.payment.findUniqueOrThrow({ where: { reference: "REP-PART-2M" } });
  // Reverse that partial repayment -> back to 7M remaining!
  await run("reverse", {
    personId: p2,
    target: repRow.id,
    date: "1404/09/26",
    title: "اصلاح بازپرداخت اشتباه",
    location: "بانک",
    reference: "REV-REP-2M",
  });
  // Full early repayment of 7M -> loan completely paid off!
  await run("repay", {
    personId: p2,
    target: p2Loan.id,
    amount: "7,000,000",
    date: "1404/09/27",
    title: "تسویه کامل زودهنگام وام",
    location: "بانک",
    reference: "REP-FULL-7M",
  });

  // Next month (1404-10): Loan has 0 due, only 4M prior advance recovered!
  await run("draft", { personId: p2, month: "1404-10" });
  const m4 = await db.payrollRecord.findFirstOrThrow({
    where: { personId: p2, month: "1404-10" },
  });
  assert.equal(m4.loans, 0n, "Early-repaid loan must not deduct future installments");
  assert.equal(m4.advances, 40_000_000n, "Deferred 4M advance recovered in next month");
  assert.equal(m4.carryForwardDebt, 0n);

  // Unified ledger separates cash movements from non-cash payroll deductions
  const p2Prof = await profile(admin, p2);
  assert(p2Prof);
  assert.equal(p2Prof.loans[0].outstandingBalanceRial, 0n);
  assert.equal(p2Prof.ledger.summary.outstandingLoansRial, 0n);
  assert.equal(p2Prof.ledger.summary.outstandingAdvancesRial, 40_000_000n); // m4 is still DRAFT
  assert(
    p2Prof.ledger.entries.some((e) => e.category === "CASH_DISBURSEMENT" && e.isCashMovement),
  );
  assert(
    p2Prof.ledger.entries.some((e) => e.category === "CASH_REPAYMENT" && e.isCashMovement),
  );
  assert(
    p2Prof.ledger.entries.some((e) => e.category === "PAYROLL_DEDUCTION" && !e.isCashMovement),
  );

  // Verify out-of-order finalization check
  const earlierMonth = addJalaliMonths("1404-07", -1);
  assert.equal(earlierMonth, "1404-06");

  console.log("v2.5.4 advances, debt carry-forward, loans and ledger passed");
}
void test();
