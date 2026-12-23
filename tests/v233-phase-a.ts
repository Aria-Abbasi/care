import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { POST as postNote } from "../src/app/api/nurse/notes/route";
import { POST as completeTask } from "../src/app/api/nurse/tasks/complete/route";
import { POST as undoTask } from "../src/app/api/nurse/tasks/undo/route";
import { POST as nurseRestock } from "../src/app/api/nurse/medications/restock/route";
import { POST as createRx } from "../src/app/api/admin/medications/activity/route";
import { GET as getMeds, POST as createMed, PUT as putMed, DELETE as deleteMed } from "../src/app/api/admin/medications/route";
import { POST as stopMed } from "../src/app/api/admin/medications/stop/route";
import { POST as reactivateMed } from "../src/app/api/admin/medications/reactivate/route";
import { POST as postSchedule, PATCH as patchSchedule } from "../src/app/api/admin/schedules/route";
import { GET as getAnalytics } from "../src/app/api/admin/analytics/route";

let passed = 0;
function check(cond: unknown, label: string) {
  assert(cond, label);
  passed += 1;
}

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(
    url.startsWith("file:/tmp/care-tests.") &&
      realpathSync(url.slice(5)).startsWith("/tmp/care-tests."),
    "Tests must run against an isolated temporary database in /tmp/care-tests.*"
  );

  const makeUser = async (role: "ADMIN" | "NURSE" | "VIEWER", fullName: string) => {
    const user = await prisma.user.create({
      data: { username: crypto.randomUUID(), fullName, role, passwordHash: "unused" },
    });
    const token = await signToken({ ...user, role }, user.updatedAt);
    return { user, token };
  };

  const admin = await makeUser("ADMIN", "مدیر تست v233");
  const nurseA = await makeUser("NURSE", "پرستار الف v233");
  const nurseB = await makeUser("NURSE", "پرستار ب v233");

  const jsonReq = (token: string, method: string, path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: {
        cookie: `care_token=${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  const formReq = (token: string, fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    return new NextRequest("http://localhost/api/nurse/notes", {
      method: "POST",
      headers: { cookie: `care_token=${token}` },
      body: fd,
    });
  };

  const getStock = async (id: string) =>
    (await prisma.medication.findUniqueOrThrow({ where: { id } })).stockCount;

  // ==================== 1. Canonical scheduled medication completion ====================
  const med1 = await prisma.medication.create({
    data: { nameFa: "داروی استاندارد", stockCount: 10, isActive: true },
  });
  const rx1 = await prisma.prescription.create({
    data: { medicationId: med1.id, isActive: true },
  });
  await prisma.medication.update({where:{id:rx1.medicationId},data:{currentPrescriptionId:rx1.id}});
  const sched1 = await prisma.schedule.create({
    data: {
      itemType: "medication",
      title: "داروی استاندارد",
      targetTime: "08:00",
      category: "medication",
      medicationId: med1.id,
      prescriptionId: rx1.id,
      isActive: true,
    },
  });

  // ==================== 2. Attempted completion through notes/markDone ====================
  const dvtSched = await prisma.schedule.create({
    data: {
      itemType: "dvt_care",
      title: "مراقبت DVT تست",
      targetTime: "10:00",
      category: "dvt_care",
      vitalType: "dvt_care",
      isActive: true,
    },
  });
  const clinicalSched = await prisma.schedule.create({
    data: {
      itemType: "routine_task",
      title: "ثبت تصویر پوست",
      targetTime: "12:00",
      category: "routine",
      vitalType: "clinical_photo",
      isActive: true,
    },
  });
  const medTemplate = await prisma.adhocSuggestion.create({
    data: {
      title: `قالب دارویی ${crypto.randomUUID()}`,
      category: "medication",
      medicationId: med1.id,
    },
  });
  const dvtTemplate = await prisma.adhocSuggestion.create({
    data: {
      title: `قالب DVT ${crypto.randomUUID()}`,
      category: "routine",
      vitalType: "dvt_care",
    },
  });

  const noteMedBypass = await postNote(
    formReq(nurseA.token, {
      category: "task_report",
      noteText: "دوز داده شد",
      scheduleId: sched1.id,
      taskTitle: "داروی استاندارد",
      occurrenceTime: "08:00",
      markDone: "1",
    })
  );
  check(noteMedBypass.status === 409, "notes/markDone rejects medication schedule with 409");
  check((await getStock(med1.id)) === 10, "notes/markDone medication bypass does not alter stock");
  check(
    (await prisma.taskLog.count({ where: { scheduleId: sched1.id } })) === 0,
    "notes/markDone medication bypass creates no TaskLog"
  );

  const noteDvtBypass = await postNote(
    formReq(nurseA.token, {
      category: "dvt_leg",
      noteText: "DVT انجام شد",
      scheduleId: dvtSched.id,
      taskTitle: "مراقبت DVT تست",
      occurrenceTime: "10:00",
      markDone: "1",
    })
  );
  check(noteDvtBypass.status === 409, "notes/markDone rejects DVT schedule with 409");
  check(
    (await prisma.taskLog.count({ where: { scheduleId: dvtSched.id } })) === 0,
    "notes/markDone DVT bypass creates no TaskLog"
  );

  const noteMedTplBypass = await postNote(
    formReq(nurseA.token, {
      category: "general",
      noteText: "مصرف موردی دارو",
      templateId: medTemplate.id,
      markDone: "1",
    })
  );
  check(noteMedTplBypass.status === 409, "notes/markDone rejects medication template with 409");

  const noteDvtTplBypass = await postNote(
    formReq(nurseA.token, {
      category: "dvt_leg",
      noteText: "مراقبت موردی پا",
      templateId: dvtTemplate.id,
      markDone: "1",
    })
  );
  check(noteDvtTplBypass.status === 409, "notes/markDone rejects DVT template with 409");

  const noteExplicitMedBypass = await postNote(
    formReq(nurseA.token, {
      category: "general",
      noteText: "دارو با medicationId",
      medicationId: med1.id,
      markDone: "1",
    })
  );
  check(noteExplicitMedBypass.status === 409, "notes/markDone rejects explicit medicationId with 409");

  // Legitimate non-medication clinical note with markDone=1 must still work
  const legitNote = await postNote(
    formReq(nurseA.token, {
      category: "skin_wound",
      noteText: "پوست بررسی شد و سالم است",
      scheduleId: clinicalSched.id,
      taskTitle: "ثبت تصویر پوست",
      occurrenceTime: "12:00",
      markDone: "1",
    })
  );
  check(legitNote.status === 200, "Legitimate non-medication clinical note with markDone=1 succeeds");
  const legitNoteBody = await legitNote.json();
  check(Boolean(legitNoteBody.taskLog?.id), "Legitimate clinical note creates linked TaskLog");

  // Canonical completion succeeds and sets medicationId, stockDeducted, occurrenceKey
  const canonicalRes = await completeTask(
    jsonReq(nurseA.token, "POST", "/api/nurse/tasks/complete", {
      scheduleId: sched1.id,
      taskTitle: "داروی استاندارد",
      occurrenceTime: "08:00",
    })
  );
  check(canonicalRes.status === 200, "Canonical scheduled medication completion returns 200");
  const canonicalBody = await canonicalRes.json();
  check(canonicalBody.log.medicationId === med1.id, "Canonical completion sets medicationId");
  check(canonicalBody.log.stockDeducted === true, "Canonical completion sets stockDeducted=true");
  check(Boolean(canonicalBody.log.occurrenceKey), "Canonical completion sets occurrenceKey");
  check((await getStock(med1.id)) === 9, "Canonical completion deducts exactly 1 from stock");

  // ==================== 3. Duplicate submission & 4. Network retry ====================
  const dupRes = await completeTask(
    jsonReq(nurseA.token, "POST", "/api/nurse/tasks/complete", {
      scheduleId: sched1.id,
      taskTitle: "داروی استاندارد",
      occurrenceTime: "08:00",
    })
  );
  check(dupRes.status === 409, "Duplicate submission returns 409");
  check((await getStock(med1.id)) === 9, "Duplicate submission does not deduct stock again");

  const retryRes = await completeTask(
    jsonReq(nurseA.token, "POST", "/api/nurse/tasks/complete", {
      scheduleId: sched1.id,
      taskTitle: "داروی استاندارد",
      occurrenceTime: "08:00",
    })
  );
  check(retryRes.status === 409, "Network retry after commit returns 409");
  check((await getStock(med1.id)) === 9, "Network retry after commit does not deduct stock again");

  // ==================== 5. Concurrent completion by two nurses ====================
  const medRace = await prisma.medication.create({
    data: { nameFa: "داروی هم‌زمان", stockCount: 5, isActive: true },
  });
  const rxRace = await prisma.prescription.create({
    data: { medicationId: medRace.id, isActive: true },
  });
  await prisma.medication.update({where:{id:rxRace.medicationId},data:{currentPrescriptionId:rxRace.id}});
  const schedRace = await prisma.schedule.create({
    data: {
      itemType: "medication",
      title: "داروی هم‌زمان",
      targetTime: "09:00",
      category: "medication",
      medicationId: medRace.id,
      prescriptionId: rxRace.id,
      isActive: true,
    },
  });
  const [raceA, raceB] = await Promise.all([
    completeTask(
      jsonReq(nurseA.token, "POST", "/api/nurse/tasks/complete", {
        scheduleId: schedRace.id,
        taskTitle: "داروی هم‌زمان",
        occurrenceTime: "09:00",
      })
    ),
    completeTask(
      jsonReq(nurseB.token, "POST", "/api/nurse/tasks/complete", {
        scheduleId: schedRace.id,
        taskTitle: "داروی هم‌زمان",
        occurrenceTime: "09:00",
      })
    ),
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort();
  check(
    raceStatuses[0] === 200 && raceStatuses[1] === 409,
    `Concurrent completion allows exactly one nurse (got ${raceStatuses.join(",")})`
  );
  check((await getStock(medRace.id)) === 4, "Concurrent completion deducts stock exactly once");

  // ==================== 6, 7, 8, 9. Inventory adjustments & analytics ====================
  const medInv = await prisma.medication.create({
    data: { nameFa: "داروی موجودی", stockCount: 10, isActive: true },
  });

  // Positive inventory adjustment
  const posRes = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medInv.id,
      stockDelta: 15,
      restockDetails: { amount: 15, pharmacy: "داروخانه مرکزی" },
    })
  );
  check(posRes.status === 200, "Positive inventory adjustment succeeds");
  const posBody = await posRes.json();
  check(posBody.actionType === "RESTOCKED", "Positive adjustment uses RESTOCKED");
  check((await getStock(medInv.id)) === 25, "Positive adjustment adds exact delta (10 -> 25)");

  // Conflicting details.amount rejected
  for (const badDetails of [
    { amount: 20 },
    { amount: -15 },
    { amount: 15.5 },
    { amount: "bad" },
    { amount: true },
  ]) {
    const conflictRes = await putMed(
      jsonReq(admin.token, "PUT", "/api/admin/medications", {
        id: medInv.id,
        stockDelta: 15,
        restockDetails: badDetails,
      })
    );
    check(conflictRes.status === 400, `Conflicting details.amount ${JSON.stringify(badDetails)} returns 400`);
  }
  check((await getStock(medInv.id)) === 25, "Conflicting details.amount does not change stock");

  // Negative inventory adjustment
  const negRes = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medInv.id,
      stockDelta: -7,
      restockDetails: { amount: -7, notes: "شمارش مجدد قفسه" },
    })
  );
  check(negRes.status === 200, "Negative inventory adjustment succeeds");
  const negBody = await negRes.json();
  check(negBody.actionType === "STOCK_ADJUSTED", "Negative adjustment uses STOCK_ADJUSTED");
  check((await getStock(medInv.id)) === 18, "Negative adjustment subtracts exact delta (25 -> 18)");

  const negHist = await prisma.medicationHistory.findFirstOrThrow({
    where: { medicationId: medInv.id, actionType: "STOCK_ADJUSTED" },
  });
  const negDetails = JSON.parse(negHist.detailsJson!);
  check(negDetails.amount === -7, "STOCK_ADJUSTED stores canonical negative amount");
  check(negDetails.previousStock === 25 && negDetails.newStock === 18, "STOCK_ADJUSTED stores previous/new stock");

  // Over-deduction rejected
  const overNegRes = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medInv.id,
      stockDelta: -100,
    })
  );
  check(overNegRes.status === 400, "Negative adjustment below zero rejected with 400");
  check((await getStock(medInv.id)) === 18, "Rejected negative adjustment leaves stock unchanged");

  // Legacy historical negative RESTOCKED record is preserved AND excluded from purchase analytics
  const legacyNegHist = await prisma.medicationHistory.create({
    data: {
      medicationId: medInv.id,
      medicationName: medInv.nameFa,
      actionType: "RESTOCKED",
      description: "تغییر قدیمی منفی",
      detailsJson: JSON.stringify({ amount: -4 }),
      createdAt: new Date(),
    },
  });

  const analyticsRes = await getAnalytics(
    jsonReq(admin.token, "GET", "/api/admin/analytics?range=today")
  );
  check(analyticsRes.status === 200, "Analytics endpoint returns 200");
  const analyticsData = await analyticsRes.json();
  const purchaseIds = new Set(analyticsData.medicationPurchases.map((p: { id: string }) => p.id));
  check(!purchaseIds.has(negHist.id), "New STOCK_ADJUSTED record excluded from purchase analytics");
  check(!purchaseIds.has(legacyNegHist.id), "Legacy negative RESTOCKED excluded from purchase analytics");
  check(
    Boolean(await prisma.medicationHistory.findUnique({ where: { id: legacyNegHist.id } })),
    "Legacy historical record is preserved without rewriting"
  );

  // ==================== 10, 11. Repeated & concurrent STOP requests ====================
  const medStop = await prisma.medication.create({
    data: { nameFa: "داروی توقف", stockCount: 10, isActive: true },
  });
  const rxStop = await prisma.prescription.create({
    data: { medicationId: medStop.id, isActive: true },
  });
  await prisma.medication.update({where:{id:rxStop.medicationId},data:{currentPrescriptionId:rxStop.id}});
  const sKeep = await prisma.schedule.create({
    data: {
      itemType: "medication",
      title: "داروی توقف صبح",
      targetTime: "07:00",
      category: "medication",
      medicationId: medStop.id,
      prescriptionId: rxStop.id,
      isActive: true,
    },
  });
  const sOther = await prisma.schedule.create({
    data: {
      itemType: "medication",
      title: "داروی توقف شب",
      targetTime: "21:00",
      category: "medication",
      medicationId: medStop.id,
      prescriptionId: rxStop.id,
      isActive: true,
    },
  });
  const unrelatedSched = await prisma.schedule.create({
    data: {
      itemType: "medication",
      title: "برنامه نامرتبط",
      targetTime: "22:00",
      category: "medication",
      medicationId: medInv.id,
      isActive: false,
    },
  });

  // Concurrent STOP requests
  const [stopA, stopB] = await Promise.all([
    stopMed(
      jsonReq(admin.token, "POST", "/api/admin/medications/stop", {
        id: medStop.id,
        reason: "توقف هم‌زمان الف",
        doctorName: "دکتر تست",
      })
    ),
    stopMed(
      jsonReq(admin.token, "POST", "/api/admin/medications/stop", {
        id: medStop.id,
        reason: "توقف هم‌زمان ب",
        doctorName: "دکتر تست",
      })
    ),
  ]);
  const stopStatuses = [stopA.status, stopB.status].sort();
  check(
    stopStatuses[0] === 200 && stopStatuses[1] === 409,
    `Concurrent STOP allows exactly one (got ${stopStatuses.join(",")})`
  );
  check(
    (await prisma.medicationHistory.count({ where: { medicationId: medStop.id, actionType: "STOPPED" } })) === 1,
    "Concurrent STOP writes exactly one STOPPED history entry"
  );

  // Repeated STOP via stop endpoint, PUT, and DELETE
  const repeatStop = await stopMed(
    jsonReq(admin.token, "POST", "/api/admin/medications/stop", {
      id: medStop.id,
      reason: "تکرار",
      doctorName: "دکتر تست",
    })
  );
  check(repeatStop.status === 409, "Repeated POST stop returns 409");
  const repeatDel = await deleteMed(
    jsonReq(admin.token, "DELETE", `/api/admin/medications?id=${medStop.id}`)
  );
  check(repeatDel.status === 409, "Repeated DELETE stop returns 409");
  const repeatPutStop = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      isActive: false,
      discontinuedReason: "تکرار PUT",
    })
  );
  check(repeatPutStop.status === 200, "Repeated PUT isActive:false returns 200 without duplicating history");
  check(
    (await prisma.medicationHistory.count({ where: { medicationId: medStop.id, actionType: "STOPPED" } })) === 1,
    "Repeated STOPs do not create duplicate STOPPED history entries"
  );

  // Direct PUT isActive=true must be rejected
  const bypassReactivate = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      isActive: true,
    })
  );
  check(bypassReactivate.status === 409, "Direct PUT isActive=true rejected with 409");
  check(
    (await prisma.medication.findUniqueOrThrow({ where: { id: medStop.id } })).isActive === false,
    "Direct PUT isActive=true leaves medication inactive"
  );

  // ==================== 14. Attempted execution / scheduling of inactive medication ====================
  const execInactive = await completeTask(
    jsonReq(nurseA.token, "POST", "/api/nurse/tasks/complete", {
      medicationId: medStop.id,
      taskTitle: "داروی توقف",
      isAdHoc: true,
      status: "DONE",
    })
  );
  check(execInactive.status === 400 || execInactive.status === 409, "Inactive medication execution rejected");
  const createSchedInactive = await postSchedule(
    jsonReq(admin.token, "POST", "/api/admin/schedules", {
      title: "برنامه غیرمجاز",
      category: "medication",
      targetTime: "11:00",
      medicationId: medStop.id,
    })
  );
  check(createSchedInactive.status === 400, "Creating schedule for inactive medication rejected");
  const patchSchedInactive = await patchSchedule(
    jsonReq(admin.token, "PATCH", "/api/admin/schedules", {
      id: sKeep.id,
      isActive: true,
    })
  );
  check(patchSchedInactive.status === 400, "Reactivating schedule for inactive medication rejected");

  // A4: Inactive medication policy across all roles/actions
  // 1) Nurse cannot purchase/restock inactive medication
  const nurseRestockInactive = await nurseRestock(
    jsonReq(nurseA.token, "POST", "/api/nurse/medications/restock", {
      medicationId: medStop.id,
      amount: 10,
    })
  );
  check(nurseRestockInactive.status === 409, "Nurse restock of inactive medication returns 409");
  check((await getStock(medStop.id)) === 10, "Nurse restock of inactive medication leaves stock unchanged");

  // 2) Admin cannot record a purchase (RESTOCKED) on inactive medication (implicit or explicit)
  const adminPurchaseImplicit = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      stockDelta: 5,
    })
  );
  check(adminPurchaseImplicit.status === 409, "Admin implicit purchase on inactive medication returns 409");
  const adminPurchaseExplicit = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      stockDelta: 5,
      actionType: "RESTOCKED",
      restockDetails: { amount: 5, pharmacy: "تست" },
    })
  );
  check(adminPurchaseExplicit.status === 409, "Admin explicit RESTOCKED on inactive medication returns 409");
  check((await getStock(medStop.id)) === 10, "Rejected admin purchases on inactive medication leave stock unchanged");

  // 3) Invalid actionType and negative RESTOCKED rejected with 400
  const badActionType = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medInv.id,
      stockDelta: 2,
      actionType: "UNKNOWN_ACTION",
    })
  );
  check(badActionType.status === 400, "Invalid inventory actionType returns 400");
  const negativePurchase = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medInv.id,
      stockDelta: -2,
      actionType: "RESTOCKED",
    })
  );
  check(negativePurchase.status === 400, "Negative RESTOCKED returns 400");

  // 4) Admin CAN perform both negative and positive STOCK_ADJUSTED corrections on inactive medication
  const adminAdjNeg = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      stockDelta: -3,
      actionType: "STOCK_ADJUSTED",
      restockDetails: { amount: -3, notes: "شمارش مجدد داروی متوقف" },
    })
  );
  check(adminAdjNeg.status === 200, "Admin negative STOCK_ADJUSTED on inactive medication succeeds");
  const adminAdjNegBody = await adminAdjNeg.json();
  check(adminAdjNegBody.actionType === "STOCK_ADJUSTED", "Negative correction on inactive med writes STOCK_ADJUSTED");
  check((await getStock(medStop.id)) === 7, "Inactive med stock updated accurately (10 -> 7)");

  const adminAdjPos = await putMed(
    jsonReq(admin.token, "PUT", "/api/admin/medications", {
      id: medStop.id,
      stockDelta: 3,
      actionType: "STOCK_ADJUSTED",
      restockDetails: { amount: 3, notes: "اصلاح شمارش مثبت داروی متوقف" },
    })
  );
  check(adminAdjPos.status === 200, "Admin positive STOCK_ADJUSTED on inactive medication succeeds");
  const adminAdjPosBody = await adminAdjPos.json();
  check(adminAdjPosBody.actionType === "STOCK_ADJUSTED", "Positive correction on inactive med writes STOCK_ADJUSTED");
  check((await getStock(medStop.id)) === 10, "Inactive med stock restored accurately (7 -> 10)");

  // Positive STOCK_ADJUSTED must NOT appear in purchase analytics
  const adjAnalytics = await (
    await getAnalytics(jsonReq(admin.token, "GET", "/api/admin/analytics?range=today"))
  ).json();
  const inactiveAdjIds = (
    await prisma.medicationHistory.findMany({
      where: { medicationId: medStop.id, actionType: "STOCK_ADJUSTED" },
      select: { id: true },
    })
  ).map((h) => h.id);
  check(inactiveAdjIds.length === 2, "Both inactive STOCK_ADJUSTED records persisted in audit history");
  for (const adjId of inactiveAdjIds) {
    check(
      !adjAnalytics.medicationPurchases.some((p: { id: string }) => p.id === adjId),
      "STOCK_ADJUSTED (positive or negative) excluded from purchase analytics"
    );
  }

  const prescriptionReq = (body: Record<string, unknown>) =>
    createRx(jsonReq(admin.token, "POST", "/api/admin/medications/activity", body));
  check((await prescriptionReq({ medicationId: medStop.id, schedules: [] })).status === 400,
    "Stopped medication cannot get an empty active prescription");
  const stockAtStop = await getStock(medStop.id);

  // ==================== 12. Reactivation with selected schedules ====================
  const reactSelected = await reactivateMed(
    jsonReq(admin.token, "POST", "/api/admin/medications/reactivate", {
      id: medStop.id,
      reason: "شروع مجدد دوز صبح",
      scheduleIds: [sKeep.id, unrelatedSched.id],
    })
  );
  check(reactSelected.status === 200, "Reactivation with selected schedules succeeds");
  const reactSelectedBody = await reactSelected.json();
  check(reactSelectedBody.status === "REACTIVATED", "Reactivation returns status REACTIVATED");
  check(
    reactSelectedBody.scheduleIds.length === 0 && reactSelectedBody.skippedOutOfScope.includes(sKeep.id),
    "Old selections never restore schedules"
  );
  check(
    reactSelectedBody.skippedOutOfScope.includes(unrelatedSched.id),
    "Out-of-scope schedule is reported in skippedOutOfScope"
  );
  check(Boolean(reactSelectedBody.warning), "Out-of-scope schedule triggers warning metadata");
  check(
    (await prisma.schedule.findUniqueOrThrow({ where: { id: sKeep.id } })).isActive === false,
    "Previously selected schedule remains inactive"
  );
  check(
    (await prisma.schedule.findUniqueOrThrow({ where: { id: sOther.id } })).isActive === false,
    "Unselected schedule remains inactive"
  );
  check(
    (await prisma.schedule.findUniqueOrThrow({ where: { id: unrelatedSched.id } })).isActive === false,
    "Unrelated schedule remains inactive"
  );

  check(!(await prisma.prescription.findUniqueOrThrow({ where: { id: rxStop.id } })).isActive,
    "Old prescription remains closed");
  check(await getStock(medStop.id) === stockAtStop, "Reactivation preserves inventory");

  // ==================== 13. Reactivation with NO selected schedules ====================
  const stopAgain = await stopMed(
    jsonReq(admin.token, "POST", "/api/admin/medications/stop", {
      id: medStop.id,
      reason: "توقف مجدد برای تست لیست خالی",
      doctorName: "دکتر تست",
    })
  );
  check(stopAgain.status === 200, "Second stop succeeds after reactivation");

  const reactNone = await reactivateMed(
    jsonReq(admin.token, "POST", "/api/admin/medications/reactivate", {
      id: medStop.id,
      reason: "فعال‌سازی بدون برنامه",
      scheduleIds: [],
    })
  );
  check(reactNone.status === 200, "Reactivation with empty scheduleIds succeeds");
  const reactNoneBody = await reactNone.json();
  check(
    reactNoneBody.scheduleIds.length === 0,
    "Reactivation with empty scheduleIds reactivates ZERO schedules"
  );
  check(
    (await prisma.schedule.findUniqueOrThrow({ where: { id: sKeep.id } })).isActive === false &&
      (await prisma.schedule.findUniqueOrThrow({ where: { id: sOther.id } })).isActive === false,
    "No schedule became active when scheduleIds was empty"
  );

  const medsPath = "/api/admin/medications";
  for (const role of [nurseA, await makeUser("VIEWER", "مشاهده‌گر")]) {
    const payload = await (await getMeds(jsonReq(role.token, "GET", medsPath))).json();
    check(!payload.history.some((row: { actionType: string }) =>
      ["RESTOCKED", "STOCK_ADJUSTED", "RESTOCK_CANCELLED"].includes(row.actionType)),
      "Non-admin medication history excludes financial and adjustment events");
  }
  const newMeds = await Promise.all(["الف", "ب"].map(nameFa =>
    createMed(jsonReq(admin.token, "POST", medsPath, {nameFa, lowStockThreshold: 0}))));
  check(newMeds.every(response => response.status === 200), "Concurrent medication creation succeeds");
  const [first, second] = await Promise.all(newMeds.map(async response => (await response.json()).medication));
  check(first.boxNumber !== second.boxNumber && first.lowStockThreshold === 0, "Unique codes, explicit zero threshold");
  for (const payload of [{lowStockThreshold: -1}, {lowStockThreshold: 2.5}, {discontinuedAt:"bad-date"}]) {
    check((await putMed(jsonReq(admin.token, "PUT", medsPath, { id:first.id, ...payload }))).status === 400,
      "Invalid threshold or date rejected");
  }
  const schedule = { targetTime:"14:00", intervalUnit:"DAYS", intervalValue:1 };
  const rxData = { medicationId:first.id, schedules:[schedule], replacePreviousPrescription:false };
  check((await prescriptionReq({...rxData, discontinueMedIds:[first.id]})).status === 400,
    "Prescription cannot stop its own medication");
  check((await prescriptionReq(rxData)).status === 200, "First prescription succeeds");
  check((await prescriptionReq(rxData)).status === 409, "Duplicate of existing schedule rejected");
  check(await prisma.prescription.count({where:{medicationId:first.id}}) === 1, "No duplicate prescription");
  const previousDate = "2025-01-01";
  await stopMed(jsonReq(admin.token, "POST", medsPath+"/stop", { id: first.id, date:previousDate, doctorName:"پزشک تست" }));
  const stoppedEvent = await prisma.medicationHistory.findFirstOrThrow({where:{medicationId:first.id, actionType:"STOPPED"}});
  check(stoppedEvent.createdAt.getTime() > new Date(previousDate).getTime() &&
    JSON.parse(stoppedEvent.detailsJson!).stopDate.startsWith(previousDate), "Stop event retains effective date and actual entry time");
  const again = await reactivateMed(jsonReq(admin.token,"POST",medsPath+"/reactivate",{ id:first.id }));
  check(again.status === 200 && await prisma.schedule.count({where:{medicationId:first.id, isActive:true}}) === 0,
    "Default reactivation never restores stopped schedules");

  // ==================== 15. Purchase Undo regression ====================
  const buyRes = await nurseRestock(
    jsonReq(nurseA.token, "POST", "/api/nurse/medications/restock", {
      medicationId: medInv.id,
      amount: 5,
    })
  );
  check(buyRes.status === 200, "Nurse restock of active medication succeeds");
  const buyBody = await buyRes.json();
  check((await getStock(medInv.id)) === 23, "Active nurse restock increases stock (18 -> 23)");
  const undoRes = await undoTask(
    jsonReq(nurseA.token, "POST", "/api/nurse/tasks/undo", {
      taskLogId: buyBody.taskLog.id,
    })
  );
  check(undoRes.status === 200, "Purchase undo succeeds");
  check((await getStock(medInv.id)) === 18, "Purchase undo restores exact stock (23 -> 18)");

  // ==================== 16. Medication history regression ====================
  const medStopHist = await prisma.medicationHistory.findMany({
    where: { medicationId: medStop.id },
    orderBy: { createdAt: "asc" },
  });
  check(
    medStopHist.filter((h) => h.actionType === "STOPPED").length === 2,
    "History preserves exact count of STOPPED transitions (2)"
  );
  check(
    medStopHist.filter((h) => h.actionType === "REACTIVATED").length === 2,
    "History preserves exact count of REACTIVATED transitions (2)"
  );

  console.log(`PASS v233-phase-a: ${passed} assertions passed`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
