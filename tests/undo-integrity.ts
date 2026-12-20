import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { POST as restock } from "../src/app/api/nurse/medications/restock/route";
import { POST as complete } from "../src/app/api/nurse/tasks/complete/route";
import { POST as logVital } from "../src/app/api/nurse/vitals/route";
import { PUT as editLog } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as undoTask } from "../src/app/api/nurse/tasks/undo/route";
import { POST as timerAction } from "../src/app/api/nurse/dvt-timer/route";
import { GET as timeline } from "../src/app/api/nurse/timeline/route";
import { GET as analytics } from "../src/app/api/admin/analytics/route";
import { buildDvtSummary } from "../src/lib/dvt";

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/care-tests.") && realpathSync(url.slice(5)).startsWith("/tmp/care-tests."));

  const makeUser = async (role: "ADMIN" | "NURSE" | "VIEWER", fullName: string) => {
    const user = await prisma.user.create({
      data: { username: crypto.randomUUID(), fullName, role, passwordHash: "unused" },
    });
    const token = await signToken({ ...user, role }, user.updatedAt);
    return { user, token };
  };

  const admin = await makeUser("ADMIN", "مدیر آزمایشی");
  const nurseA = await makeUser("NURSE", "پرستار الف");
  const nurseB = await makeUser("NURSE", "پرستار ب");
  const viewer = await makeUser("VIEWER", "مشاهده‌گر");

  const req = (token: string | null, method: string, body?: unknown, path = "/api/test") => {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `care_token=${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    return new NextRequest(`http://localhost${path}`, {
      method,
      headers,
      body: typeof body === "string" ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  // ==================== A. Medication purchase Undo ====================
  const medA = await prisma.medication.create({ data: { nameFa: "داروی خرید ۲۰", stockCount: 20 } });
  const getStock = async (id: string) => (await prisma.medication.findUniqueOrThrow({ where: { id } })).stockCount;

  // Malformed JSON on restock returns 400
  assert.equal((await restock(req(nurseA.token, "POST", "{bad-json"))).status, 400);

  const requestKey=crypto.randomUUID();
  const purchase=(amount:unknown)=>{
    const request=req(nurseA.token,"POST",{medicationId:medA.id,amount,pharmacy:"داروخانه تست",notes:"نسخه جدید"});
    request.headers.set("Idempotency-Key",requestKey);
    return restock(request);
  };
  assert.equal((await purchase(true)).status,400);
  const buyRes=await purchase(12);
  assert.equal((await (await purchase(12)).json()).replayed,true);
  assert.equal((await purchase(13)).status,409);
  assert.equal(buyRes.status, 200);
  const bought = await buyRes.json();
  assert.equal(await getStock(medA.id), 32);
  assert.ok(bought.taskLog.restockHistoryId);
  assert.equal(bought.taskLog.stockDeducted, false);

  // Active purchase appears in analytics
  const beforeAnalytics = await (await analytics(req(admin.token, "GET", undefined, "/api/admin/analytics?range=today"))).json();
  assert(beforeAnalytics.medicationPurchases.some((p: { id: string }) => p.id === bought.taskLog.restockHistoryId));

  // Edit purchase notes before undo — must still reverse exact 12 from history
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: bought.taskLog.id, notes: "یادداشت اصلاحی ۵ عدد" }))).status, 200);
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: bought.taskLog.id, valueNum: 5 }))).status, 409);

  // Authorization checks on purchase undo
  assert.equal((await undoTask(req(null, "POST", { taskLogId: bought.taskLog.id }))).status, 401);
  assert.equal((await undoTask(req(viewer.token, "POST", { taskLogId: bought.taskLog.id }))).status, 403);
  assert.equal((await undoTask(req(nurseB.token, "POST", { taskLogId: bought.taskLog.id }))).status, 403);
  assert.equal(await getStock(medA.id), 32);

  // Concurrent Undo of purchase: exactly one succeeds, stock returns to 20
  const race = await Promise.all([
    undoTask(req(nurseA.token, "POST", { taskLogId: bought.taskLog.id })),
    undoTask(req(admin.token, "POST", { taskLogId: bought.taskLog.id })),
  ]);
  const raceStatuses = race.map(r => r.status).sort();
  assert.equal(raceStatuses[0], 200, "exactly one concurrent purchase undo succeeds");
  assert([404, 409].includes(raceStatuses[1]), `second concurrent purchase undo rejected cleanly (got ${raceStatuses[1]})`);
  assert.equal(await getStock(medA.id), 20);

  // Original purchase metadata + reversal preserved in audit history
  const hist = await prisma.medicationHistory.findUniqueOrThrow({ where: { id: bought.taskLog.restockHistoryId } });
  assert.equal(hist.actionType, "RESTOCK_CANCELLED");
  const histDetails = JSON.parse(hist.detailsJson!);
  assert.equal(histDetails.amount, 12);
  assert.equal(histDetails.originalActionType, "RESTOCKED");
  assert.ok(histDetails.originalDescription.includes("۱۲"));
  assert.equal(histDetails.pharmacy, "داروخانه تست");
  assert.equal(histDetails.notes, "نسخه جدید");
  assert.ok(histDetails.cancelledAt);
  assert.ok(histDetails.cancelledById);
  assert.ok(histDetails.cancelledByName);
  assert.equal(histDetails.taskLogId, bought.taskLog.id);

  // Reversed purchase no longer listed as active purchase in analytics
  const afterAnalytics = await (await analytics(req(admin.token, "GET", undefined, "/api/admin/analytics?range=today"))).json();
  assert(!afterAnalytics.medicationPurchases.some((p: { id: string }) => p.id === bought.taskLog.restockHistoryId));

  // Repeated undo returns 404 without altering stock
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: bought.taskLog.id }))).status, 404);
  assert.equal(await getStock(medA.id), 20);

  // Insufficient stock rejects atomically without deleting TaskLog or mutating history
  const buy2 = await (await restock(req(nurseA.token, "POST", { medicationId: medA.id, amount: 12 }))).json();
  await prisma.medication.update({ where: { id: medA.id }, data: { stockCount: 5 } });
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: buy2.taskLog.id }))).status, 409);
  assert.equal(await getStock(medA.id), 5);
  assert.ok(await prisma.taskLog.findUnique({ where: { id: buy2.taskLog.id } }));
  assert.equal((await prisma.medicationHistory.findUniqueOrThrow({ where: { id: buy2.taskLog.restockHistoryId } })).actionType, "RESTOCKED");

  // Legacy unlinked purchases never guess quantity and never increment stock
  for (const [taskTitle, notes] of [
    ["خرید داروی قدیمی", null],
    ["[موردی] خرید داروی قدیمی", null],
    ["ثبت داروخانه", "خرید و شارژ موجودی دارو به میزان ۱۰ عدد"],
  ] as const) {
    const legacy = await prisma.taskLog.create({
      data: { nurseId: nurseA.user.id, medicationId: medA.id, taskTitle, notes, stockDeducted: null },
    });
    assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: legacy.id }))).status, 409);
    assert.equal(await getStock(medA.id), 5);
  }

  // Tampered restock link rejected without stock mutation
  const badHist = await prisma.medicationHistory.create({
    data: {
      medicationId: medA.id, medicationName: "تست", actionType: "RESTOCKED",
      description: "تست", detailsJson: JSON.stringify({ source: "NURSE_PURCHASE_TASK", amount: -3 }),
    },
  });
  const badTask = await prisma.taskLog.create({
    data: { nurseId: nurseA.user.id, medicationId: medA.id, taskTitle: "خرید", stockDeducted: false, restockHistoryId: badHist.id },
  });
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: badTask.id }))).status, 409);
  assert.equal(await getStock(medA.id), 5);

  // ==================== B. Medication consumption Undo ====================
  const medB1 = await prisma.medication.create({ data: { nameFa: "داروی اصلی", stockCount: 20 } });
  const medB2 = await prisma.medication.create({ data: { nameFa: "داروی جدید", stockCount: 50 } });
  const rxB = await prisma.prescription.create({ data: { medicationId: medB1.id } });
  const schedB = await prisma.schedule.create({
    data: { itemType: "medication", title: "داروی اصلی", targetTime: "08:00", category: "medication", medicationId: medB1.id, prescriptionId: rxB.id },
  });
  const compRes = await complete(req(nurseA.token, "POST", {
    scheduleId: schedB.id, taskTitle: "داروی اصلی", occurrenceTime: "08:00", notes: "دوز صبح",
  }));
  assert.equal(compRes.status, 200);
  const { log: medLog } = await compRes.json();
  assert.equal(await getStock(medB1.id), 19);

  // Reassign schedule to a different medication and edit the log description
  await prisma.schedule.update({ where: { id: schedB.id }, data: { medicationId: medB2.id } });
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: medLog.id, notes: "دوز صبح با آب" }))).status, 200);

  // Concurrent Undo restores ONLY original medB1 exactly once (19 -> 20), leaves medB2 untouched (50)
  const medRace = await Promise.all([
    undoTask(req(nurseA.token, "POST", { taskLogId: medLog.id })),
    undoTask(req(admin.token, "POST", { taskLogId: medLog.id })),
  ]);
  const medRaceStatuses = medRace.map(r => r.status).sort();
  assert.equal(medRaceStatuses[0], 200);
  assert([404, 409].includes(medRaceStatuses[1]));
  assert.equal(await getStock(medB1.id), 20);
  assert.equal(await getStock(medB2.id), 50);

  // ==================== C, D, E. Vitals, bowel, laxative, ad-hoc, scheduled ====================
  // Unrelated records that MUST remain untouched
  const keepWater = await (await logVital(req(nurseA.token, "POST", { type: "water_intake", valueNum: 250 }))).json();
  const keepBowel = await (await logVital(req(nurseA.token, "POST", { type: "bowel_movement", bowelGrade: "normal", extraData: { notes: "سالم بماند" } }))).json();
  const keepNote = await prisma.clinicalNote.create({ data: { nurseId: nurseA.user.id, category: "general", noteText: "یادداشت مستقل" } });

  // Water intake: create -> edit -> undo -> verify timeline recomputed
  const water = await (await logVital(req(nurseA.token, "POST", { type: "water_intake", valueNum: 300 }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: water.taskLog.id, valueNum: -10 }))).status, 400);
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: water.taskLog.id, valueNum: 400, notes: "دو لیوان" }))).status, 200);
  let tl = await (await timeline(req(nurseA.token, "GET"))).json();
  assert.equal(tl.stats.waterToday, 650);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: water.taskLog.id }))).status, 200);
  tl = await (await timeline(req(nurseA.token, "GET"))).json();
  assert.equal(tl.stats.waterToday, 250);

  // Urine output: create -> edit -> undo
  const urine = await (await logVital(req(nurseA.token, "POST", { type: "urine_output", valueNum: 150, extraData: { color: "روشن" } }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: urine.taskLog.id, valueNum: 220, notes: "طبیعی" }))).status, 200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: urine.taskLog.id }))).status, 200);
  assert.equal(await prisma.vitalLog.findUnique({ where: { id: urine.vital.id } }), null);

  // Blood pressure: create -> reject invalid edit -> valid edit -> undo
  const bp = await (await logVital(req(nurseA.token, "POST", { type: "blood_pressure", systolic: 120, diastolic: 80 }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: bp.taskLog.id, systolic: 80, diastolic: 120 }))).status, 400);
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: bp.taskLog.id, systolic: 130, diastolic: 85, notes: "نشسته" }))).status, 200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: bp.taskLog.id }))).status, 200);
  assert.equal(await prisma.vitalLog.findUnique({ where: { id: bp.vital.id } }), null);

  // Blood glucose: create -> edit -> undo
  const sugar = await (await logVital(req(nurseA.token, "POST", { type: "blood_sugar", valueNum: 110, mealTag: "fasting" }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: sugar.taskLog.id, valueNum: 145, notes: "ناشتا" }))).status, 200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: sugar.taskLog.id }))).status, 200);
  assert.equal(await prisma.vitalLog.findUnique({ where: { id: sugar.vital.id } }), null);

  // Laxative + bowel: create -> edit description -> undo -> unrelated bowel preserved in report
  const lax = await (await logVital(req(nurseA.token, "POST", { type: "laxative", laxativeGiven: "پلی‌اتیلن", extraData: { notes: "توضیح اولیه" } }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: lax.taskLog.id, notes: "توضیح ویرایش‌شده" }))).status, 200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: lax.taskLog.id }))).status, 200);
  const reportAfter = await (await analytics(req(admin.token, "GET", undefined, "/api/admin/analytics?range=today"))).json();
  assert(!reportAfter.bowelTimeline.some((b: { id: string }) => b.id === lax.vital.id));
  assert(reportAfter.bowelTimeline.some((b: { id: string }) => b.id === keepBowel.vital.id));

  // Ad-hoc activity with note: create -> edit -> undo deletes linked note, keeps unrelated note
  const adhoc = await (await complete(req(nurseA.token, "POST", { taskTitle: "تغییر پوزیشن", isAdHoc: true, notes: "قبلی" }))).json();
  assert.equal((await editLog(req(nurseA.token, "PUT", { taskLogId: adhoc.log.id, notes: "بعدی" }))).status, 200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: adhoc.log.id }))).status, 200);
  assert.equal(await prisma.clinicalNote.count({ where: { taskLogId: adhoc.log.id } }), 0);
  assert.ok(await prisma.clinicalNote.findUnique({ where: { id: keepNote.id } }));
  assert.ok(await prisma.vitalLog.findUnique({ where: { id: keepWater.vital.id } }));

  // ==================== F. DVT Undo vs Cancel vs Standalone Photo ====================
  const photo1 = await prisma.clinicalNote.create({
    data: { nurseId: nurseA.user.id, category: "dvt_leg", legSide: "left", noteText: "عکس قبل شروع", photoUrl: "/api/photos/u1.jpg" },
  });
  const start1 = await (await timerAction(req(nurseA.token, "POST", {
    action: "START", legSide: "left", photoNoteId: photo1.id, taskTitle: "DVT پای چپ",
  }))).json();
  const stop1 = await (await timerAction(req(nurseA.token, "POST", { action: "STOP", timerId: start1.timer.id }))).json();
  const correction={taskLogId: stop1.taskLog.id,valueNum:600,notes:"ویرایش جلسه"};
  const proposed=await editLog(req(nurseA.token,"PUT",correction));
  assert.equal(proposed.status,409);
  assert.equal((await editLog(req(nurseA.token,"PUT",{...correction,confirmStart:(await proposed.json()).confirmStart}))).status,200);
  assert.equal((await undoTask(req(nurseA.token, "POST", { taskLogId: stop1.taskLog.id }))).status, 200);
  const undoneSession = await prisma.dvtSession.findUniqueOrThrow({ where: { timerId: start1.timer.id } });
  assert.equal(undoneSession.status, "UNDONE");
  assert.equal(undoneSession.taskLogId, null);
  assert.equal(undoneSession.vitalLogId, null);
  const editHist = JSON.parse(undoneSession.editHistoryJson!);
  assert.equal(editHist.length, 1);
  assert.equal(editHist[0].newDurationSeconds, 600);
  assert.match(editHist[0].newNotes, /ویرایش جلسه/);
  const keptPhoto1 = await prisma.clinicalNote.findUniqueOrThrow({ where: { id: photo1.id } });
  assert.equal(keptPhoto1.deletedAt, null);
  assert.equal(keptPhoto1.taskLogId, null);
  assert.equal(keptPhoto1.timerId, start1.timer.id);

  // Cancel a second session (distinct from UNDONE)
  const photo2 = await prisma.clinicalNote.create({
    data: { nurseId: nurseA.user.id, category: "dvt_leg", legSide: "right", noteText: "عکس پای راست", photoUrl: "/api/photos/u2.jpg" },
  });
  const start2 = await (await timerAction(req(nurseA.token, "POST", {
    action: "START", legSide: "right", photoNoteId: photo2.id, taskTitle: "DVT پای راست",
  }))).json();
  assert.equal((await timerAction(req(nurseA.token, "POST", {
    action: "CANCEL", timerId: start2.timer.id, cancelReason: "شروع اشتباه",
  }))).status, 200);
  const cancelledSession = await prisma.dvtSession.findUniqueOrThrow({ where: { timerId: start2.timer.id } });
  assert.equal(cancelledSession.status, "CANCELLED");

  // Standalone photo with no session must NEVER be counted as a completed session
  await prisma.clinicalNote.create({
    data: { nurseId: nurseA.user.id, category: "dvt_leg", legSide: "left", noteText: "عکس مستقل", photoUrl: "/api/photos/orphan.jpg" },
  });
  const dvtSummary = await buildDvtSummary({ range: "today" });
  assert.equal(dvtSummary.combined.count, 0, "UNDONE, CANCELLED, and PHOTO_ONLY must not count as completed sessions");
  assert.equal(dvtSummary.undoneCount, 1);
  assert.equal(dvtSummary.cancelledCount, 1);
  assert.equal(dvtSummary.photoOnlyCount, 1);

  console.log("Undo integrity regression suite passed (purchase, consumption, edit-then-undo, concurrency, DVT, photos)");
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => prisma.$disconnect());
