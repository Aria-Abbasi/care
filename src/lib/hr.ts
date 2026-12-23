import { payroll } from "./hrPayroll";
import { check, field, date, today } from "./hrFields";
export { age } from "./hrFields";
import { workflow } from "./hrWorkflow";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { prisma } from "./prisma";
import type { AuthUser } from "./session";
import type { BankAccount } from "@prisma/client";

function key() {
  const hex = process.env.CARE_BANK_KEY || "";
  check(/^[a-fA-F0-9]{64}$/.test(hex));
  return Buffer.from(hex, "hex");
}
function seal(f: FormData, aad: string) {
  const iban = field(f, "iban").toUpperCase(),
    card = field(f, "card"),
    number = field(f, "number");
  check(
    /^IR\d{24}$/.test(iban) &&
      BigInt(iban.slice(4) + "1827" + iban.slice(2, 4)) % 97n === 1n,
  );
  check(
    /^\d{16}$/.test(card) &&
      !/^(\d)\1+$/.test(card) &&
      [...card].reduce((s, c, i) => {
        const n = +c * (i % 2 ? 1 : 2);
        return s + n - (n > 9 ? 9 : 0);
      }, 0) %
        10 ===
        0,
  );
  check(/^[0-9-]{3,40}$/.test(number));
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([
    cipher.update(JSON.stringify({ iban, card, number })),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
function reveal(a: BankAccount, admin: boolean) {
  const b = Buffer.from(a.sealed, "base64"),
    c = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  c.setAAD(Buffer.from(a.personId + "/" + a.id));
  c.setAuthTag(b.subarray(12, 28));
  const values: Record<string, string> = JSON.parse(
    Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(),
  );
  return {
    id: a.id,
    bank: a.bank,
    details: Object.values(values)
      .map((v) => (admin ? v : "••••" + (v.length > 4 ? v.slice(-4) : "")))
      .join(" / "),
  };
}
export async function profile(u: AuthUser, id: string) {
  const admin = u.role === "ADMIN";
  if (admin && !id) return null;
  const p = await prisma.personnel.findFirst({
    where: admin ? { id } : { userId: u.id, ...(id ? { id } : {}) },
    include: {
      salaries: {
        where: admin ? {} : { id: { in: [] } },
        orderBy: { effective: "desc" },
      },
      payroll: {
        where: admin ? {} : { status: { in: ["FINALIZED", "PAID"] } },
        include: { snapshot: true },
        orderBy: { month: "desc" },
      },
      requests: {
        include: {
          loan: true,
          advance: true,
          leave: true,
          recoveries: { select: { amount: true } },
        },
        orderBy: { submitted: "desc" },
      },
      payments: {
        include: { reversal: { select: { id: true } } },
        orderBy: { created: "desc" },
      },
      accounts: { orderBy: { priority: "desc" } },
      events: { orderBy: { submitted: "desc" } },
      user: { select: { username: true, isActive: true } },
    },
  });
  return p && { ...p, accounts: p.accounts.map((a) => reveal(a, admin)) };
}
export async function change(u: AuthUser, f: FormData) {
  const actor = u.id,
    admin = u.role === "ADMIN",
    action = field(f, "action");
  return prisma.$transaction(async (db) => {
    let personId = field(f, "personId", true),
      target = "";
    check(admin || ["leave", "advance", "loan"].includes(action));
    if (action === "create" || action === "edit") {
      const data = {
        firstName: field(f, "firstName"),
        lastName: field(f, "lastName"),
        birth: date(f, "birth"),
        start: date(f, "start"),
      };
      check(data.birth < data.start && data.birth <= today());
      if (action === "create") {
        const userId = field(f, "userId");
        check(
          await db.user.findFirst({ where: { id: userId, isActive: true } }),
        );
        personId = (await db.personnel.create({ data: { ...data, userId } }))
          .id;
      } else
        await db.personnel.update({
          where: { id: personId, terminated: null },
          data,
        });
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
            data.birth,
          ].join(" "),
        },
      });
    } else {
      const p = await db.personnel.findUniqueOrThrow({
        where: { id: personId },
        include: { user: { select: { isActive: true } } },
      });
      const active = !p.terminated && p.user.isActive;
      if (action === "terminate") {
        const effective = date(f, "effective");
        check(!p.terminated && effective >= p.start && effective <= today());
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
        check(active);
        const priority =
          ((
            await db.bankAccount.aggregate({
              where: { personId },
              _max: { priority: true },
            })
          )._max.priority ?? 0) + 1;
        if (action === "bank") {
          target = randomUUID();
          await db.bankAccount.create({
            data: {
              id: target,
              personId,
              priority,
              bank: field(f, "bank"),
              sealed: seal(f, personId + "/" + target),
            },
          });
        } else {
          target = field(f, "target");
          await db.bankAccount.update({
            where: { id: target, personId },
            data: { priority },
          });
        }
      } else if (
        ["salary", "draft", "refresh", "review", "finalize", "settle"].includes(
          action,
        )
      )
        target = await payroll(db, p, f, action, actor);
      else
        target = await workflow(
          db,
          f,
          action,
          actor,
          personId,
          active,
          p.userId,
        );
    }
    await db.hrAudit.create({
      data: { personId, actor, action, target: target || personId },
    });
    return personId;
  });
}
