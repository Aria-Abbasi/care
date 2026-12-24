import type {
  AdvanceRequest,
  DailySalaryRate,
  HrAdjustment,
  HrRequest,
  LoanInstallment,
  LoanRequest,
  Payment,
  PayrollRecord,
  Personnel,
  Prisma,
  Recovery,
} from "@prisma/client";
import {
  addJalaliMonths,
  periodBounds,
  check,
  enumerateIsoDays,
  formatPeriodLabel,
  isoToJalaliDisplay,
  isoToJalaliMonthKey,
  jalaliMonthInfo,
  parseJalaliMonth,
  tehranTodayJalaliMonth,
} from "./hrFields";

export type HrDbClient = Prisma.TransactionClient | Prisma.DefaultPrismaClient;

export interface ScheduleItem {
  seq: number;
  dueMonth: string;
  dueMonthLabelFa: string;
  scheduledRial: bigint;
  paidRial: bigint;
  remainingRial: bigint;
  status: "PAID" | "PARTIAL" | "OVERDUE" | "DUE" | "UPCOMING";
}

export interface LoanStatusView {
  requestId: string;
  status: string;
  requestedPrincipalRial: bigint;
  approvedPrincipalRial: bigint;
  disbursedPrincipalRial: bigint;
  installmentRial: bigint;
  repaymentStartMonth: string | null;
  payrollRecoveredRial: bigint;
  manualRepaidRial: bigint;
  totalRecoveredRial: bigint;
  outstandingBalanceRial: bigint;
  overdueDueRial: bigint;
  currentDueRial: bigint;
  overdueInstallmentsCount: number;
  remainingInstallmentsCount: number;
  totalInstallmentsCount: number;
  schedule: ScheduleItem[];
}

export interface AdvanceStatusView {
  requestId: string;
  status: string;
  requestedAmountRial: bigint;
  approvedAmountRial: bigint;
  disbursedRial: bigint;
  payrollRecoveredRial: bigint;
  manualRepaidRial: bigint;
  totalRecoveredRial: bigint;
  outstandingBalanceRial: bigint;
  pendingReservationRial: bigint;
  firstDisbursedDate: string | null;
  isPriorMonthDebt: boolean;
}

export interface AdvanceAvailabilityView {
  month: string;
  monthLabelFa: string;
  totalCalendarDays: number;
  eligibleDays: number;
  approvedLeaveDays: number;
  payableDays: number;
  projectedMonthlySalaryRial: bigint;
  leaveDeductionRial: bigint;
  projectedEarnedSalaryRial: bigint;
  guaranteedEarningsRial: bigint;
  configuredDeductionsRial: bigint;
  previousDebtRial: bigint;
  loanInstallmentsDueRial: bigint;
  advancesAlreadyPaidRial: bigint;
  pendingReservationsRial: bigint;
  maxAvailableAdvanceRial: bigint;
  blockedReason: string | null;
}

export interface UnifiedLedgerEntry {
  id: string;
  dateIso: string;
  dateJalali: string;
  category:
    | "CASH_DISBURSEMENT"
    | "CASH_REPAYMENT"
    | "CASH_STANDALONE"
    | "CASH_SALARY"
    | "REVERSAL"
    | "PAYROLL_DEDUCTION"
    | "ADJUSTMENT";
  isCashMovement: boolean;
  kindLabelFa: string;
  title: string;
  amountRial: bigint;
  reference: string;
  location: string;
  reversed: boolean;
}

export interface FinancialSummaryView {
  outstandingAdvancesRial: bigint;
  outstandingLoansRial: bigint;
  outstandingDeductionsRial: bigint;
  totalOutstandingDebtRial: bigint;
  totalCashDisbursedRial: bigint;
  totalManualRepaidRial: bigint;
  totalPayrollRecoveredRial: bigint;
  totalStandalonePaidRial: bigint;
}

export function resolveRateForDay(
  ratesAsc: DailySalaryRate[],
  dayIso: string,
): DailySalaryRate | null {
  let chosen: DailySalaryRate | null = null;
  for (const r of ratesAsc) {
    if (r.effective <= dayIso) chosen = r;
    else break;
  }
  return chosen;
}

/**
 * Pure integer BigInt loan schedule generator.
 * Adjusts the final installment to the exact remaining principal.
 */
export function buildLoanSchedule(
  principalRial: bigint,
  installmentRial: bigint,
  startJalaliMonth: string,
): Array<{ seq: number; dueMonth: string; amountRial: bigint }> {
  if (principalRial <= 0n || installmentRial <= 0n) return [];
  const startKey = parseJalaliMonth(startJalaliMonth);
  const [year, month] = startKey.split("-").map(Number);
  const months = BigInt((1600 - year) * 12 - month + 1);
  check(principalRial <= months * installmentRial, 400,
    "پایان بازپرداخت خارج از محدوده تقویم سامانه است", "INVALID_LOAN_TERM");
  const rows: Array<{ seq: number; dueMonth: string; amountRial: bigint }> = [];
  let remaining = principalRial;
  let seq = 1;
  while (remaining > 0n) {
    const amountRial = remaining < installmentRial ? remaining : installmentRial;
    rows.push({
      seq,
      dueMonth: addJalaliMonths(startKey, seq - 1),
      amountRial,
    });
    remaining -= amountRial;
    seq += 1;
  }
  return rows;
}

/**
 * Synchronize persisted LoanInstallment rows with actual disbursed principal.
 * Only disbursed principal creates recoverable debt.
 */
export async function syncLoanInstallments(
  db: Prisma.TransactionClient,
  loanId: string,
  disbursedPrincipalRial: bigint,
  installmentRial: bigint,
  repaymentStartMonth: string | null,
): Promise<void> {
  await db.loanInstallment.deleteMany({ where: { loanId } });
  if (disbursedPrincipalRial <= 0n || !repaymentStartMonth) return;
  const rows = buildLoanSchedule(
    disbursedPrincipalRial,
    installmentRial,
    repaymentStartMonth,
  );
  await db.loanInstallment.createMany({
    data: rows.map((row) => ({
        loanId,
        seq: row.seq,
        dueMonth: row.dueMonth,
        amount: row.amountRial,
    })),
  });
}

type FullRequestForFinance = HrRequest & {
  advance: AdvanceRequest | null;
  loan: (LoanRequest & { installments?: LoanInstallment[] }) | null;
  payments: Payment[];
  recoveries: Recovery[];
};

export function computeLoanStatus(
  req: FullRequestForFinance,
  asOfJalaliMonth: string,
  asOfEndIso?: string,
): LoanStatusView {
  const loan = req.loan!;
  const relevantPayments = asOfEndIso
    ? req.payments.filter((x) => x.date <= asOfEndIso)
    : req.payments;

  let disbursedPrincipalRial = 0n;
  let manualRepaidRial = 0n;
  let firstDisburseDate: string | null = null;

  for (const pay of relevantPayments) {
    if (pay.kind === "loan") {
      disbursedPrincipalRial += pay.amount;
      if (pay.amount > 0n && (!firstDisburseDate || pay.date < firstDisburseDate)) {
        firstDisburseDate = pay.date;
      }
    } else if (pay.kind === "repayment") {
      manualRepaidRial += pay.amount;
    }
  }
  if (disbursedPrincipalRial < 0n) disbursedPrincipalRial = 0n;
  if (manualRepaidRial < 0n) manualRepaidRial = 0n;

  const payrollRecoveredRial = req.recoveries.reduce((s, r) => s + r.amount, 0n);
  const totalRecoveredRial = payrollRecoveredRial + manualRepaidRial;
  const outstandingBalanceRial =
    disbursedPrincipalRial > totalRecoveredRial
      ? disbursedPrincipalRial - totalRecoveredRial
      : 0n;

  const effectiveStartMonth =
    loan.repaymentStartMonth ||
    (firstDisburseDate ? isoToJalaliMonthKey(firstDisburseDate) : null);

  const rawSchedule =
    disbursedPrincipalRial > 0n && effectiveStartMonth
      ? buildLoanSchedule(
          disbursedPrincipalRial,
          loan.installment,
          effectiveStartMonth,
        )
      : [];

  let creditRemaining = totalRecoveredRial;
  let overdueDueRial = 0n;
  let currentDueRial = 0n;
  let overdueInstallmentsCount = 0;
  let remainingInstallmentsCount = 0;

  const schedule: ScheduleItem[] = rawSchedule.map((row) => {
    const paidRial =
      creditRemaining >= row.amountRial ? row.amountRial : creditRemaining;
    creditRemaining -= paidRial;
    const remainingRial = row.amountRial - paidRial;

    let status: ScheduleItem["status"];
    if (remainingRial === 0n) {
      status = "PAID";
    } else if (row.dueMonth < asOfJalaliMonth) {
      status = "OVERDUE";
      overdueDueRial += remainingRial;
      overdueInstallmentsCount += 1;
      remainingInstallmentsCount += 1;
    } else if (row.dueMonth === asOfJalaliMonth) {
      status = paidRial > 0n ? "PARTIAL" : "DUE";
      currentDueRial += remainingRial;
      remainingInstallmentsCount += 1;
    } else {
      status = paidRial > 0n ? "PARTIAL" : "UPCOMING";
      remainingInstallmentsCount += 1;
    }

    return {
      seq: row.seq,
      dueMonth: row.dueMonth,
      dueMonthLabelFa: formatPeriodLabel(row.dueMonth),
      scheduledRial: row.amountRial,
      paidRial,
      remainingRial,
      status,
    };
  });

  return {
    requestId: req.id,
    status: req.status,
    requestedPrincipalRial: loan.amount,
    approvedPrincipalRial: loan.approvedAmount ?? loan.amount,
    disbursedPrincipalRial,
    installmentRial: loan.installment,
    repaymentStartMonth: effectiveStartMonth,
    payrollRecoveredRial,
    manualRepaidRial,
    totalRecoveredRial,
    outstandingBalanceRial,
    overdueDueRial,
    currentDueRial,
    overdueInstallmentsCount,
    remainingInstallmentsCount,
    totalInstallmentsCount: schedule.length,
    schedule,
  };
}

export function computeAdvanceStatus(
  req: FullRequestForFinance,
  currentPeriodStartIso: string,
  asOfEndIso?: string,
): AdvanceStatusView {
  const adv = req.advance!;
  const relevantPayments = asOfEndIso
    ? req.payments.filter((x) => x.date <= asOfEndIso)
    : req.payments;

  let disbursedRial = 0n;
  let manualRepaidRial = 0n;
  let firstDisbursedDate: string | null = null;

  for (const pay of relevantPayments) {
    if (pay.kind === "advance") {
      disbursedRial += pay.amount;
      if (pay.amount > 0n && (!firstDisbursedDate || pay.date < firstDisbursedDate)) {
        firstDisbursedDate = pay.date;
      }
    } else if (pay.kind === "repayment") {
      manualRepaidRial += pay.amount;
    }
  }
  if (disbursedRial < 0n) disbursedRial = 0n;
  if (manualRepaidRial < 0n) manualRepaidRial = 0n;

  const payrollRecoveredRial = req.recoveries.reduce((s, r) => s + r.amount, 0n);
  const totalRecoveredRial = payrollRecoveredRial + manualRepaidRial;
  const outstandingBalanceRial =
    disbursedRial > totalRecoveredRial ? disbursedRial - totalRecoveredRial : 0n;

  const approvedAmountRial = adv.approvedAmount ?? adv.amount;
  const pendingReservationRial =
    (req.status === "PENDING" || req.status === "APPROVED") &&
    approvedAmountRial > disbursedRial
      ? approvedAmountRial - disbursedRial
      : 0n;

  const isPriorMonthDebt = Boolean(
    firstDisbursedDate && firstDisbursedDate < currentPeriodStartIso,
  );

  return {
    requestId: req.id,
    status: req.status,
    requestedAmountRial: adv.amount,
    approvedAmountRial,
    disbursedRial,
    payrollRecoveredRial,
    manualRepaidRial,
    totalRecoveredRial,
    outstandingBalanceRial,
    pendingReservationRial,
    firstDisbursedDate,
    isPriorMonthDebt,
  };
}

// Reconcile only non-principal deductions. Advance and loan debt stays
// on the original request. This also handles pre-upgrade daily payslips.
export async function outstandingDeductions(db: HrDbClient, personId: string, before?: string) {
  const closed = await db.payrollRecord.findMany({
    where: { personId, calculationMode: "DAILY_JALALI",
      status: { in: ["FINALIZED", "PAID"] }, ...(before ? {month: {lt: before}} : {}) },
    select: { month: true, payableDays: true, deductions: true },
  });
  if (!closed.length) return 0n;
  const [rates, adjustments] = await Promise.all([
    db.dailySalaryRate.findMany({where: {personId}, orderBy: {effective: "asc"}}),
    db.hrAdjustment.findMany({where: {personId, amount: {lt: 0n},
      month: {in: closed.map(r => r.month)}}, select: {amount: true}}),
  ]);
  let balance = adjustments.reduce((sum, row) => sum - row.amount, 0n);
  for (const row of closed) {
    if (row.payableDays) {
      balance += resolveRateForDay(rates, periodBounds(row.month).endIso)?.monthlyDeduction ?? 0n;
    }
    balance -= row.deductions;
  }
  return balance;
}

/**
 * Transparent projected end-of-month advance availability calculation.
 * Never deducts leave twice, never counts discretionary unpaid bonuses,
 * never counts both a reservation and its resulting disbursement, and never returns negative.
 */
export async function calculateAdvanceAvailability(
  db: Prisma.TransactionClient,
  p: Personnel,
  targetJalaliMonth: string = tehranTodayJalaliMonth(),
  options: { excludeRequestId?: string } = {},
): Promise<AdvanceAvailabilityView> {
  const month = parseJalaliMonth(targetJalaliMonth);
  const info = jalaliMonthInfo(month);
  const { startIso, endIso, daysInMonth: totalCalendarDays, labelFa: monthLabelFa } = info;
  const personId = p.id;

  const zeroResult = (blockedReason: string): AdvanceAvailabilityView => ({
    month,
    monthLabelFa,
    totalCalendarDays,
    eligibleDays: 0,
    approvedLeaveDays: 0,
    payableDays: 0,
    projectedMonthlySalaryRial: 0n,
    leaveDeductionRial: 0n,
    projectedEarnedSalaryRial: 0n,
    guaranteedEarningsRial: 0n,
    configuredDeductionsRial: 0n,
    previousDebtRial: 0n,
    loanInstallmentsDueRial: 0n,
    advancesAlreadyPaidRial: 0n,
    pendingReservationsRial: 0n,
    maxAvailableAdvanceRial: 0n,
    blockedReason,
  });

  // If this month is already finalized or paid, no remaining advance ceiling exists for it
  const lockedMonth = await db.payrollRecord.findFirst({
    where: { personId, month, status: { in: ["FINALIZED", "PAID"] } },
    select: { id: true },
  });
  if (lockedMonth) {
    return zeroResult("فیش حقوقی این ماه نهایی شده است");
  }

  const empStart = p.start;
  const empEnd = p.terminated ?? "9999-12-31";
  const effectiveStart = empStart > startIso ? empStart : startIso;
  const effectiveEnd = empEnd < endIso ? empEnd : endIso;
  if (effectiveStart > effectiveEnd) {
    return zeroResult("کارمند در این ماه در بازه اشتغال قرار ندارد");
  }

  const eligibleDaysList = enumerateIsoDays(effectiveStart, effectiveEnd);
  const [ratesAsc, approvedLeaves, adjustments, requests, legacySalary] =
    await Promise.all([
      db.dailySalaryRate.findMany({
        where: { personId, effective: { lte: endIso } },
        orderBy: { effective: "asc" },
      }),
      db.leaveRequest.findMany({
        where: {
          start: { lte: effectiveEnd },
          end: { gte: effectiveStart },
          request: { personId, status: "APPROVED" },
        },
      }),
      db.hrAdjustment.findMany({
        where: { personId, month },
      }),
      db.hrRequest.findMany({
        where: { personId },
        include: {
          advance: true,
          loan: { include: { installments: true } },
          payments: true,
          recoveries: true,
        },
        orderBy: { submitted: "asc" },
      }),
      db.salaryConfig.findFirst({
        where: { personId },
        select: { id: true },
      }),
    ]);

  if (ratesAsc.length === 0) {
    return zeroResult(
      legacySalary
        ? "نیاز به ثبت نرخ روزانه تاییدشده (تنظیم ماهانه قدیمی خودکار تبدیل نمی‌شود)"
        : "نرخ حقوق روزانه برای کارمند ثبت نشده است",
    );
  }

  const approvedLeaveSet = new Set<string>();
  for (const lv of approvedLeaves) {
    const lvStart = lv.start > effectiveStart ? lv.start : effectiveStart;
    const lvEnd = lv.end < effectiveEnd ? lv.end : effectiveEnd;
    for (const d of enumerateIsoDays(lvStart, lvEnd)) {
      approvedLeaveSet.add(d);
    }
  }

  let projectedMonthlySalaryRial = 0n;
  let leaveDeductionRial = 0n;
  let payableDays = 0;
  let latestEffectiveRate: DailySalaryRate | null = null;

  for (const d of eligibleDaysList) {
    const rate = resolveRateForDay(ratesAsc, d);
    if (!rate) {
      return zeroResult(`برای تاریخ ${isoToJalaliDisplay(d)} نرخ روزانه ثبت نشده است`);
    }
    latestEffectiveRate = rate;
    projectedMonthlySalaryRial += rate.dailyRate;
    if (approvedLeaveSet.has(d)) {
      leaveDeductionRial += rate.dailyRate;
    } else {
      payableDays += 1;
    }
  }

  const projectedEarnedSalaryRial = projectedMonthlySalaryRial - leaveDeductionRial;
  const guaranteedEarningsRial =
    payableDays > 0 && latestEffectiveRate ? latestEffectiveRate.monthlyAllowance : 0n;
  let configuredDeductionsRial =
    payableDays > 0 && latestEffectiveRate ? latestEffectiveRate.monthlyDeduction : 0n;

  // Do NOT count discretionary unpaid positive bonuses as guaranteed salary;
  // DO count negative adjustments (e.g. late leave deductions) as configured deductions.
  for (const adj of adjustments) {
    if (adj.amount < 0n) {
      configuredDeductionsRial += -adj.amount;
    }
  }

  let previousDebtRial = await outstandingDeductions(db, personId, month);
  let loanInstallmentsDueRial = 0n;
  let advancesAlreadyPaidRial = 0n;
  let pendingReservationsRial = 0n;

  for (const req of requests) {
    if (req.advance) {
      const st = computeAdvanceStatus(req, startIso);
      if (st.outstandingBalanceRial > 0n) {
        if (st.isPriorMonthDebt) {
          previousDebtRial += st.outstandingBalanceRial;
        } else {
          advancesAlreadyPaidRial += st.outstandingBalanceRial;
        }
      }
      if (
        st.pendingReservationRial > 0n &&
        req.id !== options.excludeRequestId
      ) {
        pendingReservationsRial += st.pendingReservationRial;
      }
    } else if (req.loan) {
      const st = computeLoanStatus(req, month);
      previousDebtRial += st.overdueDueRial;
      loanInstallmentsDueRial += st.currentDueRial;
    }
  }

  const netProjected =
    projectedEarnedSalaryRial +
    guaranteedEarningsRial -
    configuredDeductionsRial;
  const totalObligations =
    previousDebtRial +
    loanInstallmentsDueRial +
    advancesAlreadyPaidRial +
    pendingReservationsRial;

  const rawAvailable = netProjected - totalObligations;
  const maxAvailableAdvanceRial = rawAvailable > 0n ? rawAvailable : 0n;

  return {
    month,
    monthLabelFa,
    totalCalendarDays,
    eligibleDays: eligibleDaysList.length,
    approvedLeaveDays: approvedLeaveSet.size,
    payableDays,
    projectedMonthlySalaryRial,
    leaveDeductionRial,
    projectedEarnedSalaryRial,
    guaranteedEarningsRial,
    configuredDeductionsRial,
    previousDebtRial,
    loanInstallmentsDueRial,
    advancesAlreadyPaidRial,
    pendingReservationsRial,
    maxAvailableAdvanceRial,
    blockedReason: null,
  };
}

/**
 * Build unified chronological employee financial history separating cash movements
 * from non-cash payroll deductions and adjustments.
 */
export function buildUnifiedLedger(params: {
  payments: Array<Payment & { reversal?: { id: string } | null }>;
  payroll: Array<PayrollRecord & { recoveries?: Recovery[] }>;
  adjustments: HrAdjustment[];
  requests: Array<FullRequestForFinance>;
  outstandingDeductionsRial: bigint;
  currentJalaliMonth?: string;
}): { entries: UnifiedLedgerEntry[]; summary: FinancialSummaryView } {
  const curMonth = params.currentJalaliMonth || tehranTodayJalaliMonth();
  const { startIso } = jalaliMonthInfo(curMonth);
  const entries: UnifiedLedgerEntry[] = [];

  let totalCashDisbursedRial = 0n;
  let totalManualRepaidRial = 0n;
  let totalStandalonePaidRial = 0n;
  let totalPayrollRecoveredRial = 0n;

  const kindNames: Record<string, string> = {
    advance: "پرداخت مساعده",
    loan: "پرداخت اصل وام",
    repayment: "بازپرداخت دستی کارمند",
    bonus: "پرداخت مستقل پاداش",
    other: "سایر پرداخت‌های مستقل",
  };

  for (const pay of params.payments) {
    const isReversal = Boolean(pay.reversalOf);
    let category: UnifiedLedgerEntry["category"];
    if (isReversal) {
      category = "REVERSAL";
    } else if (pay.kind === "repayment") {
      category = "CASH_REPAYMENT";
    } else if (pay.kind === "advance" || pay.kind === "loan") {
      category = "CASH_DISBURSEMENT";
    } else {
      category = "CASH_STANDALONE";
    }

    if (pay.kind === "advance" || pay.kind === "loan") {
      totalCashDisbursedRial += pay.amount;
    } else if (pay.kind === "repayment") {
      totalManualRepaidRial += pay.amount;
    } else {
      totalStandalonePaidRial += pay.amount;
    }

    entries.push({
      id: `pay-${pay.id}`,
      dateIso: pay.date,
      dateJalali: isoToJalaliDisplay(pay.date),
      category,
      isCashMovement: true,
      kindLabelFa: isReversal
        ? `برگشت ${kindNames[pay.kind] || pay.kind}`
        : kindNames[pay.kind] || pay.kind,
      title: pay.title,
      amountRial: pay.amount,
      reference: pay.reference,
      location: pay.location,
      reversed: Boolean(pay.reversal),
    });
  }

  for (const pr of params.payroll) {
    if (pr.status === "PAID" && pr.paidDate && pr.net > 0n) {
      entries.push({
        id: `sal-${pr.id}`,
        dateIso: pr.paidDate,
        dateJalali: isoToJalaliDisplay(pr.paidDate),
        category: "CASH_SALARY",
        isCashMovement: true,
        kindLabelFa: "پرداخت حقوق ماهانه",
        title: `تسویه فیش ${formatPeriodLabel(pr.month)}`,
        amountRial: pr.net,
        reference: pr.month,
        location: pr.location || "",
        reversed: false,
      });
    }
    if (
      (pr.status === "FINALIZED" || pr.status === "PAID") &&
      pr.recoveries &&
      pr.recoveries.length > 0
    ) {
      const periodEnd = periodBounds(pr.month).endIso;
      for (const rec of pr.recoveries) {
        totalPayrollRecoveredRial += rec.amount;
        entries.push({
          id: `rec-${rec.payrollId}-${rec.requestId}`,
          dateIso: pr.paidDate || periodEnd,
          dateJalali: isoToJalaliDisplay(pr.paidDate || periodEnd),
          category: "PAYROLL_DEDUCTION",
          isCashMovement: false,
          kindLabelFa: "کسر از حقوق (غیرنقدی)",
          title: `بازیافت بدهی در فیش ${formatPeriodLabel(pr.month)}`,
          amountRial: -rec.amount,
          reference: pr.month,
          location: "کسر سیستمی حقوق",
          reversed: false,
        });
      }
    }
  }

  for (const adj of params.adjustments) {
    const adjDate = jalaliMonthInfo(adj.month).startIso;
    entries.push({
      id: `adj-${adj.id}`,
      dateIso: adjDate,
      dateJalali: formatPeriodLabel(adj.month),
      category: "ADJUSTMENT",
      isCashMovement: false,
      kindLabelFa: "سند تعدیل حقوقی",
      title: adj.explanation,
      amountRial: adj.amount,
      reference: adj.kind,
      location: "فیش حقوقی",
      reversed: false,
    });
  }

  entries.sort((a, b) =>
    a.dateIso === b.dateIso
      ? b.id.localeCompare(a.id)
      : b.dateIso.localeCompare(a.dateIso),
  );

  let outstandingAdvancesRial = 0n;
  let outstandingLoansRial = 0n;
  for (const req of params.requests) {
    if (req.advance) {
      outstandingAdvancesRial += computeAdvanceStatus(req, startIso)
        .outstandingBalanceRial;
    } else if (req.loan) {
      outstandingLoansRial += computeLoanStatus(req, curMonth)
        .outstandingBalanceRial;
    }
  }

  return {
    entries,
    summary: {
      outstandingAdvancesRial,
      outstandingLoansRial,
      outstandingDeductionsRial: params.outstandingDeductionsRial,
      totalOutstandingDebtRial: outstandingAdvancesRial + outstandingLoansRial + params.outstandingDeductionsRial,
      totalCashDisbursedRial,
      totalManualRepaidRial,
      totalPayrollRecoveredRial,
      totalStandalonePaidRial,
    },
  };
}
