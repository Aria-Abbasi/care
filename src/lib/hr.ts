import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  verifyBankKeyReadiness,
  bankFingerprint,
  maskBankAccount,
  parseAndValidateBankInput,
  sealBankPayload,
  unsealBankPayload,
  type MaskedBankAccountView,
  type RevealedBankAccountView,
} from "./hrBank";
import {
  check,
  date,
  field,
  HrError,
  isoToJalaliDisplay,
  periodBounds,
  tehranTodayJalaliMonth,
  today,
} from "./hrFields";
import {
  buildUnifiedLedger,
  outstandingDeductions,
  calculateAdvanceAvailability,
  computeAdvanceStatus,
  computeLoanStatus,
} from "./hrFinance";
import {
  checkIdempotency,
  computePayloadHash,
  extractIdempotencyKey,
  recordIdempotency,
} from "./hrIdempotency";
import { payroll, previewPayroll } from "./hrPayroll";
import {
  computeFinalSettlementSummary,
  recordFinalSettlement,
} from "./hrSettlement";
import { workflow } from "./hrWorkflow";
import { prisma } from "./prisma";
import type { AuthUser } from "./session";

export {
  age,
  formatPeriodLabel,
  formatRial,
  formatToman,
  HrError,
  isoToJalaliDisplay,
} from "./hrFields";
export { verifyBankKeyReadiness } from "./hrBank";
export {
  buildLoanSchedule,
  buildUnifiedLedger,
  outstandingDeductions,
  calculateAdvanceAvailability,
  computeAdvanceStatus,
  computeLoanStatus,
} from "./hrFinance";

export { previewPayroll } from "./hrPayroll";
export { computeFinalSettlementSummary } from "./hrSettlement";

const ELIGIBLE_ROLES = new Set(["ADMIN", "NURSE"]);

function isEligibleRole(role: string): boolean {
  return ELIGIBLE_ROLES.has(role);
}

export async function profile(u: AuthUser, id: string, previewMonth?: string) {
  if (!isEligibleRole(u.role)) return null;
  const admin = u.role === "ADMIN";
  if (admin && !id) return null;

  const p = await prisma.personnel.findFirst({
    where: admin ? { id } : { userId: u.id, ...(id ? { id } : {}) },
    include: {
      salaries: {
        where: admin ? {} : { id: { in: [] } },
        orderBy: { effective: "desc" },
      },
      dailyRates: {
        orderBy: { effective: "desc" },
      },
      adjustments: {
        orderBy: { created: "desc" },
      },
      payroll: {
        where: admin ? {} : { status: { in: ["FINALIZED", "PAID"] } },
        include: { snapshot: true, recoveries: true },
        orderBy: { month: "desc" },
      },
      requests: {
        include: {
          loan: { include: { installments: { orderBy: { seq: "asc" } } } },
          advance: true,
          leave: true,
          payments: true,
          recoveries: true,
        },
        orderBy: { submitted: "desc" },
      },
      payments: {
        include: { reversal: { select: { id: true } } },
        orderBy: { created: "desc" },
      },
      accounts: admin ? { orderBy: { priority: "desc" } } : false,
      events: { orderBy: { submitted: "desc" } },
      settlements: admin ? { orderBy: { created: "desc" } } : false,
      user: { select: { username: true, fullName: true, role: true, isActive: true } },
    },
  });
  if (!p) return null;

  const actorIds = [
    ...new Set([
      ...p.events.map((e) => e.actor),
      ...p.dailyRates.map((r) => r.actor),
      ...p.adjustments.map((a) => a.actor),
      ...(p.settlements || []).map((s) => s.actor),
      ...p.requests.map((r) => r.reviewer).filter((x): x is string => Boolean(x)),
    ]),
  ];
  const actors = actorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, fullName: true, username: true },
      })
    : [];
  const actorNames = Object.fromEntries(
    actors.map((a) => [a.id, `${a.fullName} (${a.username})`]),
  );

  // Non-admin responses MUST contain NO bank data.
  // Default admin profile responses MUST return ONLY masked bank data.
  const accounts: MaskedBankAccountView[] = admin
    ? (p.accounts || []).map((a, idx) => maskBankAccount(a, idx === 0))
    : [];

  const currentMonth = tehranTodayJalaliMonth();
  const { startIso: currentStartIso } = periodBounds(currentMonth);
  const { advanceAvailability, livePreview, settlement } =
    await prisma.$transaction(async (tx) => {
      const advAvail = await calculateAdvanceAvailability(tx, p, currentMonth);
      const preview = admin
        ? await previewPayroll(tx, p, previewMonth || currentMonth)
        : null;
      const settle = admin
        ? await computeFinalSettlementSummary(tx, p, actorNames)
        : null;
      return {
        advanceAvailability: advAvail,
        livePreview: preview,
        settlement: settle,
      };
    });

  const loans = p.requests
    .filter((r) => r.loan)
    .map((r) => computeLoanStatus(r, currentMonth));

  const advances = p.requests
    .filter((r) => r.advance)
    .map((r) => computeAdvanceStatus(r, currentStartIso));

  const ledger = buildUnifiedLedger({
    outstandingDeductionsRial: await outstandingDeductions(prisma, p.id),
    payments: p.payments,
    payroll: p.payroll,
    adjustments: p.adjustments,
    requests: p.requests,
    currentJalaliMonth: currentMonth,
  });

  return {
    ...p,
    currency: "TOMAN" as const,
    storageCurrency: "RIAL" as const,
    accounts,
    advanceAvailability,
    livePreview,
    settlement,
    loans,
    advances,
    ledger,
    dailyRates: p.dailyRates.map((r) => ({
      ...r,
      actorName: actorNames[r.actor] || r.actor,
    })),
    adjustments: p.adjustments.map((a) => ({
      ...a,
      actorName: actorNames[a.actor] || a.actor,
    })),
    events: p.events.map((e) => ({
      ...e,
      actorName: actorNames[e.actor] || e.actor,
    })),
  };
}

/**
 * Deliberate, ADMIN-only action to reveal complete banking details for a single
 * BankAccount. Always writes an HrAudit record without recording plaintext values.
 */
export async function revealBankAccount(
  u: AuthUser,
  personId: string,
  accountId: string,
): Promise<RevealedBankAccountView> {
  check(
    u.role === "ADMIN",
    403,
    "فقط مدیر سامانه مجاز به مشاهده کامل اطلاعات بانکی است",
    "FORBIDDEN",
  );
  check(
    personId && accountId,
    400,
    "شناسه پرسنل و حساب بانکی الزامی است",
    "INVALID_FIELD",
  );

  const account = await prisma.bankAccount.findFirst({
    where: { id: accountId, personId },
  });
  check(account, 404, "حساب بانکی یافت نشد", "BANK_NOT_FOUND");

  const plain = unsealBankPayload(account);

  await prisma.hrAudit.create({
    data: {
      personId,
      actor: u.id,
      action: "reveal_bank",
      target: account.id,
    },
  });

  return {
    id: account.id,
    bank: account.bank,
    iban: plain.iban,
    card: plain.card,
    number: plain.number,
    details: `${plain.iban} / ${plain.card} / ${plain.number}`,
  };
}

export async function change(u: AuthUser, f: FormData): Promise<string> {
  check(
    isEligibleRole(u.role),
    403,
    "دسترسی به بخش منابع انسانی برای این نقش مجاز نیست",
    "FORBIDDEN",
  );
  const actor = u.id;
  const admin = u.role === "ADMIN";
  const action = field(f, "action");
  const idempotencyKey = extractIdempotencyKey(f);
  const payloadHash = idempotencyKey ? computePayloadHash(action, f) : "";

  const SELF_ACTIONS = new Set(["leave", "advance", "loan", "cancel"]);

  try {
    return await prisma.$transaction(async (db) => {
      const replayed = await checkIdempotency(
        db,
        actor,
        action,
        idempotencyKey,
        payloadHash,
      );
      if (replayed) return replayed.personId;

      let personId = field(f, "personId", true);
      let target = "";

      check(
        admin || SELF_ACTIONS.has(action),
        403,
        "اجازه انجام این عملیات را ندارید",
        "FORBIDDEN",
      );

      if (action === "create" || action === "edit") {
        const data = {
          firstName: field(f, "firstName"),
          lastName: field(f, "lastName"),
          birth: date(f, "birth", "تاریخ تولد"),
          start: date(f, "start", "تاریخ شروع همکاری"),
        };
        check(
          data.birth < data.start && data.birth <= today(),
          400,
          "تاریخ تولد باید پیش از شروع همکاری و معتبر باشد",
          "INVALID_EMPLOYMENT_DATES",
        );

        if (action === "create") {
          const userId = field(f, "userId");
          const targetUser = await db.user.findFirst({
            where: {
              id: userId,
              isActive: true,
              role: { in: ["ADMIN", "NURSE"] },
            },
            select: { id: true },
          });
          check(
            targetUser,
            400,
            "فقط کاربران فعال با نقش مدیر یا پرستار مجاز به ثبت پرونده پرسنلی هستند",
            "INELIGIBLE_USER",
          );
          personId = (
            await db.personnel.create({ data: { ...data, userId } })
          ).id;
        } else {
          const existingPerson = await db.personnel.findUnique({
            where: { id: personId },
            select: { id: true, terminated: true },
          });
          check(
            existingPerson,
            404,
            "پرونده پرسنلی یافت نشد",
            "PERSONNEL_NOT_FOUND",
          );
          check(
            !existingPerson.terminated || data.start <= existingPerson.terminated,
            400,
            "تاریخ شروع همکاری نمی‌تواند پس از تاریخ پایان همکاری باشد",
            "INVALID_EMPLOYMENT_DATES",
          );

          const [priorSalary, priorDailyRate, priorLeave, allPayrolls] =
            await Promise.all([
              db.salaryConfig.findFirst({
                where: { personId, effective: { lt: data.start } },
              }),
              db.dailySalaryRate.findFirst({
                where: { personId, effective: { lt: data.start } },
              }),
              db.leaveRequest.findFirst({
                where: {
                  start: { lt: data.start },
                  request: { personId, status: { in: ["PENDING", "APPROVED"] } },
                },
              }),
              db.payrollRecord.findMany({
                where: { personId },
                select: { month: true },
              }),
            ]);
          const hasEarlierPayroll = allPayrolls.some(
            (pr) => periodBounds(pr.month).endIso < data.start,
          );
          check(
            !priorSalary && !priorDailyRate && !priorLeave && !hasEarlierPayroll,
            400,
            "امکان تغییر تاریخ شروع همکاری به بعد از سوابق حقوق، مرخصی یا فیش موجود وجود ندارد",
            "START_DATE_CONFLICT",
          );
          await db.personnel.update({
            where: { id: personId },
            data,
          });
        }

        await db.employmentHistory.create({
          data: {
            actor,
            personId,
            action,
            effective: data.start,
            explanation: [
              data.firstName,
              data.lastName,
              "· تولد",
              isoToJalaliDisplay(data.birth),
            ].join(" "),
          },
        });
      } else {
        // Acquire immediate write lock on this Personnel row inside SQLite transaction
        // so concurrent financial reads (e.g., simultaneous advance requests or finalizations)
        // serialize cleanly instead of reading stale reservation balances.
        if (personId) {
          await db.$executeRaw`UPDATE Personnel SET firstName = firstName WHERE id = ${personId}`;
        }
        const p = await db.personnel.findUnique({
          where: { id: personId },
          include: { user: { select: { isActive: true, role: true } } },
        });
        check(p, 404, "پرونده پرسنلی یافت نشد", "PERSONNEL_NOT_FOUND");
        const canSelfRequest = !p.terminated && p.user.isActive;

        if (action === "terminate") {
          const effective = date(f, "effective", "تاریخ پایان همکاری");
          check(
            !p.terminated && effective >= p.start && effective <= today(),
            400,
            "تاریخ پایان همکاری نامعتبر است یا پرونده قبلاً خاتمه یافته است",
            "INVALID_TERMINATION_DATE",
          );
          const [laterSalary, laterDailyRate, allPayrolls] = await Promise.all([
            db.salaryConfig.findFirst({
              where: { personId, effective: { gt: effective } },
            }),
            db.dailySalaryRate.findFirst({
              where: { personId, effective: { gt: effective } },
            }),
            db.payrollRecord.findMany({
              where: { personId },
              select: { month: true, status: true },
            }),
          ]);
          const hasLaterPayroll = allPayrolls.some(
            (pr) => periodBounds(pr.month).startIso > effective,
          );
          const hasFinalizedCoveringAfterTermination = allPayrolls.some(
            (pr) =>
              (pr.status === "FINALIZED" || pr.status === "PAID") &&
              periodBounds(pr.month).endIso > effective,
          );
          check(
            !laterSalary &&
              !laterDailyRate &&
              !hasLaterPayroll &&
              !hasFinalizedCoveringAfterTermination,
            400,
            "امکان ثبت پایان همکاری پیش از تاریخ نرخ حقوق یا فیش حقوقی ثبت‌شده وجود ندارد",
            "TERMINATION_CONFLICT",
          );
          await db.personnel.update({
            where: { id: personId },
            data: { terminated: effective },
          });
          await db.employmentHistory.create({
            data: {
              actor,
              personId,
              action,
              effective,
              explanation: field(f, "explanation"),
            },
          });
        } else if (action === "bank" || action === "default") {
          const priority =
            ((
              await db.bankAccount.aggregate({
                where: { personId },
                _max: { priority: true },
              })
            )._max.priority ?? 0) + 1;

          if (action === "bank") {
            const plain = parseAndValidateBankInput(f);
            const fp = bankFingerprint(personId, plain);

            check((await verifyBankKeyReadiness(db)).ready, 503,
              "کلید بانکی با حساب‌های موجود سازگار نیست", "BANK_KEY_MISMATCH");
            const existingAccounts = await db.bankAccount.findMany({
              where: { personId },
            });
            for (const ex of existingAccounts) {
              if (ex.fingerprint && ex.fingerprint === fp) {
                throw new HrError(
                  409,
                  "این حساب بانکی قبلاً برای این کارمند ثبت شده است",
                  "DUPLICATE_BANK_ACCOUNT",
                );
              }
              if (!ex.fingerprint) {
                try {
                  const exPlain = unsealBankPayload(ex);
                  if (
                    exPlain.iban === plain.iban ||
                    (exPlain.card === plain.card &&
                      exPlain.number === plain.number)
                  ) {
                    throw new HrError(
                      409,
                      "این حساب بانکی قبلاً برای این کارمند ثبت شده است",
                      "DUPLICATE_BANK_ACCOUNT",
                    );
                  }
                } catch (err) {
                  if (
                    err instanceof HrError &&
                    err.code === "DUPLICATE_BANK_ACCOUNT"
                  ) {
                    throw err;
                  }
                }
              }
            }

            target = randomUUID();
            await db.bankAccount.create({
              data: {
                id: target,
                personId,
                priority,
                bank: field(f, "bank"),
                sealed: sealBankPayload(plain, `${personId}/${target}`),
                fingerprint: fp,
                created: new Date(),
              },
            });
          } else {
            target = field(f, "target");
            await db.bankAccount.update({
              where: { id: target, personId },
              data: { priority },
            });
          }
        } else if (action === "recordSettlement") {
          target = await recordFinalSettlement(db, p, f, actor);
        } else if (
          [
            "dailyRate",
            "salary",
            "draft",
            "deleteDraft",
            "refresh",
            "review",
            "finalize",
            "settle",
          ].includes(action)
        ) {
          target = await payroll(db, p, f, action, actor);
        } else {
          target = await workflow(
            db,
            f,
            action,
            actor,
            p,
            canSelfRequest,
            admin,
          );
        }
      }

      const finalTarget = target || personId;
      await db.hrAudit.create({
        data: { personId, actor, action, target: finalTarget },
      });
      await recordIdempotency(
        db,
        actor,
        action,
        idempotencyKey,
        payloadHash,
        personId,
        finalTarget,
      );
      return personId;
    });
  } catch (err) {
    if (
      idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const existing = await prisma.hrIdempotency.findUnique({
        where: { key: `${actor}:${idempotencyKey}` },
      });
      if (existing) {
        if (existing.action === action && existing.payloadHash === payloadHash) {
          return existing.personId;
        }
        throw new HrError(
          409,
          "این کلید یکتا قبلاً با اطلاعات متفاوت استفاده شده است",
          "IDEMPOTENCY_CONFLICT",
        );
      }
    }
    throw err;
  }
}
