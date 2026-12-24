// Inputs use fixed civil calendar anchors, independent of the Jalali library.
// The oracle works in integer toman, the implementation in rial.
import assert from "node:assert/strict";
import type { Personnel, Prisma } from "@prisma/client";
import { calculateDailyPayroll } from "../src/lib/hrPayroll";
import {
  buildLoanSchedule,
  calculateAdvanceAvailability,
} from "../src/lib/hrFinance";
import { computeFinalSettlementSummary } from "../src/lib/hrSettlement";

const M = 1000000n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const positive = (a: bigint) => (a > 0n ? a : 0n);
const anchors: Record<string, [string, number]> = {
  "1404-01": ["2025-03-21", 31],
  "1404-07": ["2025-09-23", 30],
  "1404-08": ["2025-10-23", 30],
  "1404-09": ["2025-11-22", 30],
  "1404-10": ["2025-12-22", 30],
  "1404-12": ["2026-02-20", 29],
};
type Inputs = {
  month?: string;
  start?: number;
  end?: number;
  leave?: number;
  from?: number;
  rate?: bigint;
  second?: bigint;
  advance?: bigint;
  prior?: bigint;
  loan?: bigint;
  installment?: bigint;
  paid?: bigint;
  recovered?: bigint;
  correction?: bigint;
  bonus?: bigint;
};
async function run({
  month = "1404-07",
  start = 1,
  end,
  leave = 0,
  from = 1,
  rate = 2n * M,
  second = rate,
  advance = 0n,
  prior = 0n,
  loan = 0n,
  installment = 3n * M,
  paid = 0n,
  recovered = 0n,
  correction = 0n,
  bonus = 0n,
}: Inputs = {}) {
  const [anchor, count] = anchors[month];
  const day = (n: number) =>
    new Date(Date.parse(anchor) + (n - 1) * 86400000)
      .toISOString()
      .slice(0, 10);
  const last = end ?? count;
  const person = {
    id: "p",
    start: day(start),
    terminated: day(last),
  } as Personnel;
  const rates = [rate, second].map((n, i) => ({
    id: String(i),
    effective: day(i ? 11 : 1),
    dailyRate: n * 10n,
    monthlyAllowance: 0n,
    monthlyDeduction: 0n,
  }));
  const requests = [prior, advance, loan]
    .map((amount, i) => ({
      id: String(i),
      submitted: new Date(i),
      status: "PAID",
      advance: i === 2 ? null : { amount: amount * 10n },
      loan:
        i === 2
          ? {
              amount: amount * 10n,
              installment: installment * 10n,
              repaymentStartMonth: "1404-07",
            }
          : null,
      payments: [
        {
          date: day(i === 1 ? 1 : 0),
          amount: amount * 10n,
          kind: i === 2 ? "loan" : "advance",
        },
        { date: day(1), amount: i === 2 ? paid * 10n : 0n, kind: "repayment" },
      ],
      recoveries: i === 2 ? [{ amount: recovered * 10n }] : [],
    }))
    .filter((_, i) => [prior, advance, loan][i] > 0n);
  const rows = (data: unknown[]) => ({ findMany: async () => data });
  const db = {
    dailySalaryRate: rows(rates),
    leaveRequest: rows(
      leave ? [{ start: day(from), end: day(from + leave - 1) }] : [],
    ),
    hrRequest: rows(requests),
    hrAdjustment: rows([{ amount: correction * 10n, month }]),
    payment: rows(
      bonus ? [{ kind: "bonus", amount: bonus * 10n, date: day(2) }] : [],
    ),
    payrollRecord: { ...rows([]), findFirst: async () => null },
    salaryConfig: { findFirst: async () => null },
    finalSettlement: rows([]),
  } as unknown as Prisma.TransactionClient;
  let earned = 0n,
    days = 0;
  for (let d = start; d <= last; d++)
    if (d < from || d >= from + leave) {
      days++;
      earned += d <= 10 ? rate : second;
    }
  const gross = earned + positive(correction);
  const due = positive(
    min(loan, installment * BigInt(Number(month.slice(-2)) - 6)) -
      paid -
      recovered,
  );
  const obligations = prior + advance + due + positive(-correction);
  const actual = await calculateDailyPayroll(db, person, month);
  const avail = await calculateAdvanceAvailability(db, person, month);
  const settlement = await computeFinalSettlementSummary(db, person);
  assert.equal(actual.totalCalendarDays, count);
  assert.equal(actual.payableDays, days);
  assert.equal(actual.gross, gross * 10n);
  assert.equal(actual.net, positive(gross - obligations) * 10n);
  assert.equal(actual.carryForwardDebt, positive(obligations - gross) * 10n);
  assert.equal(actual.net + actual.totalDeductionsRecovered, gross * 10n);
  assert.equal(
    avail.maxAvailableAdvanceRial,
    positive(earned - obligations) * 10n,
  );
  assert.equal(
    settlement.remainingDebtRial,
    (prior + advance + loan - paid - recovered + positive(-correction)) * 10n,
  );
  assert(actual.loans <= due * 10n);
  return { ...actual, available: avail.maxAvailableAdvanceRial };
}
async function main() {
  const cases: Inputs[] = [
    {},
    { leave: 10 },
    { month: "1404-01" },
    { month: "1404-12" },
    { start: 16 },
    { second: 3n * M },
    { leave: 10, advance: 10n * M, loan: 10n * M, prior: 2n * M },
    { leave: 20, advance: 25n * M },
    { month: "1404-08", leave: 15, prior: 5n * M },
    {
      leave: 3,
      prior: 2n * M,
      advance: 10n * M,
      loan: 12n * M,
      installment: 4n * M,
    },
    {
      leave: 8,
      prior: 2n * M,
      advance: 48n * M,
      loan: 12n * M,
      installment: 4n * M,
    },
    {},
    { bonus: 5n * M },
    { leave: 30, advance: 5n * M, loan: 10n * M },
    { start: 15 },
  ];
  for (const [i, input] of cases.entries()) {
    if (i === 11) {
      const schedule = buildLoanSchedule(100000000n, 30000000n, "1404-11").map(
        (x) => x.amountRial / 10n,
      );
      assert.deepEqual(schedule, [3n * M, 3n * M, 3n * M, M]);
      console.log("oracle 12", schedule);
      continue;
    }
    const a = await run(input);
    console.log(
      "oracle",
      i + 1,
      "eligible",
      a.eligibleEmploymentDays,
      "gross/net/carry/available",
      ...[a.gross, a.net, a.carryForwardDebt, a.available].map((x) =>
        String(x / 10n),
      ),
    );
  }
  let seed = 255;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const money = (n: number) => BigInt(random(n)) * 1000n;
  for (let i = 0; i < 100; i++) {
    const loan = money(30000) + 1n,
      installment = min(loan, money(7000) + 1n);
    let paid = 0n,
      recovered = 0n,
      prior = 0n;
    for (const month of ["1404-07", "1404-08", "1404-09", "1404-10"]) {
      paid += min(loan - recovered - paid, money(2000));
      const advance = money(40000),
        from = random(30) + 1;
      const a = await run({
        month,
        loan,
        installment,
        paid,
        recovered,
        prior,
        advance,
        from,
        leave: random(32 - from),
        rate: money(3000) + 1000n,
        second: money(4000) + 1000n,
        correction: money(2000) - M,
        bonus: money(5000),
      });
      recovered += a.loans / 10n;
      prior += advance - a.advances / 10n;
      assert(prior >= 0n && paid + recovered <= loan);
    }
  }
  console.log(
    "Independent oracle passed: 15 examples + 100 x 4 randomized periods, seed 255",
  );
}
void main();
