import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";
async function test() {
  const { run, emp, other, personId } = await fixture();
  const leave = { start: "2025-01-01", end: "2025-01-03" };
  await assert.rejects(run("leave", leave, emp));
  await assert.rejects(run("leave", { ...leave, explanation: "test" }, other));
  await run("leave", { ...leave, explanation: "test" }, emp);
  const l = await db.leaveRequest.findFirstOrThrow();
  await run("reject", { target: l.id, note: "no" });
  await assert.rejects(run("approve", { target: l.id }));
  for (const kind of ["advance", "loan"]) {
    await run(kind, { amount: "100", installment: "20" }, emp);
    const r = await db.hrRequest.findFirstOrThrow({
      where: { status: "PENDING" },
    });
    const target = r.id;
    const payment = {
      target,
      amount: "60",
      kind,
      title: "test",
      date: "2025-01-01",
      location: "office",
      reference: kind,
    };
    await assert.rejects(run("pay", payment));
    await assert.rejects(run("approve", { target }, emp));
    await run("approve", { target });
    assert.equal(
      (await db.hrRequest.findUniqueOrThrow({ where: { id: target } })).paid,
      0n,
    );
    await assert.rejects(run("pay", payment, emp));
    const results = await Promise.allSettled([
      run("pay", payment),
      run("pay", { ...payment, reference: kind + "2" }),
    ]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    const first = await db.payment.findFirstOrThrow({
      where: { requestId: target },
    });
    assert.equal(
      (await db.hrRequest.findUniqueOrThrow({ where: { id: target } })).paid,
      60n,
    );
    await assert.rejects(
      run("pay", { ...payment, amount: "40", reference: first.reference }),
    );
    await assert.rejects(run("pay", { ...payment, reference: "over" }));
    await run("pay", { ...payment, amount: "40", reference: kind + "3" });
    assert.equal(
      (await db.hrRequest.findUniqueOrThrow({ where: { id: target } })).status,
      "PAID",
    );
    await run("reverse", {
      ...payment,
      target: first.id,
      reference: kind + "4",
    });
    assert.equal(
      (await db.hrRequest.findUniqueOrThrow({ where: { id: target } })).paid,
      40n,
    );
  }
  assert.equal((await profile(emp, personId))?.payments.length, 6);
  assert.equal(await profile(other, personId), null);
  console.log("Requests passed");
}
void test();
