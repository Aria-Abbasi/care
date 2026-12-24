import { fixture, assert, db } from "./hrFixture";
import { profile, revealBankAccount, verifyBankKeyReadiness } from "../src/lib/hr";

async function test() {
  const { admin, emp, other, run, personId, data } = await fixture();
  await assert.rejects(run("create", data));
  await assert.rejects(run("create", { ...data, userId: "missing" }));
  // VIEWER accounts are ineligible for personnel profiles
  await assert.rejects(run("create", { ...data, userId: other.id }));
  await assert.rejects(run("edit", data, emp));
  assert.equal(await profile(other, personId), null);
  assert.equal(await profile(other, ""), null);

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
  await assert.rejects(run("bank", { ...bank, number: "---" }));
  await run("bank", bank);
  // Duplicate bank registration must be rejected even with different spacing/Persian digits
  await assert.rejects(
    run("bank", {
      bank: "duplicate",
      number: "۰۱۲۳۴۵۶۷۸۹",
      iban: "IR06-2960-0000-0010-0324-2000-01",
      card: "4111 1111 1111 1111",
    }),
  );

  const a = await db.bankAccount.findFirstOrThrow();
  assert(!a.sealed.includes(bank.card));
  assert(a.fingerprint && a.fingerprint.length === 64);

  // Register a second distinct bank account (valid Iranian IBAN + valid Luhn card)
  await run("bank", {
    bank: "next",
    number: "۱۲۳۴۵",
    iban: "IR820540102680020817909002",
    card: "4242 4242 4242 4242",
  });

  // Non-admin responses MUST contain NO bank data at all
  const empProf = await profile(emp, "");
  assert.equal(empProf?.accounts.length, 0);
  const empJson = JSON.stringify(empProf, (_, v) =>
    typeof v === "bigint" ? String(v) : v,
  );
  assert(!empJson.includes("next"));
  assert(!empJson.includes("4242"));
  assert(!empJson.includes("1111"));

  await run("default", { target: a.id });

  // Default admin profile MUST return masked bank data only (no plaintext!)
  const adminProf = await profile(admin, personId);
  assert.equal(adminProf?.accounts.length, 2);
  assert.equal(adminProf?.accounts[0].id, a.id);
  assert.equal(adminProf?.accounts[0].isDefault, true);
  assert.equal(adminProf?.accounts[1].isDefault, false);
  assert(adminProf?.accounts[0].masked.includes("••••1111"));
  assert(!JSON.stringify(adminProf?.accounts).includes(bank.card));
  assert(!JSON.stringify(adminProf?.accounts).includes(bank.iban));
  assert(adminProf?.events[0].actorName.includes("adminHR"));

  // Explicit authorized reveal returns complete details and writes an audit record without plaintext
  await assert.rejects(revealBankAccount(emp, personId, a.id));
  await assert.rejects(revealBankAccount(other, personId, a.id));
  const revealed = await revealBankAccount(admin, personId, a.id);
  assert.equal(revealed.iban, bank.iban);
  assert.equal(revealed.card, bank.card);
  assert.equal(revealed.number, bank.number);
  const revealAudit = await db.hrAudit.findFirstOrThrow({
    where: { personId, action: "reveal_bank", target: a.id },
  });
  assert.equal(revealAudit.actor, admin.id);
  assert(!JSON.stringify(revealAudit).includes(bank.card));
  assert(!JSON.stringify(revealAudit).includes(bank.iban));

  // Verify banking key readiness & graceful degradation on wrong/missing/conflicting key
  assert.equal((await verifyBankKeyReadiness()).ready, true);
  const savedKey = process.env.CARE_BANK_KEY;
  try {
    process.env.CARE_BANK_KEY = "0".repeat(64);
    assert.equal((await verifyBankKeyReadiness()).ready, false);
    const degradedWrong = await profile(admin, personId);
    assert.equal(degradedWrong?.accounts.length, 2);
    assert.equal(degradedWrong?.accounts[0].bank, "test");
    assert.equal(degradedWrong?.accounts[0].unavailable, true);
    await assert.rejects(revealBankAccount(admin, personId, a.id));

    delete process.env.CARE_BANK_KEY;
    assert.equal((await verifyBankKeyReadiness()).ready, false);
    const degradedMissing = await profile(admin, personId);
    assert.equal(degradedMissing?.accounts.length, 2);
    assert.equal(degradedMissing?.accounts[0].unavailable, true);
    assert.equal((await profile(emp, ""))?.accounts.length, 0);

    // Same key as JWT_SECRET must fail readiness
    process.env.CARE_BANK_KEY = process.env.JWT_SECRET;
    assert.equal((await verifyBankKeyReadiness()).distinctFromJwt, false);
    assert.equal((await verifyBankKeyReadiness()).ready, false);
  } finally {
    process.env.CARE_BANK_KEY = savedKey;
  }

  // Disabling login does NOT terminate employment and still permits admin bank & HR management
  await db.user.update({ where: { id: emp.id }, data: { isActive: false } });
  const disabledProf = await profile(admin, personId);
  assert.equal(disabledProf?.terminated, null);
  assert.equal(disabledProf?.user.isActive, false);
  await run("default", { target: adminProf!.accounts[1].id });

  // Termination recorded with Jalali date
  await run("terminate", { effective: "1403/10/12", explanation: "end" });
  const p = await profile(admin, personId);
  assert.equal(p?.terminated, "2025-01-01");
  assert.equal(p?.accounts.length, 2);
  assert.equal(p?.events.length, 2);
  await assert.rejects(db.user.delete({ where: { id: emp.id } }));
  console.log("Personnel passed");
}
void test();
