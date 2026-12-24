import type { DailySalaryRate, Personnel, Prisma } from "@prisma/client";
import {
  check,
  date,
  enumerateIsoDays,
  field,
  formatPeriodLabel,
  formatToman,
  HrError,
  isoToJalaliDisplay,
  jalaliMonthInfo,
  parseJalaliMonth,
  parseTomanToRial,
  periodBounds,
  tehranTodayJalaliMonth,
  today,
  toPersianDigitsStr,
} from "./hrFields";
import {
  computeAdvanceStatus,
  computeLoanStatus,
  resolveRateForDay,
  outstandingDeductions,
} from "./hrFinance";

type DB = Prisma.TransactionClient;

export interface RateRangeBreakdown {
  rateId: string;
  effectiveIso: string;
  effectiveJalali: string;
  fromIso: string;
  toIso: string;
  fromJalali: string;
  toJalali: string;
  days: number;
  dailyRateRial: bigint;
  subtotalRial: bigint;
}

export interface RecoveryBreakdownItem {
  requestId: string;
  kind: "advance" | "loan";
  priority: 1 | 2 | 3;
  labelFa: string;
  amountRial: bigint;
}

export interface PayrollCalculationResult {
  month: string;
  monthLabelFa: string;
  startIso: string;
  endIso: string;
  totalCalendarDays: number;
  eligibleEmploymentDays: number;
  leaveDays: number;
  payableDays: number;
  rateBreakdown: RateRangeBreakdown[];
  dailySalaryTotal: bigint;
  leaveDeduction: bigint;
  guaranteedEarnings: bigint;
  adjustmentsEarning: bigint;
  adjustmentsDeduction: bigint;
  configuredDeductions: bigint;
  configuredDeductionsRecovered: bigint;
  unrecoveredConfiguredDeductions: bigint;
  previousDebtDue: bigint;
  overdueRecovered: bigint;
  currentLoanDue: bigint;
  currentLoanRecovered: bigint;
  currentAdvanceDue: bigint;
  currentAdvanceRecovered: bigint;
  gross: bigint;
  advances: bigint;
  loans: bigint;
  deductions: bigint;
  totalDeductionsRecovered: bigint;
  net: bigint;
  carryForwardDebt: bigint;
  standalonePaidInPeriod: Array<{
    id: string;
    dateIso: string;
    kind: string;
    title: string;
    amountRial: bigint;
    reference: string;
  }>;
  recoveryItems: RecoveryBreakdownItem[];
  recovery: Array<{ requestId: string; amount: bigint }>;
  values: {
    configId: null;
    calculationMode: string;
    payableDays: number;
    leaveDays: number;
    gross: bigint;
    advances: bigint;
    loans: bigint;
    deductions: bigint;
    net: bigint;
    carryForwardDebt: bigint;
  };
}

export async function calculateDailyPayroll(
  db: DB,
  p: Personnel,
  rawMonth: string,
): Promise<PayrollCalculationResult> {
  const month = parseJalaliMonth(rawMonth);
  const currentJalaliMonth = tehranTodayJalaliMonth();
  check(
    month <= currentJalaliMonth,
    400,
    "امکان محاسبه حقوق برای ماه آینده وجود ندارد",
    "FUTURE_PERIOD",
  );

  const info = jalaliMonthInfo(month);
  const {
    startIso,
    endIso,
    daysInMonth: totalCalendarDays,
    labelFa: monthLabelFa,
  } = info;
  const personId = p.id;

  const empStart = p.start;
  const empEnd = p.terminated ?? "9999-12-31";
  const effectiveStart = empStart > startIso ? empStart : startIso;
  const effectiveEnd = empEnd < endIso ? empEnd : endIso;

  check(
    effectiveStart <= effectiveEnd,
    400,
    "کارمند در این ماه شمسی در بازه اشتغال قرار ندارد",
    "OUTSIDE_EMPLOYMENT",
  );

  const eligibleDays = enumerateIsoDays(effectiveStart, effectiveEnd);
  check(
    eligibleDays.length > 0,
    400,
    "هیچ روز کاری مشمولی در این ماه وجود ندارد",
    "NO_ELIGIBLE_DAYS",
  );

  const ratesAsc = await db.dailySalaryRate.findMany({
    where: { personId, effective: { lte: endIso } },
    orderBy: { effective: "asc" },
  });

  if (ratesAsc.length === 0) {
    const legacyExists = await db.salaryConfig.findFirst({
      where: { personId },
      select: { id: true },
    });
    if (legacyExists) {
      throw new HrError(
        400,
        "تنظیم حقوق ماهانه قدیمی قابل تبدیل خودکار نیست؛ ابتدا نرخ روزانه تاییدشده ثبت کنید",
        "LEGACY_SALARY_REVIEW_REQUIRED",
      );
    }
    throw new HrError(
      400,
      "نرخ حقوق روزانه مؤثر برای این دوره ثبت نشده است",
      "MISSING_DAILY_RATE",
    );
  }

  // Approved unpaid leave overlapping this period (Set guarantees leave is never subtracted twice)
  const approvedLeaves = await db.leaveRequest.findMany({
    where: {
      start: { lte: effectiveEnd },
      end: { gte: effectiveStart },
      request: { personId, status: "APPROVED" },
    },
  });

  const approvedLeaveSet = new Set<string>();
  for (const lv of approvedLeaves) {
    const lvStart = lv.start > effectiveStart ? lv.start : effectiveStart;
    const lvEnd = lv.end < effectiveEnd ? lv.end : effectiveEnd;
    for (const d of enumerateIsoDays(lvStart, lvEnd)) {
      approvedLeaveSet.add(d);
    }
  }

  const rateBreakdown: RateRangeBreakdown[] = [];
  let dailySalaryTotal = 0n;
  let leaveDeduction = 0n;
  let payableDays = 0;
  let latestEffectiveRate: DailySalaryRate | null = null;

  for (const d of eligibleDays) {
    const rate = resolveRateForDay(ratesAsc, d);
    if (!rate) {
      const legacyExists = await db.salaryConfig.findFirst({
        where: { personId },
        select: { id: true },
      });
      throw new HrError(
        400,
        legacyExists
          ? `برای تاریخ ${isoToJalaliDisplay(d)} نرخ روزانه تاییدشده ثبت نشده است (تنظیم ماهانه قدیمی خودکار تبدیل نمی‌شود)`
          : `برای تاریخ ${isoToJalaliDisplay(d)} نرخ حقوق روزانه ثبت نشده است`,
        legacyExists ? "LEGACY_SALARY_REVIEW_REQUIRED" : "MISSING_DAILY_RATE",
      );
    }
    latestEffectiveRate = rate;

    if (approvedLeaveSet.has(d)) {
      leaveDeduction += rate.dailyRate;
      continue;
    }

    payableDays += 1;
    dailySalaryTotal += rate.dailyRate;

    const prev = rateBreakdown[rateBreakdown.length - 1];
    if (prev && prev.rateId === rate.id) {
      prev.toIso = d;
      prev.toJalali = isoToJalaliDisplay(d);
      prev.days += 1;
      prev.subtotalRial += rate.dailyRate;
    } else {
      const j = isoToJalaliDisplay(d);
      rateBreakdown.push({
        rateId: rate.id,
        effectiveIso: rate.effective,
        effectiveJalali: isoToJalaliDisplay(rate.effective),
        fromIso: d,
        toIso: d,
        fromJalali: j,
        toJalali: j,
        days: 1,
        dailyRateRial: rate.dailyRate,
        subtotalRial: rate.dailyRate,
      });
    }
  }

  const leaveDays = approvedLeaveSet.size;
  const guaranteedEarnings =
    payableDays > 0 && latestEffectiveRate
      ? latestEffectiveRate.monthlyAllowance
      : 0n;
  const baseConfiguredDeduction =
    payableDays > 0 && latestEffectiveRate
      ? latestEffectiveRate.monthlyDeduction
      : 0n;

  const [adjustments, requests, standalonePayments] = await Promise.all([
    db.hrAdjustment.findMany({
      where: { personId, month },
      orderBy: { created: "asc" },
    }),
    db.hrRequest.findMany({
      where: { personId, paid: { gt: 0n } },
      include: {
        loan: { include: { installments: true } },
        advance: true,
        payments: true,
        recoveries: true,
      },
      orderBy: { submitted: "asc" },
    }),
    db.payment.findMany({
      where: {
        personId,
        kind: { in: ["bonus", "other"] },
        date: { gte: startIso, lte: endIso },
        reversalOf: null,
        reversal: null,
      },
      orderBy: { date: "asc" },
    }),
  ]);

  let adjustmentsEarning = 0n;
  let adjustmentsDeduction = 0n;
  for (const adj of adjustments) {
    if (adj.amount >= 0n) adjustmentsEarning += adj.amount;
    else adjustmentsDeduction += -adj.amount;
  }

  const gross = dailySalaryTotal + guaranteedEarnings + adjustmentsEarning;
  const carriedDeductions = await outstandingDeductions(db, personId, month);
  const configuredDeductions = baseConfiguredDeduction + adjustmentsDeduction + carriedDeductions;

  // Step 1: Apply configured deductions & adjustments against gross (never exceeding gross!)
  const configuredDeductionsRecovered =
    configuredDeductions <= gross ? configuredDeductions : gross;
  const unrecoveredConfiguredDeductions =
    configuredDeductions - configuredDeductionsRecovered;
  let available = gross - configuredDeductionsRecovered;

  // Step 2: Classify all active advance & loan obligations without duplication
  type Candidate = {
    requestId: string;
    kind: "advance" | "loan";
    priority: 1 | 2 | 3;
    sortKey: string;
    dueRial: bigint;
    labelFa: string;
  };

  const candidates: Candidate[] = [];
  let previousDebtDue = 0n;
  let currentLoanDue = 0n;
  let currentAdvanceDue = 0n;

  for (const req of requests) {
    // Never collect more than the live balance, even when closing a
    // historical month after a later repayment or disbursement reversal.
    if (req.loan) {
      const st = computeLoanStatus(req, month, endIso);
      const live = computeLoanStatus(req, month);
      if (st.overdueDueRial > live.overdueDueRial) st.overdueDueRial = live.overdueDueRial;
      const room = live.overdueDueRial + live.currentDueRial - st.overdueDueRial;
      if (st.currentDueRial > room) st.currentDueRial = room;
      if (st.overdueDueRial > 0n) {
        previousDebtDue += st.overdueDueRial;
        const earliestOverdue =
          st.schedule.find((s) => s.status === "OVERDUE")?.dueMonth || "0000-00";
        candidates.push({
          requestId: req.id,
          kind: "loan",
          priority: 1,
          sortKey: `1-${earliestOverdue}-${req.submitted.toISOString()}`,
          dueRial: st.overdueDueRial,
          labelFa: "اقساط معوق وام",
        });
      }
      if (st.currentDueRial > 0n) {
        currentLoanDue += st.currentDueRial;
        candidates.push({
          requestId: req.id,
          kind: "loan",
          priority: 2,
          sortKey: `2-${req.submitted.toISOString()}`,
          dueRial: st.currentDueRial,
          labelFa: `قسط وام ${monthLabelFa}`,
        });
      }
    } else if (req.advance) {
      const st = computeAdvanceStatus(req, startIso, endIso);
      const live = computeAdvanceStatus(req, startIso);
      if (st.outstandingBalanceRial > live.outstandingBalanceRial) {
        st.outstandingBalanceRial = live.outstandingBalanceRial;
      }
      if (st.outstandingBalanceRial > 0n) {
        if (st.isPriorMonthDebt) {
          previousDebtDue += st.outstandingBalanceRial;
          candidates.push({
            requestId: req.id,
            kind: "advance",
            priority: 1,
            sortKey: `1-z-${st.firstDisbursedDate || ""}-${req.submitted.toISOString()}`,
            dueRial: st.outstandingBalanceRial,
            labelFa: "مانده مساعده معوق دوره قبل",
          });
        } else {
          currentAdvanceDue += st.outstandingBalanceRial;
          candidates.push({
            requestId: req.id,
            kind: "advance",
            priority: 3,
            sortKey: `3-${req.submitted.toISOString()}`,
            dueRial: st.outstandingBalanceRial,
            labelFa: "مساعده دوره جاری",
          });
        }
      }
    }
  }

  candidates.sort((a, b) =>
    a.priority !== b.priority
      ? a.priority - b.priority
      : a.sortKey.localeCompare(b.sortKey),
  );

  // Step 3: Priority recovery allocation capped strictly at available salary (net >= 0 ALWAYS!)
  const mergedByRequest = new Map<string, bigint>();
  const recoveryItems: RecoveryBreakdownItem[] = [];
  let advances = 0n;
  let loans = 0n;
  let overdueRecovered = 0n;
  let currentLoanRecovered = 0n;
  let currentAdvanceRecovered = 0n;

  for (const c of candidates) {
    if (available <= 0n || c.dueRial <= 0n) continue;
    const alloc = available < c.dueRial ? available : c.dueRial;
    available -= alloc;
    mergedByRequest.set(
      c.requestId,
      (mergedByRequest.get(c.requestId) ?? 0n) + alloc,
    );
    recoveryItems.push({
      requestId: c.requestId,
      kind: c.kind,
      priority: c.priority,
      labelFa: c.labelFa,
      amountRial: alloc,
    });
    if (c.kind === "loan") loans += alloc;
    else advances += alloc;
    if (c.priority === 1) overdueRecovered += alloc;
    else if (c.priority === 2) currentLoanRecovered += alloc;
    else currentAdvanceRecovered += alloc;
  }

  const recovery = Array.from(mergedByRequest.entries()).map(
    ([requestId, amount]) => ({ requestId, amount }),
  );

  const totalDeductionsRecovered =
    configuredDeductionsRecovered + advances + loans;
  const net = available; // Guaranteed >= 0n!

  // Exact unresolved due debt carrying forward to next period (no duplicate debt records created!)
  const totalDueObligations = previousDebtDue + currentLoanDue + currentAdvanceDue;
  const totalObligationsRecovered = advances + loans;
  const carryForwardDebt =
    (totalDueObligations - totalObligationsRecovered) +
    unrecoveredConfiguredDeductions;

  const standalonePaidInPeriod = standalonePayments.map((sp) => ({
    id: sp.id,
    dateIso: sp.date,
    kind: sp.kind,
    title: sp.title,
    amountRial: sp.amount,
    reference: sp.reference,
  }));

  return {
    month,
    monthLabelFa,
    startIso,
    endIso,
    totalCalendarDays,
    eligibleEmploymentDays: eligibleDays.length,
    leaveDays,
    payableDays,
    rateBreakdown,
    dailySalaryTotal,
    leaveDeduction,
    guaranteedEarnings,
    adjustmentsEarning,
    adjustmentsDeduction,
    configuredDeductions,
    configuredDeductionsRecovered,
    unrecoveredConfiguredDeductions,
    previousDebtDue,
    overdueRecovered,
    currentLoanDue,
    currentLoanRecovered,
    currentAdvanceDue,
    currentAdvanceRecovered,
    gross,
    advances,
    loans,
    deductions: configuredDeductionsRecovered,
    totalDeductionsRecovered,
    net,
    carryForwardDebt,
    standalonePaidInPeriod,
    recoveryItems,
    recovery,
    values: {
      configId: null,
      calculationMode: "DAILY_JALALI",
      payableDays,
      leaveDays,
      gross,
      advances,
      loans,
      deductions: configuredDeductionsRecovered,
      net,
      carryForwardDebt,
    },
  };
}

export interface PayrollPreviewResult {
  month: string;
  monthLabelFa: string;
  isProjection: boolean;
  canFinalizeNow: boolean;
  calculation: PayrollCalculationResult | null;
  error: string | null;
  errorCode: string | null;
}

export async function previewPayroll(
  db: DB,
  p: Personnel,
  rawMonth: string,
): Promise<PayrollPreviewResult> {
  const month = parseJalaliMonth(rawMonth);
  const info = jalaliMonthInfo(month);
  const nowIso = today();
  const isProjection =
    nowIso < info.endIso && (!p.terminated || p.terminated > nowIso);
  const canFinalizeNow = !isProjection;

  try {
    const calculation = await calculateDailyPayroll(db, p, month);
    return {
      month,
      monthLabelFa: info.labelFa,
      isProjection,
      canFinalizeNow,
      calculation,
      error: null,
      errorCode: null,
    };
  } catch (err) {
    return {
      month,
      monthLabelFa: info.labelFa,
      isProjection,
      canFinalizeNow,
      calculation: null,
      error:
        err instanceof HrError
          ? err.message
          : "امکان پیش‌نمایش حقوق برای این دوره وجود ندارد",
      errorCode: err instanceof HrError ? err.code : "PREVIEW_UNAVAILABLE",
    };
  }
}

export function buildPayslipSnapshotContent(
  p: Personnel,
  calc: PayrollCalculationResult,
): string {
  const lines: string[] = [
    `نام و نام خانوادگی: ${p.firstName} ${p.lastName}`,
    `کد پرسنلی: ${p.id}`,
    `تاریخ شروع همکاری: ${isoToJalaliDisplay(p.start)}${p.terminated ? ` · پایان همکاری: ${isoToJalaliDisplay(p.terminated)}` : ""}`,
    `دوره حقوقی: ${calc.monthLabelFa} (${isoToJalaliDisplay(calc.startIso)} تا ${isoToJalaliDisplay(calc.endIso)})`,
    "واحد مبالغ: تومان",
    `روزهای تقویمی ماه: ${toPersianDigitsStr(String(calc.totalCalendarDays))} روز`,
    `روزهای مشمول اشتغال: ${toPersianDigitsStr(String(calc.eligibleEmploymentDays))} روز`,
    `مرخصی تاییدشده (بدون حقوق): ${toPersianDigitsStr(String(calc.leaveDays))} روز (${formatToman(calc.leaveDeduction)})`,
    `روزهای قابل پرداخت: ${toPersianDigitsStr(String(calc.payableDays))} روز`,
  ];

  for (const seg of calc.rateBreakdown) {
    lines.push(
      `نرخ روزانه (${seg.fromJalali} تا ${seg.toJalali} · ${toPersianDigitsStr(String(seg.days))} روز × ${formatToman(seg.dailyRateRial)}): ${formatToman(seg.subtotalRial)}`,
    );
  }

  lines.push(`جمع حقوق روزانه: ${formatToman(calc.dailySalaryTotal)}`);
  if (calc.guaranteedEarnings > 0n) {
    lines.push(`مزایای ثابت تضمینی: ${formatToman(calc.guaranteedEarnings)}`);
  }
  if (calc.adjustmentsEarning > 0n) {
    lines.push(
      `تعدیلات و پاداش‌های پرداخت‌نشده دوره: ${formatToman(calc.adjustmentsEarning)}`,
    );
  }
  lines.push(`ناخالص حقوق: ${formatToman(calc.gross)}`);
  if (calc.previousDebtDue > 0n) {
    lines.push(
      `بدهی معوق از دوره‌های قبل: ${formatToman(calc.previousDebtDue)} (کسرشده: ${formatToman(calc.overdueRecovered)})`,
    );
  }
  lines.push(`کسر مساعده: ${formatToman(calc.advances)}`);
  lines.push(`کسر اقساط وام: ${formatToman(calc.loans)}`);
  if (calc.configuredDeductions > 0n) {
    lines.push(
      `سایر کسورات و تعدیلات: ${formatToman(calc.configuredDeductionsRecovered)}`,
    );
  }
  lines.push(`جمع کسورات کسرشده: ${formatToman(calc.totalDeductionsRecovered)}`);
  lines.push(`خالص پرداختی: ${formatToman(calc.net)}`);
  if (calc.carryForwardDebt > 0n) {
    lines.push(
      `مانده بدهی انتقالی به دوره بعد: ${formatToman(calc.carryForwardDebt)}`,
    );
  }
  if (calc.standalonePaidInPeriod.length > 0) {
    lines.push("— پرداخت‌های مستقل انجام‌شده در این دوره (غیرقابل جمع مجدد در حقوق):");
    for (const sp of calc.standalonePaidInPeriod) {
      lines.push(
        `  • ${isoToJalaliDisplay(sp.dateIso)} · ${sp.title}: ${formatToman(sp.amountRial)} (رسید ${sp.reference})`,
      );
    }
  }

  const payload = {
    version: 2,
    currency: "TOMAN",
    storageUnit: "RIAL",
    employeeName: `${p.firstName} ${p.lastName}`,
    personId: p.id,
    startIso: p.start,
    terminatedIso: p.terminated,
    month: calc.month,
    monthLabelFa: calc.monthLabelFa,
    startIsoPeriod: calc.startIso,
    endIsoPeriod: calc.endIso,
    totalCalendarDays: calc.totalCalendarDays,
    eligibleEmploymentDays: calc.eligibleEmploymentDays,
    leaveDays: calc.leaveDays,
    payableDays: calc.payableDays,
    rateBreakdown: calc.rateBreakdown.map((seg) => ({
      fromJalali: seg.fromJalali,
      toJalali: seg.toJalali,
      days: seg.days,
      dailyRateRial: String(seg.dailyRateRial),
      subtotalRial: String(seg.subtotalRial),
    })),
    grossRial: String(calc.gross),
    advancesRial: String(calc.advances),
    loansRial: String(calc.loans),
    deductionsRial: String(calc.configuredDeductionsRecovered),
    unrecoveredDeductionsRial: String(calc.unrecoveredConfiguredDeductions),
    netRial: String(calc.net),
    carryForwardDebtRial: String(calc.carryForwardDebt),
    standalonePaidInPeriod: calc.standalonePaidInPeriod.map((sp) => ({
      dateJalali: isoToJalaliDisplay(sp.dateIso),
      title: sp.title,
      amountRial: String(sp.amountRial),
      reference: sp.reference,
    })),
    lines,
  };

  return JSON.stringify(payload);
}

export async function payroll(
  db: DB,
  p: Personnel,
  f: FormData,
  action: string,
  actor: string,
): Promise<string> {
  const personId = p.id;

  if (action === "dailyRate") {
    const effective = date(f, "effective", "تاریخ اجرا");
    check(
      effective >= p.start,
      400,
      "تاریخ اجرای نرخ روزانه نمی‌تواند پیش از تاریخ شروع همکاری باشد",
      "RATE_BEFORE_HIRE",
    );
    check(
      !p.terminated || effective <= p.terminated,
      400,
      "تاریخ اجرای نرخ روزانه نمی‌تواند پس از تاریخ پایان همکاری باشد",
      "RATE_AFTER_TERMINATION",
    );

    const lockedPayrolls = await db.payrollRecord.findMany({
      where: { personId, status: { in: ["FINALIZED", "PAID"] } },
      select: { month: true },
    });
    for (const lp of lockedPayrolls) {
      const bounds = periodBounds(lp.month);
      if (effective <= bounds.endIso) {
        throw new HrError(
          400,
          `امکان ثبت نرخ روزانه در دوره نهایی‌شده (${formatPeriodLabel(lp.month)}) وجود ندارد؛ از سند تعدیل استفاده کنید`,
          "RATE_IN_LOCKED_PERIOD",
        );
      }
    }

    const dailyRate = parseTomanToRial(field(f, "dailyRate"), {
      allowZero: false,
      fieldLabel: "نرخ حقوق روزانه",
    });
    const monthlyAllowanceRaw = field(f, "monthlyAllowance", true);
    const monthlyAllowance = monthlyAllowanceRaw
      ? parseTomanToRial(monthlyAllowanceRaw, {
          allowZero: true,
          fieldLabel: "مزایای ثابت ماهانه",
        })
      : 0n;
    const monthlyDeductionRaw = field(f, "monthlyDeduction", true);
    const monthlyDeduction = monthlyDeductionRaw
      ? parseTomanToRial(monthlyDeductionRaw, {
          allowZero: true,
          fieldLabel: "کسورات ثابت ماهانه",
        })
      : 0n;
    const explanation = field(f, "explanation", true);

    return (
      await db.dailySalaryRate.create({
        data: {
          actor,
          personId,
          effective,
          dailyRate,
          monthlyAllowance,
          monthlyDeduction,
          explanation,
        },
      })
    ).id;
  }

  if (action === "salary") {
    throw new HrError(
      400,
      "تنظیم حقوق ماهانه ثابت منسوخ شده است؛ از ثبت نرخ حقوق روزانه استفاده کنید",
      "LEGACY_MONTHLY_DEPRECATED",
    );
  }

  if (action === "draft") {
    const month = parseJalaliMonth(field(f, "month"));
    const calc = await calculateDailyPayroll(db, p, month);
    await db.payrollPeriod.upsert({
      where: { month },
      create: { month },
      update: {},
    });
    return (
      await db.payrollRecord.create({
        data: { personId, month, ...calc.values },
      })
    ).id;
  }

  const id = field(f, "target");
  if (action === "deleteDraft") {
    const deleted = await db.payrollRecord.deleteMany({
      where: { id, personId, status: "DRAFT" },
    });
    check(
      deleted.count === 1,
      400,
      "فقط پیش‌نویس قابل حذف است",
      "DELETE_DRAFT_ONLY",
    );
    return id;
  }

  const r = await db.payrollRecord.findUniqueOrThrow({
    where: { id, personId },
  });
  const where = { id, status: r.status };

  if (action === "settle") {
    const paidDate = date(f, "paidDate", "تاریخ پرداخت");
    check(
      r.status === "FINALIZED" && paidDate <= today(),
      400,
      "فقط فیش نهایی‌شده با تاریخ معتبر قابل ثبت پرداخت است",
      "INVALID_SETTLE",
    );
    const locationRaw = field(f, "location", r.net === 0n);
    const location =
      locationRaw || (r.net === 0n ? "تسویه بدون پرداخت نقدی (خالص صفر)" : "");
    check(
      location.length > 0,
      400,
      "محل پرداخت الزامی است",
      "LOCATION_REQUIRED",
    );
    const updated = await db.payrollRecord.updateMany({
      where,
      data: { status: "PAID", paidDate, location },
    });
    check(
      updated.count === 1,
      409,
      "این فیش قبلاً تسویه شده است",
      "ALREADY_SETTLED",
    );
    return id;
  }

  check(
    r.status === "DRAFT" || r.status === "REVIEWED",
    400,
    "فیش نهایی‌شده قابل تغییر نیست",
    "PAYROLL_LOCKED",
  );
  const calc = await calculateDailyPayroll(db, p, r.month);

  if (action === "refresh") {
    await db.payrollRecord.update({
      where,
      data: { ...calc.values, status: "DRAFT" },
    });
    return id;
  }

  check(
    calc.values.payableDays === r.payableDays &&
      calc.values.leaveDays === r.leaveDays &&
      calc.values.advances === r.advances &&
      calc.values.loans === r.loans &&
      calc.values.deductions === r.deductions &&
      calc.values.net === r.net &&
      calc.values.gross === r.gross &&
      calc.values.carryForwardDebt === r.carryForwardDebt,
    409,
    "ارقام محاسبه‌شده تغییر کرده است؛ ابتدا پیش‌نویس را مجدداً محاسبه کنید",
    "STALE_PAYROLL_DRAFT",
  );

  if (action === "review") {
    check(
      r.status === "DRAFT",
      400,
      "فقط پیش‌نویس قابل تأیید بررسی است",
      "INVALID_TRANSITION",
    );
    const updated = await db.payrollRecord.updateMany({
      where,
      data: { status: "REVIEWED" },
    });
    check(
      updated.count === 1,
      409,
      "وضعیت فیش هم‌زمان تغییر کرده است",
      "CONCURRENT_MODIFICATION",
    );
    return id;
  }

  check(
    action === "finalize" && r.status === "REVIEWED",
    400,
    "فقط فیش بررسی‌شده قابل نهایی‌سازی است",
    "INVALID_TRANSITION",
  );

  // Guard against accidentally closing an incomplete payroll period unless employee is terminated
  const nowIso = today();
  if (nowIso < calc.endIso && (!p.terminated || p.terminated > nowIso)) {
    throw new HrError(
      400,
      "دوره حقوقی جاری هنوز به پایان نرسیده است و تنها پس از پایان ماه یا ثبت پایان همکاری قابل نهایی‌سازی است",
      "INCOMPLETE_PAYROLL_PERIOD",
    );
  }

  // Enforce chronological finalization (cannot finalize an earlier period after a later period is locked)
  const locked = await db.payrollRecord.findMany({
    where: {
      personId,
      status: { in: ["FINALIZED", "PAID"] },
    },
    select: { month: true },
  });
  const laterLocked = locked.find(row => periodBounds(row.month).endIso >= calc.startIso);
  check(
    !laterLocked,
    400,
    `امکان نهایی‌سازی دوره ${formatPeriodLabel(r.month)} پس از نهایی‌سازی دوره جدیدتر (${laterLocked ? formatPeriodLabel(laterLocked.month) : ""}) وجود ندارد`,
    "OUT_OF_ORDER_FINALIZE",
  );

  const finalized = await db.payrollRecord.updateMany({
    where,
    data: { status: "FINALIZED" },
  });
  check(
    finalized.count === 1,
    409,
    "فیش هم‌زمان نهایی شده است",
    "CONCURRENT_MODIFICATION",
  );

  for (const item of calc.recovery) {
    await db.recovery.create({ data: { payrollId: id, ...item } });
  }
  const content = buildPayslipSnapshotContent(p, calc);
  await db.payslipSnapshot.create({ data: { id, content } });
  return id;
}
