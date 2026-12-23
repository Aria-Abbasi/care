import type { Personnel, Prisma } from "@prisma/client";
import { check, date, field, today } from "./hrFields";
import { money } from "./hrWorkflow";

type DB = Prisma.TransactionClient;
async function calculate(db: DB, p: Personnel, month: string) {
  check(/^[12]\d{3}-(0[1-9]|1[012])$/.test(month));
  const end = month + "-31",
    personId = p.id;
  check(p.start <= end && (!p.terminated || p.terminated >= month + "-01"));
  const c = await db.salaryConfig.findFirstOrThrow({
    where: { personId, effective: { lte: end } },
    orderBy: { effective: "desc" },
  });
  const gross = c.base + c.allowances + c.bonus + c.other;
  const requests = await db.hrRequest.findMany({
    where: { personId, paid: { gt: 0n } },
    include: {
      loan: true,
      payments: { where: { date: { lte: end } } },
      recoveries: true,
    },
  });
  let advances = 0n,
    loans = 0n;
  const recovery = [];
  for (const r of requests) {
    const disbursed = r.payments.reduce((s, x) => s + x.amount, 0n);
    const recovered = r.recoveries.reduce((s, x) => s + x.amount, 0n);
    const due = (disbursed < r.paid ? disbursed : r.paid) - recovered;
    if (due <= 0n) continue;
    const amount =
      r.loan && r.loan.installment < due ? r.loan.installment : due;
    recovery.push({ requestId: r.id, amount });
    if (r.loan) loans += amount;
    else advances += amount;
  }
  const net = gross - advances - loans - c.deductions;
  check(net >= 0n);
  return {
    c,
    recovery,
    values: { configId: c.id, gross, advances, loans, net },
  };
}

export async function payroll(
  db: DB,
  p: Personnel,
  f: FormData,
  action: string,
  actor: string,
) {
  const personId = p.id;
  if (action === "salary") {
    const effective = date(f, "effective");
    check(!p.terminated || effective <= p.terminated);
    return (
      await db.salaryConfig.create({
        data: {
          actor,
          personId,
          effective,
          base: money(f, "base", true),
          allowances: money(f, "allowances", true),
          bonus: money(f, "bonus", true),
          other: money(f, "other", true),
          deductions: money(f, "deductions", true),
        },
      })
    ).id;
  }
  if (action === "draft") {
    const month = field(f, "month");
    const { values } = await calculate(db, p, month);
    await db.payrollPeriod.upsert({
      where: { month },
      create: { month },
      update: {},
    });
    return (
      await db.payrollRecord.create({ data: { personId, month, ...values } })
    ).id;
  }
  const id = field(f, "target");
  const r = await db.payrollRecord.findUniqueOrThrow({
    where: { id, personId },
  });
  const where = { id, status: r.status };
  if (action === "settle") {
    const paidDate = date(f, "paidDate");
    check(r.status === "FINALIZED" && paidDate <= today());
    await db.payrollRecord.update({
      where,
      data: { status: "PAID", paidDate, location: field(f, "location") },
    });
    return id;
  }
  check(r.status === "DRAFT" || r.status === "REVIEWED");
  const { values, c, recovery } = await calculate(db, p, r.month);
  if (action === "refresh") {
    await db.payrollRecord.update({
      where,
      data: { ...values, status: "DRAFT" },
    });
    return id;
  }
  check(
    values.configId === r.configId &&
      values.advances === r.advances &&
      values.loans === r.loans &&
      values.net === r.net &&
      values.gross === r.gross,
  );
  if (action === "review") {
    check(r.status === "DRAFT");
    await db.payrollRecord.update({ where, data: { status: "REVIEWED" } });
    return id;
  }
  check(action === "finalize" && r.status === "REVIEWED");
  await db.payrollRecord.update({ where, data: { status: "FINALIZED" } });
  for (const item of recovery)
    await db.recovery.create({ data: { payrollId: id, ...item } });
  const content = JSON.stringify([
    "نام و نام خانوادگی " + p.firstName + " " + p.lastName,
    "کد پرسنلی " + p.id,
    "ماه " + r.month,
    "مبالغ به ریال",
    "حقوق پایه " + c.base,
    "مزایای ثابت " + c.allowances,
    "پاداش " + c.bonus,
    "سایر درآمدها " + c.other,
    "ناخالص " + r.gross,
    "مساعده " + r.advances,
    "اقساط وام " + r.loans,
    "سایر کسورات " + c.deductions,
    "جمع کسورات " + (r.gross - r.net),
    "خالص پرداختی " + r.net,
  ]);
  await db.payslipSnapshot.create({ data: { id, content } });
  return id;
}
