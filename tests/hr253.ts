import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";
import {
  addJalaliMonths,
  formatToman,
  jalaliMonthInfo,
  parseHrDate,
  parseTomanToRial,
  rialToTomanExact,
} from "../src/lib/hrFields";

async function test() {
  // 1. Monetary representation: exact BigInt Toman <-> Rial, zero float, historical Rial precision
  assert.equal(parseTomanToRial("2,000,000"), 20_000_000n);
  assert.equal(parseTomanToRial("۲٬۰۰۰٬۰۰۰"), 20_000_000n);
  assert.equal(parseTomanToRial("٢٠٠٠٠٠٠"), 20_000_000n);
  assert.throws(() => parseTomanToRial("12.5"));
  assert.throws(() => parseTomanToRial("0"));
  assert.equal(parseTomanToRial("0", { allowZero: true }), 0n);

  const exactBig = rialToTomanExact(9007199254740993n);
  assert.equal(exactBig.toman, 900719925474099n);
  assert.equal(exactBig.remainderRial, 3n);
  assert.equal(
    formatToman(9007199254740993n),
    "۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹ تومان و ۳ ریال",
  );
  assert.equal(formatToman(20_000_000n), "۲٬۰۰۰٬۰۰۰ تومان");
  assert.equal(formatToman(-15_000_000n), "−۱٬۵۰۰٬۰۰۰ تومان");

  // 2. Jalali calendar exactness: 29, 30, 31 days, leap years, year transitions
  assert.equal(jalaliMonthInfo("1404-01").daysInMonth, 31); // Farvardin
  assert.equal(jalaliMonthInfo("1404-06").daysInMonth, 31); // Shahrivar
  assert.equal(jalaliMonthInfo("1404-07").daysInMonth, 30); // Mehr
  assert.equal(jalaliMonthInfo("1404-11").daysInMonth, 30); // Bahman
  assert.equal(jalaliMonthInfo("1402-12").daysInMonth, 29); // Non-leap Esfand
  assert.equal(jalaliMonthInfo("1403-12").daysInMonth, 30); // Leap Esfand
  assert.equal(jalaliMonthInfo("1404-12").daysInMonth, 29); // Non-leap Esfand
  assert.equal(jalaliMonthInfo("1408-12").daysInMonth, 30); // Leap Esfand
  assert.equal(addJalaliMonths("1403-12", 1), "1404-01");
  assert.equal(addJalaliMonths("1404-01", -1), "1403-12");

  // Invalid Jalali dates must fail strictly
  assert.throws(() => parseHrDate("1404/12/30")); // 1404 is not a leap year
  assert.throws(() => parseHrDate("1404/07/31")); // Mehr has 30 days
  assert.equal(parseHrDate("1403/12/30"), "2025-03-20"); // 1403 is leap

  // 3. Cross-month leave, mid-month employment start/end, 29 vs 30-day Esfand, zero payable days
  const { run, emp, personId, admin } = await fixture();

  // Create a second nurse who starts mid-month in Esfand 1403 (leap 30-day month)
  const nurse2 = await db.user.create({
    data: { username: "nurse2", fullName: "پرستار دوم", passwordHash: "!", role: "NURSE" },
  });
  // Idempotent personnel creation: identical retry succeeds & returns same person, conflict throws 409
  const createKey = "idem-create-nurse2";
  const createPayload = {
    userId: nurse2.id,
    firstName: "سارا",
    lastName: "احمدی",
    birth: "1370/05/10",
    start: "1403/12/16", // 15 eligible days in 30-day Esfand 1403 (16..30 inclusive!)
    idempotencyKey: createKey,
  };
  const p2Id = await run("create", createPayload);
  const p2Retry = await run("create", createPayload);
  assert.equal(p2Retry, p2Id);
  await assert.rejects(
    run("create", { ...createPayload, firstName: "متفاوت" }),
    (err: unknown) => (err as { status?: number })?.status === 409,
  );

  // Set daily rate = 1,000,000 toman/day for nurse2
  await run("dailyRate", {
    personId: p2Id,
    effective: "1403/12/16",
    dailyRate: "1,000,000",
  });
  await run("draft", { personId: p2Id, month: "1403-12" });
  const p2Esfand = await db.payrollRecord.findFirstOrThrow({
    where: { personId: p2Id, month: "1403-12" },
  });
  assert.equal(p2Esfand.payableDays, 15);
  assert.equal(p2Esfand.gross, 150_000_000n); // 15M toman = 150M rials

  // For main employee: rate = 2,000,000 toman/day from 1403/12/01
  await run("dailyRate", { effective: "1403/12/01", dailyRate: "2,000,000" });

  // Cross-month approved leave: 1403/12/28 to 1404/01/03 (3 days in Esfand 1403 [28,29,30], 3 days in Farvardin 1404 [1,2,3])
  const leaveKey = "idem-leave-cross";
  const leavePayload = {
    start: "1403/12/28",
    end: "1404/01/03",
    explanation: "مرخصی نوروزی",
    idempotencyKey: leaveKey,
  };
  await run("leave", leavePayload, emp);
  await run("leave", leavePayload, emp); // identical retry is idempotent!
  await assert.rejects(
    run("leave", { ...leavePayload, explanation: "توضیح دیگر" }, emp),
    (err: unknown) => (err as { status?: number })?.status === 409,
  );
  const crossLeave = await db.hrRequest.findFirstOrThrow({
    where: { personId, status: "PENDING" },
  });
  await run("approve", { target: crossLeave.id });

  // Pending & rejected leave in 1403-12 MUST NOT reduce payable days
  await run(
    "leave",
    { start: "1403/12/05", end: "1403/12/06", explanation: "در انتظار" },
    emp,
  );
  await run(
    "leave",
    { start: "1403/12/10", end: "1403/12/11", explanation: "رد خواهد شد" },
    emp,
  );
  const rejLeave = await db.hrRequest.findFirstOrThrow({
    where: { personId, explanation: "رد خواهد شد" },
  });
  await run("reject", { target: rejLeave.id, note: "نیاز به حضور در شیفت" });

  // Draft 1403-12 (30-day leap Esfand, 3 approved leave days -> 27 payable days)
  await run("draft", { month: "1403-12" });
  const esfandRec = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: "1403-12" },
  });
  assert.equal(esfandRec.payableDays, 27);
  assert.equal(esfandRec.leaveDays, 3);
  assert.equal(esfandRec.gross, 540_000_000n); // 27 * 2M toman = 540M rials

  // Draft 1404-01 (31-day Farvardin, 3 approved leave days -> 28 payable days)
  await run("draft", { month: "1404-01" });
  const farvardinRec = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: "1404-01" },
  });
  assert.equal(farvardinRec.payableDays, 28);
  assert.equal(farvardinRec.leaveDays, 3);
  assert.equal(farvardinRec.gross, 560_000_000n);

  // Zero payable days test: full 29-day Esfand 1404 covered by approved leave!
  await run(
    "leave",
    { start: "1404/12/01", end: "1404/12/29", explanation: "مرخصی کل ماه" },
    emp,
  );
  const fullMonthLeave = await db.hrRequest.findFirstOrThrow({
    where: { personId, explanation: "مرخصی کل ماه" },
  });
  await run("approve", { target: fullMonthLeave.id });
  await run("draft", { month: "1404-12" });
  const zeroRec = await db.payrollRecord.findFirstOrThrow({
    where: { personId, month: "1404-12" },
  });
  assert.equal(zeroRec.payableDays, 0);
  assert.equal(zeroRec.leaveDays, 29);
  assert.equal(zeroRec.gross, 0n);
  assert.equal(zeroRec.net, 0n);
  await run("review", { target: zeroRec.id });

  // Idempotent finalization & settlement even after disabling user login!
  await db.user.update({ where: { id: emp.id }, data: { isActive: false } });
  const finPayload = { target: zeroRec.id, idempotencyKey: "idem-fin-zero" };
  await run("finalize", finPayload);
  await run("finalize", finPayload); // identical retry succeeds!
  const settlePayload = {
    target: zeroRec.id,
    paidDate: "1405/01/05",
    idempotencyKey: "idem-settle-zero",
  };
  await run("settle", settlePayload);
  await run("settle", settlePayload); // identical retry succeeds!
  const settledZero = await db.payrollRecord.findUniqueOrThrow({
    where: { id: zeroRec.id },
  });
  assert.equal(settledZero.status, "PAID");

  // Re-enable user login to test legitimate separate identical requests with distinct idempotency keys
  await db.user.update({ where: { id: emp.id }, data: { isActive: true } });
  await run(
    "advance",
    { amount: "500,000", explanation: "هزینه درمان", idempotencyKey: "adv-1" },
    emp,
  );
  await run(
    "advance",
    { amount: "500,000", explanation: "هزینه درمان", idempotencyKey: "adv-2" },
    emp,
  );
  const advCount = await db.advanceRequest.count();
  assert.equal(advCount, 2, "Separate identical requests with fresh keys must succeed");

  // Idempotent bank registration & payment & reversal
  const bankPayload = {
    bank: "ملی",
    number: "987654321",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
    idempotencyKey: "idem-bank-1",
  };
  await run("bank", bankPayload);
  await run("bank", bankPayload); // identical retry returns existing outcome!
  assert.equal(await db.bankAccount.count({ where: { personId } }), 1);

  const bonusPay = {
    kind: "bonus",
    amount: "1,000,000",
    date: "1404/02/01",
    title: "پاداش عملکرد",
    location: "بانک",
    reference: "BON-253-1",
    idempotencyKey: "idem-pay-1",
  };
  await run("pay", bonusPay);
  await run("pay", bonusPay);
  const bonusRow = await db.payment.findUniqueOrThrow({ where: { reference: "BON-253-1" } });
  const revPayload = {
    target: bonusRow.id,
    date: "1404/02/02",
    title: "اصلاح پاداش",
    location: "بانک",
    reference: "REV-253-1",
    idempotencyKey: "idem-rev-1",
  };
  await run("reverse", revPayload);
  await run("reverse", revPayload);
  assert.equal(await db.payment.count({ where: { reversalOf: bonusRow.id } }), 1);

  const adminView = await profile(admin, personId);
  assert(adminView && adminView.payroll.some((x) => x.month === "1404-12" && x.status === "PAID"));
  console.log("v2.5.3 core regression passed");
}
void test();
