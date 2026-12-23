import type { Prisma } from "@prisma/client";
import { check, date, field, today } from "./hrFields";

export function money(f: FormData, name = "amount", zero = false) {
  const s = field(f, name);
  check(/^\d{1,16}$/.test(s) && (zero || BigInt(s) > 0n));
  return BigInt(s);
}

export async function workflow(
  db: Prisma.TransactionClient,
  f: FormData,
  action: string,
  actor: string,
  personId: string,
  active: boolean,
  userId: string,
) {
  if (["leave", "advance", "loan"].includes(action)) {
    check(actor === userId && active);
    const r = await db.hrRequest.create({
      data: {
        personId,
        explanation: field(f, "explanation", action !== "leave"),
      },
    });
    const id = r.id;
    if (action === "leave") {
      const start = date(f, "start"),
        end = date(f, "end");
      check(start <= end);
      await db.leaveRequest.create({ data: { id, start, end } });
    } else {
      const amount = money(f);
      if (action === "advance")
        await db.advanceRequest.create({ data: { id, amount } });
      else {
        const installment = money(f, "installment");
        check(installment <= amount);
        await db.loanRequest.create({ data: { id, amount, installment } });
      }
    }
    return id;
  }
  const target = field(f, "target", true);
  if (action === "approve" || action === "reject") {
    await db.hrRequest.update({
      where: { id: target, personId, status: "PENDING" },
      data: {
        status: action === "approve" ? "APPROVED" : "REJECTED",
        reviewer: actor,
        note: field(f, "note", true),
      },
    });
    return target;
  }
  check(action === "pay" || action === "reverse");
  const original =
    action === "reverse"
      ? await db.payment.findFirstOrThrow({
          where: { id: target, personId, reversalOf: null },
        })
      : null;
  const amount = original ? -original.amount : money(f),
    kind = original?.kind ?? field(f, "kind");
  check(["advance", "loan", "bonus", "other"].includes(kind));
  const requestId = original ? original.requestId : target || null;
  check(!!requestId === (kind === "advance" || kind === "loan"));
  const day = date(f, "date");
  check(day <= today() && (!original || day >= original.date));
  if (requestId) {
    const r = await db.hrRequest.findUniqueOrThrow({
      where: { id: requestId, personId },
      include: { loan: true, advance: true },
    });
    const limit = (kind === "loan" ? r.loan : r.advance)?.amount;
    const paid = r.paid + amount;
    const recovered = await db.recovery.aggregate({
      where: { requestId },
      _sum: { amount: true },
    });
    check(paid >= (recovered._sum.amount ?? 0n));
    check(
      limit &&
        paid >= 0n &&
        paid <= limit &&
        (r.status === "APPROVED" || (original && r.status === "PAID")),
    );
    await db.hrRequest.update({
      where: { id: requestId, paid: r.paid, status: r.status },
      data: { paid, status: paid === limit ? "PAID" : "APPROVED" },
    });
  }
  return (
    await db.payment.create({
      data: {
        actor,
        personId,
        requestId,
        kind,
        amount,
        date: day,
        title: field(f, "title"),
        location: field(f, "location"),
        reference: field(f, "reference"),
        reversalOf: original?.id,
      },
    })
  ).id;
}
