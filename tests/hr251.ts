import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";

async function test() {
  const { run, emp, other, personId } = await fixture();
  // Set daily rate so employee has valid projected salary for advance requests
  await run("dailyRate", { effective: "1403/01/01", dailyRate: "100,000" });
  const leave = { start: "1404/01/10", end: "1404/01/12" }; // 2025-03-30 .. 2025-04-01
  await assert.rejects(run("leave", leave, emp)); // missing explanation
  await assert.rejects(
    run(
      "leave",
      { start: "1397/10/11", end: "1397/10/12", explanation: "pre-hire" },
      emp,
    ),
  );
  await assert.rejects(run("leave", { ...leave, explanation: "test" }, other));
  await run("leave", { ...leave, explanation: "test" }, emp);

  // Overlapping leave must be rejected while pending or approved
  await assert.rejects(
    run(
      "leave",
      { start: "1404/01/11", end: "1404/01/14", explanation: "overlap" },
      emp,
    ),
  );
  const l = await db.leaveRequest.findFirstOrThrow();
  assert.equal(l.start, "2025-03-30");
  assert.equal(l.end, "2025-04-01");
  await assert.rejects(run("reject", { target: l.id })); // missing rejection note
  await run("reject", { target: l.id, note: "no" });
  const rejectedReq = await db.hrRequest.findUniqueOrThrow({ where: { id: l.id } });
  assert(rejectedReq.reviewedAt instanceof Date);
  await assert.rejects(run("approve", { target: l.id }));

  // After rejection, same dates may be requested again, then approved, then overlap blocked
  await run("leave", { ...leave, explanation: "retry" }, emp);
  const l2 = await db.hrRequest.findFirstOrThrow({
    where: { status: "PENDING" },
  });
  await run("approve", { target: l2.id });
  await assert.rejects(
    run(
      "leave",
      { start: "1404/01/12", end: "1404/01/13", explanation: "overlap2" },
      emp,
    ),
  );

  // Monetary inputs are in TOMAN and stored in integer Rials (* 10n)
  for (const kind of ["advance", "loan"]) {
    await assert.rejects(run(kind, { amount: "100", installment: "20" }, emp));
    await run(
      kind,
      { amount: "۱۰۰", installment: "۲۰", explanation: "need" },
      emp,
    );
    const r = await db.hrRequest.findFirstOrThrow({
      where: { status: "PENDING" },
      include: { advance: true, loan: true },
    });
    assert.equal(kind === "advance" ? r.advance?.amount : r.loan?.amount, 1000n);
    if (kind === "loan") assert.equal(r.loan?.installment, 200n);

    const target = r.id;
    const payment = {
      target,
      amount: "60", // 60 toman = 600 rials
      kind,
      title: "test",
      date: "1404/01/15",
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
    assert.equal(first.amount, 600n);
    assert.equal(
      (await db.hrRequest.findUniqueOrThrow({ where: { id: target } })).paid,
      600n,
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
      400n,
    );
  }
  assert.equal((await profile(emp, personId))?.payments.length, 6);
  assert.equal(await profile(other, personId), null);
  console.log("Requests passed");
}
void test();
