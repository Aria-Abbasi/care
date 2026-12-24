import type { Personnel, Prisma } from "@prisma/client";
import {
  check,
  date,
  field,
  formatPeriodLabel,
  formatToman,
  HrError,
  isoToJalaliMonthKey,
  parseJalaliMonth,
  parseTomanToRial,
  periodBounds,
  tehranTodayJalaliMonth,
  today,
} from "./hrFields";
import {
  calculateAdvanceAvailability,
  computeAdvanceStatus,
  computeLoanStatus,
  syncLoanInstallments,
} from "./hrFinance";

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
  p: Personnel,
  canSelfRequest: boolean,
  isAdmin: boolean,
): Promise<string> {
  const personId = p.id;
  const userId = p.userId;
  const hireDate = p.start;
  const terminatedDate = p.terminated;

  if (["leave", "advance", "loan"].includes(action)) {
    check(
      actor === userId,
      403,
      "فقط خود کارمند می‌تواند این درخواست را ثبت کند",
      "FORBIDDEN",
    );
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
      check(
        start <= end,
        400,
        "تاریخ شروع مرخصی باید پیش یا مساوی تاریخ پایان باشد",
        "INVALID_LEAVE_RANGE",
      );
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
      // Server-side advance availability enforcement inside serialized transaction
      const avail = await calculateAdvanceAvailability(
        db,
        p,
        tehranTodayJalaliMonth(),
      );
      if (avail.blockedReason) {
        throw new HrError(400, avail.blockedReason, "ADVANCE_UNAVAILABLE");
      }
      if (amount > avail.maxAvailableAdvanceRial) {
        throw new HrError(
          400,
          `مبلغ درخواستی بیش از سقف مساعده مجاز (${formatToman(avail.maxAvailableAdvanceRial)}) است`,
          "ADVANCE_EXCEEDS_CEILING",
        );
      }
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
    const startMonthRaw = field(f, "repaymentStartMonth", true);
    const repaymentStartMonth = startMonthRaw
      ? parseJalaliMonth(startMonthRaw)
      : null;

    const r = await db.hrRequest.create({ data: { personId, explanation } });
    await db.loanRequest.create({
      data: { id: r.id, amount, installment, repaymentStartMonth },
    });
    return r.id;
  }

  const target = field(f, "target", true);

  if (action === "cancel") {
    const req = await db.hrRequest.findFirst({
      where: { id: target, personId },
      select: { id: true, status: true, paid: true },
    });
    check(req, 404, "درخواست یافت نشد", "REQUEST_NOT_FOUND");
    if (!isAdmin) {
      check(
        actor === userId && req.status === "PENDING",
        403,
        "کارمند فقط می‌تواند درخواست در انتظار خود را لغو کند",
        "FORBIDDEN",
      );
    } else {
      check(
        (req.status === "PENDING" || req.status === "APPROVED") &&
          req.paid === 0n,
        400,
        "فقط درخواست‌های پرداخت‌نشده قابل لغو هستند",
        "CANNOT_CANCEL_PAID",
      );
    }
    const updated = await db.hrRequest.updateMany({
      where: { id: target, personId, status: req.status, paid: 0n },
      data: {
        status: "CANCELLED",
        reviewer: actor,
        reviewedAt: new Date(),
        note: field(f, "note", true) || "لغو شد",
      },
    });
    check(
      updated.count === 1,
      409,
      "وضعیت درخواست هم‌زمان تغییر کرده است",
      "CONCURRENT_MODIFICATION",
    );
    return target;
  }

  if (action === "approve" || action === "reject") {
    const note = field(f, "note", action === "approve");
    const req = await db.hrRequest.findFirst({
      where: { id: target, personId, status: "PENDING" },
      include: { leave: true, advance: true, loan: true },
    });
    check(req, 404, "درخواست در انتظار یافت نشد", "REQUEST_NOT_FOUND");

    let overrideReason: string | null = null;
    let overrideActor: string | null = null;

    if (action === "approve") {
      if (req.leave) {
        check(
          req.leave.start >= hireDate &&
            (!terminatedDate || req.leave.end <= terminatedDate),
          400,
          "بازه مرخصی خارج از محدوده اشتغال کارمند است",
          "LEAVE_OUTSIDE_EMPLOYMENT",
        );
        await assertNotInLockedPayroll(
          db,
          personId,
          req.leave.start,
          req.leave.end,
        );
        const overlap = await db.leaveRequest.findFirst({
          where: {
            id: { not: target },
            start: { lte: req.leave.end },
            end: { gte: req.leave.start },
            request: { personId, status: "APPROVED" },
          },
        });
        check(
          !overlap,
          409,
          "با مرخصی تاییدشده دیگری تداخل دارد",
          "OVERLAPPING_LEAVE",
        );
      } else if (req.advance) {
        const approvedRaw = field(f, "approvedAmount", true);
        const approvedAmount = approvedRaw
          ? parseTomanToRial(approvedRaw, {
              allowZero: false,
              fieldLabel: "مبلغ تاییدشده مساعده",
            })
          : req.advance.amount;
        check(
          approvedAmount <= req.advance.amount,
          400,
          "مبلغ تاییدشده نمی‌تواند بیشتر از مبلغ درخواستی باشد",
          "APPROVED_EXCEEDS_REQUESTED",
        );

        const avail = await calculateAdvanceAvailability(
          db,
          p,
          tehranTodayJalaliMonth(),
          { excludeRequestId: target },
        );
        const overrideRequested = field(f, "overrideCeiling", true) === "1";
        const reasonInput = field(f, "overrideReason", true);

        if (avail.blockedReason || approvedAmount > avail.maxAvailableAdvanceRial) {
          if (!overrideRequested || !reasonInput) {
            throw new HrError(
              400,
              `مبلغ مساعده (${formatToman(approvedAmount)}) بیش از سقف مجاز فعلی (${formatToman(avail.maxAvailableAdvanceRial)}) است؛ برای تایید استثنایی، دلیل رسمی مدیر الزامی است`,
              "ADVANCE_OVERRIDE_REQUIRED",
            );
          }
          overrideReason = reasonInput;
          overrideActor = actor;
          await db.hrAudit.create({
            data: {
              personId,
              actor,
              action: "approve_advance_override",
              target,
            },
          });
        }

        await db.advanceRequest.update({
          where: { id: target },
          data: { approvedAmount },
        });
      } else if (req.loan) {
        const approvedRaw = field(f, "approvedAmount", true);
        const approvedAmount = approvedRaw
          ? parseTomanToRial(approvedRaw, {
              allowZero: false,
              fieldLabel: "اصل وام تاییدشده",
            })
          : req.loan.amount;
        check(
          approvedAmount <= req.loan.amount,
          400,
          "اصل وام تاییدشده نمی‌تواند بیشتر از مبلغ درخواستی باشد",
          "APPROVED_EXCEEDS_REQUESTED",
        );
        const instRaw = field(f, "installment", true);
        const installment = instRaw
          ? parseTomanToRial(instRaw, {
              allowZero: false,
              fieldLabel: "قسط ماهانه",
            })
          : req.loan.installment;
        check(
          installment <= approvedAmount,
          400,
          "قسط ماهانه نمی‌تواند بیشتر از اصل وام تاییدشده باشد",
          "INVALID_INSTALLMENT",
        );
        const startRaw = field(f, "repaymentStartMonth", true);
        const repaymentStartMonth = startRaw
          ? parseJalaliMonth(startRaw)
          : req.loan.repaymentStartMonth;
        await db.loanRequest.update({
          where: { id: target },
          data: { approvedAmount, installment, repaymentStartMonth },
        });
      }
    }

    const updated = await db.hrRequest.updateMany({
      where: { id: target, personId, status: "PENDING" },
      data: {
        status: action === "approve" ? "APPROVED" : "REJECTED",
        reviewer: actor,
        reviewedAt: new Date(),
        note,
        ...(overrideReason ? { overrideReason, overrideActor } : {}),
      },
    });
    check(
      updated.count === 1,
      409,
      "وضعیت درخواست هم‌زمان تغییر کرده است",
      "CONCURRENT_MODIFICATION",
    );
    return target;
  }

  if (action === "adjustment") {
    const month = parseJalaliMonth(field(f, "month"));
    const kind = field(f, "kind");
    check(
      [
        "LATE_LEAVE_DEDUCTION",
        "BONUS_PAYABLE",
        "DEDUCTION",
        "CORRECTION",
      ].includes(kind),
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

  // Explicit manual repayment against an active advance or loan (early full/partial repayment or debt settlement)
  if (action === "repay") {
    const requestId = field(f, "target");
    const amount = money(f, "amount");
    const day = date(f, "date", "تاریخ بازپرداخت");
    check(day <= today(), 400, "تاریخ بازپرداخت نمی‌تواند در آینده باشد", "INVALID_PAYMENT_DATE");

    const r = await db.hrRequest.findFirst({
      where: { id: requestId, personId },
      include: {
        loan: { include: { installments: true } },
        advance: true,
        payments: true,
        recoveries: true,
      },
    });
    check(
      r && (r.loan || r.advance),
      404,
      "مساعده یا وام مرتبط یافت نشد",
      "REQUEST_NOT_FOUND",
    );

    const curMonth = tehranTodayJalaliMonth();
    const outstanding = r.loan
      ? computeLoanStatus(r, curMonth).outstandingBalanceRial
      : computeAdvanceStatus(r, periodBounds(curMonth).startIso)
          .outstandingBalanceRial;

    check(
      outstanding > 0n && amount <= outstanding,
      400,
      `مبلغ بازپرداخت نمی‌تواند بیش از مانده بدهی (${formatToman(outstanding)}) باشد`,
      "REPAYMENT_EXCEEDS_BALANCE",
    );

    return (
      await db.payment.create({
        data: {
          actor,
          personId,
          requestId,
          kind: "repayment",
          amount,
          date: day,
          title: field(f, "title"),
          location: field(f, "location"),
          reference: field(f, "reference"),
        },
      })
    ).id;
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
    check(
      original,
      404,
      "تراکنش اصلی برای برگشت یافت نشد",
      "PAYMENT_NOT_FOUND",
    );
  }

  const amount = original ? -original.amount : money(f, "amount");
  const kind = original?.kind ?? field(f, "kind");
  check(
    ["advance", "loan", "bonus", "other", "repayment"].includes(kind),
    400,
    "نوع پرداخت نامعتبر است",
    "INVALID_PAYMENT_KIND",
  );
  check(
    action === "reverse" || kind !== "repayment",
    400,
    "برای ثبت بازپرداخت دستی از عملیات repay استفاده کنید",
    "INVALID_PAYMENT_KIND",
  );

  const requestId = original ? original.requestId : target || null;
  check(
    !!requestId === (kind === "advance" || kind === "loan" || kind === "repayment"),
    400,
    "پرداخت مساعده، وام و بازپرداخت نیازمند درخواست مرتبط است و پاداش/سایر باید مستقل ثبت شود",
    "PAYMENT_REQUEST_MISMATCH",
  );
  const day = date(f, "date", "تاریخ پرداخت");
  check(
    day <= today() && (!original || day >= original.date),
    400,
    "تاریخ تراکنش معتبر نیست",
    "INVALID_PAYMENT_DATE",
  );

  if (requestId && kind !== "repayment") {
    const r = await db.hrRequest.findFirst({
      where: { id: requestId, personId },
      include: {
        loan: { include: { installments: true } },
        advance: true,
        payments: true,
        recoveries: true,
      },
    });
    check(r, 404, "درخواست مرتبط یافت نشد", "REQUEST_NOT_FOUND");
    const limit =
      kind === "loan"
        ? (r.loan?.approvedAmount ?? r.loan?.amount)
        : (r.advance?.approvedAmount ?? r.advance?.amount);
    const paid = r.paid + amount;

    const payrollRecovered = r.recoveries.reduce((s, x) => s + x.amount, 0n);
    const manualRepaid = r.payments
      .filter((x) => x.kind === "repayment")
      .reduce((s, x) => s + x.amount, 0n);
    const totalRecovered = payrollRecovered + manualRepaid;

    check(
      paid >= totalRecovered,
      400,
      "امکان برگشت مبلغی که در فیش حقوقی کسر یا بازپرداخت شده وجود ندارد",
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

    // Server-side advance availability re-check at actual disbursement
    if (kind === "advance" && !original) {
      const payMonth = isoToJalaliMonthKey(day);
      const avail = await calculateAdvanceAvailability(db, p, payMonth, {
        excludeRequestId: requestId,
      });
      const overrideRequested = field(f, "overrideCeiling", true) === "1";
      const overrideReason = field(f, "overrideReason", true);
      if (avail.blockedReason || amount > avail.maxAvailableAdvanceRial) {
        if (!overrideRequested || !overrideReason) {
          throw new HrError(
            400,
            `مبلغ پرداخت مساعده (${formatToman(amount)}) بیش از سقف قابل پرداخت فعلی (${formatToman(avail.maxAvailableAdvanceRial)}) است؛ برای پرداخت استثنایی، دلیل رسمی مدیر الزامی است`,
            "ADVANCE_DISBURSE_OVERRIDE_REQUIRED",
          );
        }
        await db.hrAudit.create({
          data: {
            personId,
            actor,
            action: "pay_advance_override",
            target: requestId,
          },
        });
      }
    }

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

    // For loan disbursements or loan disbursement reversals, synchronize LoanInstallment schedule
    if (kind === "loan" && r.loan) {
      const startInput = field(f, "repaymentStartMonth", true);
      const effectiveStart =
        r.loan.repaymentStartMonth ||
        (startInput ? parseJalaliMonth(startInput) : isoToJalaliMonthKey(day));
      if (!r.loan.repaymentStartMonth && paid > 0n) {
        await db.loanRequest.update({
          where: { id: requestId },
          data: { repaymentStartMonth: effectiveStart },
        });
      }
      await syncLoanInstallments(
        db,
        requestId,
        paid,
        r.loan.installment,
        paid > 0n ? effectiveStart : null,
      );
    }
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
