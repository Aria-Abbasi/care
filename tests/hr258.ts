import { fixture, db, assert } from "./hrFixture";
import { GET, POST } from "../src/app/api/hr/route";
import { NextRequest } from "next/server";
import { signToken, type AuthUser } from "../src/lib/session";
async function main() {
  const { admin, emp, other, personId, run, data } = await fixture();
  const origin = "https://care.example.test";
  process.env.CARE_PUBLIC_ORIGIN = origin;
  async function account(role: AuthUser["role"]) {
    const { id, username, fullName } = await db.user.create({
      data: { role, username: role + "B", fullName: role, passwordHash: "!" },
    });
    return { id, username, fullName, role };
  }
  const boss = await account("ADMIN"),
    coworker = await account("NURSE");
  const api = async (
    user: AuthUser,
    fields?: Record<string, string>,
    source = origin,
  ) => {
    const headers = {
      origin: source,
      cookie: "care_token=" + (await signToken(user)),
    };
    const url = origin + "/api/hr?id=" + personId;
    return fields
      ? POST(
          new NextRequest(url, {
            headers,
            method: "POST",
            body: new URLSearchParams({ personId, ...fields }),
          }),
        )
      : GET(new NextRequest(url, { headers }));
  };
  async function race(
    label: string,
    fields: Record<string, string>,
    second = fields,
    a: AuthUser = admin,
    b: AuthUser = boss,
    success = 1,
  ) {
    const results = await Promise.all([api(a, fields), api(b, second)]);
    console.log(
      label,
      results.map((r) => r.status),
    );
    assert.equal(results.filter((r) => r.ok).length, success, label);
  }
  await race("create", { action: "create", ...data, userId: coworker.id });
  const bank = {
    bank: "one",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
  };
  await run("bank", bank);
  await run("bank", {
    bank: "two",
    number: "12345",
    iban: "IR820540102680020817909002",
    card: "4242424242424242",
  });
  const [first, second] = await db.bankAccount.findMany({
    orderBy: { priority: "asc" },
  });
  await race(
    "default",
    { action: "default", target: first.id },
    { action: "default", target: second.id },
    admin,
    boss,
    2,
  );
  for (const [user, status] of [
    [admin, 200],
    [boss, 200],
    [emp, 200],
    [other, 403],
    [coworker, 404],
  ] as const) {
    const res = await api(user);
    assert.equal(res.status, status);
    assert.match(res.headers.get("cache-control") || "", /private, no-store/);
    const body = await res.text();
    assert(
      !body.includes(bank.card) &&
        !body.includes(bank.iban) &&
        !body.includes(first.sealed),
    );
    if (res.ok)
      assert.equal(
        JSON.parse(body).accounts.filter(
          (x: { isDefault: boolean }) => x.isDefault,
        ).length,
        user.role === "ADMIN" ? 1 : 0,
      );
    const reveal = await api(user, { action: "revealBank", target: first.id });
    assert.equal(reveal.status, user.role === "ADMIN" ? 200 : 403);
  }
  assert.equal(
    (
      await api(
        boss,
        { action: "revealBank", target: first.id },
        "https://other.example.test",
      )
    ).status,
    403,
  );
  await run("dailyRate", { effective: "1404/01/01", dailyRate: "2000000" });
  const leave = {
    action: "leave",
    start: "1404/07/01",
    end: "1404/07/03",
    explanation: "leave",
  };
  await race("overlap", leave, { ...leave, start: "1404/07/02" }, emp, emp);
  const request = (await db.hrRequest.findFirstOrThrow()).id;
  await race(
    "review request",
    { action: "approve", target: request },
    { action: "reject", target: request, note: "test" },
  );
  const adv = { action: "advance", amount: "40000000", explanation: "adv" };
  await race("ceiling", adv, adv, emp, emp);
  const loan = {
    action: "loan",
    amount: "3000000",
    installment: "3000000",
    explanation: "loan",
    idempotencyKey: "stable",
  };
  await race("retry", loan, loan, emp, emp, 2);
  assert.equal(await db.loanRequest.count(), 1);
  const target = (await db.loanRequest.findFirstOrThrow()).id;
  await run("approve", { target });
  const pay = {
    action: "pay",
    kind: "loan",
    target,
    amount: "3000000",
    title: "test",
    date: "1404/07/03",
    location: "test",
    reference: "cash",
  };
  await race("disbursement", pay, { ...pay, reference: "cash2" });
  const repay = { ...pay, action: "repay", reference: "credit" };
  await race("repayment", repay, { ...repay, reference: "credit2" });
  const reverse = {
    ...pay,
    action: "reverse",
    reference: "rev",
    target: (
      await db.payment.findFirstOrThrow({ where: { kind: "repayment" } })
    ).id,
  };
  await race("reversal", reverse, { ...reverse, reference: "rev2" });
  await run("draft", { month: "1404-07" });
  const id = (await db.payrollRecord.findFirstOrThrow()).id;
  for (const action of ["review", "finalize", "settle"])
    await race(action, {
      action,
      target: id,
      paidDate: "1404/08/01",
      location: "test",
    });
  assert.equal(await db.recovery.count(), 1);
  assert.equal((await db.recovery.findFirstOrThrow()).amount, 30000000n);
  await db.user.update({ where: { id: emp.id }, data: { isActive: false } });
  assert.equal((await api(emp)).status, 401);
  assert.equal((await api(boss)).status, 200);
  assert.equal(await db.payslipSnapshot.count(), 1);
  console.log("Cookie sessions and concurrent HR requests passed");
}
main().finally(() => db.$disconnect());
