import { fixture, assert, db } from "./hrFixture";
import { profile } from "../src/lib/hr";
async function test() {
  const { admin, emp, other, run, personId, data } = await fixture();
  await assert.rejects(run("create", data));
  await assert.rejects(run("create", { ...data, userId: "missing" }));
  await assert.rejects(run("edit", data, emp));
  assert.equal(await profile(other, personId), null);
  const bank = {
    bank: "test",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
  };
  await assert.rejects(
    run("bank", { ...bank, iban: "IR00" + bank.iban.slice(4) }),
  );
  await assert.rejects(run("bank", { ...bank, card: "4111111111111112" }));
  await run("bank", bank);
  const a = await db.bankAccount.findFirstOrThrow();
  assert(!a.sealed.includes(bank.card));
  await run("bank", { ...bank, bank: "next" });
  assert.equal((await profile(emp, ""))?.accounts[0].bank, "next");
  await run("default", { target: a.id });
  assert(
    (await profile(admin, personId))?.accounts[0].details.includes(bank.card),
  );
  assert(!(await profile(emp, ""))?.accounts[0].details.includes(bank.card));
  await run("terminate", { effective: "2024-01-01", explanation: "end" });
  await db.user.update({ where: { id: emp.id }, data: { isActive: false } });
  const p = await profile(admin, personId);
  assert.equal(p?.accounts.length, 2);
  assert.equal(p?.events.length, 2);
  await assert.rejects(db.user.delete({ where: { id: emp.id } }));
  console.log("Personnel passed");
}
void test();
