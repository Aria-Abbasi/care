import type { Prisma } from "@prisma/client";
import {
  check,
  date,
  field,
  formatPeriodLabel,
  HrError,
  parseJalaliMonth,
  parseTomanToRial,
  periodBounds,
  today,
} from "./hrFields";

/**
 * Parse a TOMAN money form field into exact integer Rials (BigInt).
 */
export function money(f: FormData, name = "amount", zero = false): bigint {
  return parseTomanToRial(field(f, name), {
    allowZero: zero,
    fieldLabel: name === "installment" ? "قسط ماهانه" : "مبلغ",
  });
}

async function assertNotInLockedPayroll(
  db: Prisma.TransactionClient,
  personId: string,
  startIso: string,
  endIso: string,
) {
  const locked = await db.payrollRecord.findMany({
    where: { personId, status: { in: ["FINALIZED", "PAID"] } },
    select: { month: true },
  });
  for (const rec of locked) {
    const bounds = periodBounds(rec.month);
    if (startIso <= bounds.endIso && endIso >= bounds.startIso) {
      throw new HrError(
        400,
        `بازه مرخصی با دوره حقوق نهایی‌شده (${formatPeriodLabel(rec.month)}) تداخل دارد؛ از ثبت تعدیل مرخصی معوق استفاده کنید`,
        "LEAVE_IN_LOCKED_PAYROLL",
      );
    }
  }
}

export async function workflow(
  db: Prisma.TransactionClient,
  f: FormData,
  action: string,
  actor: string,
  personId: string,
  canSelfRequest: boolean,
  userId: string,
  hireDate: string,
  terminatedDate: string | null,
): Promise<string> {
  if (["leave", "advance", "loan"].includes(action)) {
    check(actor === userId, 403, "فقط خود کارمند می‌تواند این درخواست را ثبت کند", "FORBIDDEN");
    check(
      canSelfRequest,
      400,
      "امکان ثبت درخواست جدید برای پرونده خاتمه‌یافته یا حساب غیرفعال وجود ندارد",
      "INACTIVE_OR_TERMINATED",
    );
    const explanation = field(f, "explanation");

    if (action === "leave") {
      const start = date(f, "start", "تاریخ شروع مرخصی");
      const end = date(f, "end", "تاریخ پایان مرخصی");
      check(start <= end, 400, "تاریخ شروع مرخصی باید پیش یا مساوی تاریخ پایان باشد", "INVALID_LEAVE_RANGE");
      check(
        start >= hireDate,
        400,
        "تاریخ مرخصی نمی‌تواند پیش از شروع همکاری باشد",
        "LEAVE_BEFORE_HIRE",
      );
      check(
        !terminatedDate || end <= terminatedDate,
        400,
        "تاریخ مرخصی نمی‌تواند پس از پایان همکاری باشد",
        "LEAVE_AFTER_TERMINATION",
      );

      await assertNotInLockedPayroll(db, personId, start, end);

      const overlap = await db.leaveRequest.findFirst({
        where: {
          start: { lte: end },
          end: { gte: start },
          request: { personId, status: { in: ["PENDING", "APPROVED"] } },
        },
      });
      check(
        !overlap,
        409,
        "در این بازه زمانی قبلاً مرخصی در انتظار یا تاییدشده ثبت شده است",
        "OVERLAPPING_LEAVE",
      );

      const r = await db.hrRequest.create({ data: { personId, explanation } });
      await db.leaveRequest.create({ data: { id: r.id, start, end } });
      return r.id;
    }

    const amount = money(f, "amount");
    if (action === "advance") {
      const r = await db.hrRequest.create({ data: { personId, explanation } });
      await db.advanceRequest.create({ data: { id: r.id, amount } });
      return r.id;
    }

    const installment = money(f, "installment");
    check(
      installment <= amount,
      400,
      "مبلغ قسط ماهانه نمی‌تواند بیشتر از اصل وام باشد",
      "INVALID_INSTALLMENT",
    );
    const r = await db.hrRequest.create({ data: { personId, explanation } });
    await db.loanRequest.create({ data: { id: r.id, amount, installment } });
    return r.id;
  }

  const target = field(f, "target", true);

  if (action === "approve" || action === "reject") {
    const note = field(f, "note", action === "approve");
    const req = await db.hrRequest.findFirst({
      where: { id: target, personId, status: "PENDING" },
      include: { leave: true },
    });
    check(req, 404, "درخواست در انتظار یافت نشد", "REQUEST_NOT_FOUND");

    if (action === "approve" && req.leave) {
      check(
        req.leave.start >= hireDate &&
          (!terminatedDate || req.leave.end <= terminatedDate),
        400,
        "بازه مرخصی خارج از محدوده اشتغال کارمند است",
        "LEAVE_OUTSIDE_EMPLOYMENT",
      );
      await assertNotInLockedPayroll(db, personId, req.leave.start, req.leave.end);
      const overlap = await db.leaveRequest.findFirst({
        where: {
          id: { not: target },
          start: { lte: req.leave.end },
          end: { gte: req.leave.start },
          request: { personId, status: "APPROVED" },
        },
      });
      check(!overlap, 409, "با مرخصی تاییدشده دیگری تداخل دارد", "OVERLAPPING_LEAVE");
    }

    const updated = await db.hrRequest.updateMany({
      where: { id: target, personId, status: "PENDING" },
      data: {
        status: action === "approve" ? "APPROVED" : "REJECTED",
        reviewer: actor,
        reviewedAt: new Date(),
        note,
      },
    });
    check(updated.count === 1, 409, "وضعیت درخواست هم‌زمان تغییر کرده است", "CONCURRENT_MODIFICATION");
    return target;
  }

  if (action === "adjustment") {
    const month = parseJalaliMonth(field(f, "month"));
    const kind = field(f, "kind");
    check(
      ["LATE_LEAVE_DEDUCTION", "BONUS_PAYABLE", "DEDUCTION", "CORRECTION"].includes(kind),
      400,
      "نوع تعدیل نامعتبر است",
      "INVALID_ADJUSTMENT_KIND",
    );
    const signedRaw = parseTomanToRial(field(f, "amount"), {
      allowZero: false,
      allowNegative: kind === "CORRECTION",
      fieldLabel: "مبلغ تعدیل",
    });
    const amount =
      kind === "LATE_LEAVE_DEDUCTION" || kind === "DEDUCTION"
        ? signedRaw > 0n
          ? -signedRaw
          : signedRaw
        : kind === "BONUS_PAYABLE"
          ? signedRaw < 0n
            ? -signedRaw
            : signedRaw
          : signedRaw;

    // Ensure target payroll month is not already finalized/paid
    const targetLocked = await db.payrollRecord.findFirst({
      where: { personId, month, status: { in: ["FINALIZED", "PAID"] } },
      select: { id: true },
    });
    check(
      !targetLocked,
      400,
      "امکان ثبت تعدیل در دوره حقوقی نهایی‌شده وجود ندارد؛ دوره باز بعدی را انتخاب کنید",
      "ADJUSTMENT_TARGET_LOCKED",
    );

    const explanation = field(f, "explanation");
    const referencePayrollId = field(f, "referencePayrollId", true) || null;
    const leaveRequestId = field(f, "leaveRequestId", true) || null;

    const created = await db.hrAdjustment.create({
      data: {
        personId,
        month,
        kind,
        amount,
        explanation,
        referencePayrollId,
        leaveRequestId,
        actor,
      },
    });
    return created.id;
  }

  check(
    action === "pay" || action === "reverse",
    400,
    "عملیات نامعتبر است",
    "INVALID_ACTION",
  );
  const original =
    action === "reverse"
      ? await db.payment.findFirst({
          where: { id: target, personId, reversalOf: null },
        })
      : null;
  if (action === "reverse") {
    check(original, 404, "تراکنش اصلی برای برگشت یافت نشد", "PAYMENT_NOT_FOUND");
  }

  const amount = original ? -original.amount : money(f, "amount");
  const kind = original?.kind ?? field(f, "kind");
  check(
    ["advance", "loan", "bonus", "other"].includes(kind),
    400,
    "نوع پرداخت نامعتبر است",
    "INVALID_PAYMENT_KIND",
  );
  const requestId = original ? original.requestId : target || null;
  check(
    !!requestId === (kind === "advance" || kind === "loan"),
    400,
    "پرداخت مساعده و وام نیازمند درخواست تاییدشده است و پاداش/سایر باید مستقل ثبت شود",
    "PAYMENT_REQUEST_MISMATCH",
  );
  const day = date(f, "date", "تاریخ پرداخت");
  check(
    day <= today() && (!original || day >= original.date),
    400,
    "تاریخ تراکنش معتبر نیست",
    "INVALID_PAYMENT_DATE",
  );

  if (requestId) {
    const r = await db.hrRequest.findUnique({
      where: { id: requestId, personId },
      include: { loan: true, advance: true },
    });
    check(r, 404, "درخواست مرتبط یافت نشد", "REQUEST_NOT_FOUND");
    const limit = (kind === "loan" ? r.loan : r.advance)?.amount;
    const paid = r.paid + amount;
    const recovered = await db.recovery.aggregate({
      where: { requestId },
      _sum: { amount: true },
    });
    check(
      paid >= (recovered._sum.amount ?? 0n),
      400,
      "امکان برگشت مبلغی که در فیش حقوقی کسر شده وجود ندارد",
      "REVERSAL_UNDERFUNDS_RECOVERY",
    );
    check(
      limit !== undefined &&
        paid >= 0n &&
        paid <= limit &&
        (r.status === "APPROVED" || (!!original && r.status === "PAID")),
      400,
      "مبلغ پرداخت بیش از سقف درخواست تاییدشده یا وضعیت درخواست نامعتبر است",
      "PAYMENT_EXCEEDS_LIMIT",
    );
    const updated = await db.hrRequest.updateMany({
      where: { id: requestId, paid: r.paid, status: r.status },
      data: { paid, status: paid === limit ? "PAID" : "APPROVED" },
    });
    check(
      updated.count === 1,
      409,
      "تراکنش هم‌زمان برای این درخواست ثبت شده است؛ لطفاً مجدداً بررسی کنید",
      "CONCURRENT_PAYMENT",
    );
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
