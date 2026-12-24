import type { Personnel, Prisma } from "@prisma/client";
import {
  check,
  date,
  field,
  isoToJalaliDisplay,
  isoToJalaliMonthKey,
  periodBounds,
  tehranTodayJalaliMonth,
  today,
} from "./hrFields";
import { outstandingDeductions, computeAdvanceStatus, computeLoanStatus } from "./hrFinance";

export interface SettlementHistoryItem {
  id: string;
  settlementDate: string;
  settlementDateJalali: string;
  lastWorkingDay: string;
  lastWorkingDayJalali: string;
  unpaidSalariesRial: bigint;
  outstandingAdvancesRial: bigint;
  outstandingLoansRial: bigint;
  otherObligationsRial: bigint;
  netDueToEmployeeRial: bigint;
  remainingDebtRial: bigint;
  explanation: string;
  actor: string;
  actorName: string;
  created: Date;
}

export interface FinalSettlementSummary {
  isTerminated: boolean;
  lastWorkingDayIso: string | null;
  lastWorkingDayJalali: string;
  unpaidSalariesRial: bigint;
  outstandingAdvancesRial: bigint;
  outstandingLoansRial: bigint;
  otherObligationsRial: bigint;
  totalDebtRial: bigint;
  netDueToEmployeeRial: bigint;
  remainingDebtRial: bigint;
  finalMonthKey: string | null;
  finalMonthFinalized: boolean;
  history: SettlementHistoryItem[];
}

export async function computeFinalSettlementSummary(
  db: Prisma.TransactionClient,
  p: Personnel,
  actorNames: Record<string, string> = {},
): Promise<FinalSettlementSummary> {
  const curMonth = tehranTodayJalaliMonth();
  const { startIso } = periodBounds(curMonth);

  const [payrolls, requests, adjustments, settlements] = await Promise.all([
    db.payrollRecord.findMany({
      where: { personId: p.id },
      select: { month: true, status: true, net: true },
    }),
    db.hrRequest.findMany({
      where: { personId: p.id, paid: { gt: 0n } },
      include: {
        advance: true,
        loan: { include: { installments: true } },
        payments: true,
        recoveries: true,
      },
    }),
    db.hrAdjustment.findMany({
      where: { personId: p.id },
      select: { month: true, amount: true },
    }),
    db.finalSettlement.findMany({
      where: { personId: p.id },
      orderBy: { created: "desc" },
    }),
  ]);

  const lockedMonths = new Set(
    payrolls
      .filter((pr) => pr.status === "FINALIZED" || pr.status === "PAID")
      .map((pr) => pr.month),
  );

  let unpaidSalariesRial = 0n;
  for (const pr of payrolls) {
    if (pr.status === "FINALIZED" && pr.net > 0n) {
      unpaidSalariesRial += pr.net;
    }
  }

  let outstandingAdvancesRial = 0n;
  let outstandingLoansRial = 0n;
  for (const req of requests) {
    if (req.advance) {
      outstandingAdvancesRial += computeAdvanceStatus(req, startIso)
        .outstandingBalanceRial;
    } else if (req.loan) {
      outstandingLoansRial += computeLoanStatus(req, curMonth)
        .outstandingBalanceRial;
    }
  }

  let otherObligationsRial = await outstandingDeductions(db, p.id);
  for (const adj of adjustments) {
    if (adj.amount < 0n && !lockedMonths.has(adj.month)) {
      otherObligationsRial += -adj.amount;
    }
  }

  const totalDebtRial =
    outstandingAdvancesRial + outstandingLoansRial + otherObligationsRial;
  const netDueToEmployeeRial =
    unpaidSalariesRial > totalDebtRial ? unpaidSalariesRial - totalDebtRial : 0n;
  const remainingDebtRial =
    totalDebtRial > unpaidSalariesRial ? totalDebtRial - unpaidSalariesRial : 0n;

  const finalMonthKey = p.terminated ? isoToJalaliMonthKey(p.terminated) : null;
  const finalMonthFinalized = finalMonthKey ? lockedMonths.has(finalMonthKey) : false;

  return {
    isTerminated: Boolean(p.terminated),
    lastWorkingDayIso: p.terminated,
    lastWorkingDayJalali: p.terminated ? isoToJalaliDisplay(p.terminated) : "",
    unpaidSalariesRial,
    outstandingAdvancesRial,
    outstandingLoansRial,
    otherObligationsRial,
    totalDebtRial,
    netDueToEmployeeRial,
    remainingDebtRial,
    finalMonthKey,
    finalMonthFinalized,
    history: settlements.map((s) => ({
      id: s.id,
      settlementDate: s.settlementDate,
      settlementDateJalali: isoToJalaliDisplay(s.settlementDate),
      lastWorkingDay: s.lastWorkingDay,
      lastWorkingDayJalali: isoToJalaliDisplay(s.lastWorkingDay),
      unpaidSalariesRial: s.unpaidSalaries,
      outstandingAdvancesRial: s.outstandingAdvances,
      outstandingLoansRial: s.outstandingLoans,
      otherObligationsRial: s.otherObligations,
      netDueToEmployeeRial: s.netDueToEmployee,
      remainingDebtRial: s.remainingDebt,
      explanation: s.explanation,
      actor: s.actor,
      actorName: actorNames[s.actor] || s.actor,
      created: s.created,
    })),
  };
}

/**
 * Record an immutable final employment settlement snapshot for a terminated employee.
 * Does NOT forgive outstanding debt or destroy employment/payroll history.
 */
export async function recordFinalSettlement(
  db: Prisma.TransactionClient,
  p: Personnel,
  f: FormData,
  actor: string,
): Promise<string> {
  check(
    p.terminated,
    400,
    "تسویه نهایی فقط پس از ثبت پایان همکاری امکان‌پذیر است",
    "NOT_TERMINATED",
  );
  const settlementDate = date(f, "settlementDate", "تاریخ تسویه نهایی");
  check(
    settlementDate >= p.terminated && settlementDate <= today(),
    400,
    "تاریخ تسویه نهایی باید بین آخرین روز کاری و امروز باشد",
    "INVALID_SETTLEMENT_DATE",
  );
  const explanation = field(f, "explanation");

  const summary = await computeFinalSettlementSummary(db, p);
  const created = await db.finalSettlement.create({
    data: {
      personId: p.id,
      settlementDate,
      lastWorkingDay: p.terminated,
      unpaidSalaries: summary.unpaidSalariesRial,
      outstandingAdvances: summary.outstandingAdvancesRial,
      outstandingLoans: summary.outstandingLoansRial,
      otherObligations: summary.otherObligationsRial,
      netDueToEmployee: summary.netDueToEmployeeRial,
      remainingDebt: summary.remainingDebtRial,
      explanation,
      actor,
    },
  });
  return created.id;
}
