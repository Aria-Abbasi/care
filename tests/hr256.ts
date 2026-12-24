import { fixture, db, assert } from "./hrFixture";
import { buildLoanSchedule } from "../src/lib/hrFinance";
import { GET } from "../src/app/api/health/route";

async function audit() {
  assert.equal(buildLoanSchedule(601n, 1n, "1404-01").length, 601);
  const { run, emp, personId } = await fixture();
  await run("dailyRate", {
    effective: "1403/01/01",
    dailyRate: "2000000",
    explanation: "test",
  });
  const cash = { location: "test", title: "test", amount: "3000000" };
  await run(
    "loan",
    {
      amount: cash.amount,
      installment: cash.amount,
      repaymentStartMonth: "1404-07",
      explanation: "test",
    },
    emp,
  );
  const target = (await db.hrRequest.findFirstOrThrow()).id;
  await run("approve", { target });
  await run("pay", {
    ...cash,
    target,
    date: "1404/07/01",
    kind: "loan",
    reference: "loan",
  });
  await run("repay", {
    ...cash,
    target,
    date: "1404/08/01",
    reference: "early",
  });
  async function close(month: string) {
    await run("draft", { month });
    const row = await db.payrollRecord.findFirstOrThrow({
      where: { personId, month },
    });
    await run("review", { target: row.id });
    await run("finalize", { target: row.id });
    return row;
  }
  await db.payrollPeriod.create({ data: { month: "2024-01" } });
  await db.payrollRecord.create({
    data: {
      personId,
      month: "2024-01",
      status: "PAID",
      gross: 100n,
      loans: 0n,
      advances: 0n,
      net: 100n,
    },
  });
  const first = await close("1404-07");
  await run("adjustment", {
    month: "1404-08",
    kind: "DEDUCTION",
    amount: "62000000",
    explanation: "test",
  });
  const second = await close("1404-08");
  const third = await close("1404-09");
  await run("bank", {
    bank: "test",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
  });
  const key = process.env.CARE_BANK_KEY;
  process.env.CARE_BANK_KEY = "ab".repeat(32);
  const status = (await GET()).status;
  const mixed = await run("bank", {
    bank: "second",
    number: "12345",
    iban: "IR820540102680020817909002",
    card: "4242424242424242",
  }).then(
    () => true,
    () => false,
  );
  process.env.CARE_BANK_KEY = key;
  console.log({
    recoveredAfterFullRepayment: first.loans,
    carry: second.carryForwardDebt,
    nextNet: third.net,
    status,
    mixed,
  });
  assert.equal(first.loans, 0n);
  assert.equal(second.carryForwardDebt, 20000000n);
  assert.equal(third.net, 580000000n);
  assert.equal(status, 503);
  assert.equal(mixed, false);
}
audit().finally(() => db.$disconnect());
