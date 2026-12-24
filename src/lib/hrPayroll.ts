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
  today,
  tehranTodayJalaliMonth,
  toPersianDigitsStr,
} from "./hrFields";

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
  gross: bigint;
  advances: bigint;
  loans: bigint;
  deductions: bigint;
  net: bigint;
  carryForwardDebt: bigint;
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

export function resolveDailyRateForDay(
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
  const { startIso, endIso, daysInMonth: totalCalendarDays, labelFa: monthLabelFa } = info;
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

  // Fetch effective daily rates up to period end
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

  // Approved unpaid leave overlapping this period (deduplicated via Set so leave is never subtracted twice)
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
    const rate = resolveDailyRateForDay(ratesAsc, d);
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
    payableDays > 0 && latestEffectiveRate ? latestEffectiveRate.monthlyAllowance : 0n;
  const baseConfiguredDeduction =
    payableDays > 0 && latestEffectiveRate ? latestEffectiveRate.monthlyDeduction : 0n;

  // Explicit adjustments assigned to this Jalali month (unpaid bonus/corrections/late leave adjustments)
  const adjustments = await db.hrAdjustment.findMany({
    where: { personId, month },
    orderBy: { created: "asc" },
  });
  let adjustmentsEarning = 0n;
  let adjustmentsDeduction = 0n;
  for (const adj of adjustments) {
    if (adj.amount >= 0n) adjustmentsEarning += adj.amount;
    else adjustmentsDeduction += -adj.amount;
  }

  const gross = dailySalaryTotal + guaranteedEarnings + adjustmentsEarning;
  const configuredDeductions = baseConfiguredDeduction + adjustmentsDeduction;

  // Recoveries from disbursed advances and loans up to period end
  const requests = await db.hrRequest.findMany({
    where: { personId, paid: { gt: 0n } },
    include: {
      loan: true,
      advance: true,
      payments: { where: { date: { lte: endIso } } },
      recoveries: true,
    },
    orderBy: { submitted: "asc" },
  });

  let advances = 0n;
  let loans = 0n;
  const recovery: Array<{ requestId: string; amount: bigint }> = [];
  for (const r of requests) {
    const disbursed = r.payments.reduce((s, x) => s + x.amount, 0n);
    const recovered = r.recoveries.reduce((s, x) => s + x.amount, 0n);
    const effectivePaid = disbursed < r.paid ? disbursed : r.paid;
    const due = effectivePaid - recovered;
    if (due <= 0n) continue;
    const amount = r.loan && r.loan.installment < due ? r.loan.installment : due;
    recovery.push({ requestId: r.id, amount });
    if (r.loan) loans += amount;
    else advances += amount;
  }

  const totalDeductions = configuredDeductions + advances + loans;
  const net = gross - totalDeductions;
  check(
    net >= 0n,
    400,
    "خالص پرداختی نمی‌تواند منفی باشد",
    "NEGATIVE_NET_PAYROLL",
  );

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
    gross,
    advances,
    loans,
    deductions: configuredDeductions,
    net,
    carryForwardDebt: 0n,
    recovery,
    values: {
      configId: null,
      calculationMode: "DAILY_JALALI",
      payableDays,
      leaveDays,
      gross,
      advances,
      loans,
      deductions: configuredDeductions,
      net,
      carryForwardDebt: 0n,
    },
  };
}

export function buildPayslipSnapshotContent(
  p: Personnel,
  calc: PayrollCalculationResult,
): string {
  const lines: string[] = [
    `نام و نام خانوادگی: ${p.firstName} ${p.lastName}`,
    `کد پرسنلی: ${p.id}`,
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
    lines.push(`تعدیلات و پاداش‌های پرداخت‌نشده دوره: ${formatToman(calc.adjustmentsEarning)}`);
  }
  lines.push(`ناخالص حقوق: ${formatToman(calc.gross)}`);
  lines.push(`کسر مساعده: ${formatToman(calc.advances)}`);
  lines.push(`کسر اقساط وام: ${formatToman(calc.loans)}`);
  if (calc.configuredDeductions > 0n) {
    lines.push(`سایر کسورات و تعدیلات: ${formatToman(calc.configuredDeductions)}`);
  }
  lines.push(`جمع کسورات کسرشده: ${formatToman(calc.gross - calc.net)}`);
  lines.push(`خالص پرداختی: ${formatToman(calc.net)}`);
  if (calc.carryForwardDebt > 0n) {
    lines.push(`مانده بدهی انتقالی به دوره بعد: ${formatToman(calc.carryForwardDebt)}`);
  }

  return JSON.stringify(lines);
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

    // Prevent retroactively injecting a daily rate inside or before an already finalized/paid period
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
    check(deleted.count === 1, 400, "فقط پیش‌نویس قابل حذف است", "DELETE_DRAFT_ONLY");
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
    check(location.length > 0, 400, "محل پرداخت الزامی است", "LOCATION_REQUIRED");
    const updated = await db.payrollRecord.updateMany({
      where,
      data: { status: "PAID", paidDate, location },
    });
    check(updated.count === 1, 409, "این فیش قبلاً تسویه شده است", "ALREADY_SETTLED");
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
    check(r.status === "DRAFT", 400, "فقط پیش‌نویس قابل تأیید بررسی است", "INVALID_TRANSITION");
    const updated = await db.payrollRecord.updateMany({
      where,
      data: { status: "REVIEWED" },
    });
    check(updated.count === 1, 409, "وضعیت فیش هم‌زمان تغییر کرده است", "CONCURRENT_MODIFICATION");
    return id;
  }

  check(
    action === "finalize" && r.status === "REVIEWED",
    400,
    "فقط فیش بررسی‌شده قابل نهایی‌سازی است",
    "INVALID_TRANSITION",
  );
  const finalized = await db.payrollRecord.updateMany({
    where,
    data: { status: "FINALIZED" },
  });
  check(finalized.count === 1, 409, "فیش هم‌زمان نهایی شده است", "CONCURRENT_MODIFICATION");

  for (const item of calc.recovery) {
    await db.recovery.create({ data: { payrollId: id, ...item } });
  }
  const content = buildPayslipSnapshotContent(p, calc);
  await db.payslipSnapshot.create({ data: { id, content } });
  return id;
}
