import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { POST as complete } from "../src/app/api/nurse/tasks/complete/route";
import { POST as undo } from "../src/app/api/nurse/tasks/undo/route";
import { GET as timeline } from "../src/app/api/nurse/timeline/route";

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"));
  const nurses = await Promise.all([1, 2].map(async i => {
    const user = await prisma.user.create({ data: {
      username: crypto.randomUUID(), fullName: "پرستار آزمایش " + i, role: "NURSE", passwordHash: "unused",
    } });
    return signToken({ ...user, role: "NURSE" }, user.updatedAt);
  }));
  const request = (index: number, body?: object) => new NextRequest("http://localhost/api/test", {
    method: body ? "POST" : "GET",
    headers: { cookie: "care_token=" + nurses[index], "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const medication = await prisma.medication.create({ data: { nameFa: "داروی آزمایش", stockCount: 2 } });
  const medicationId = medication.id;
  const prescription = await prisma.prescription.create({ data: { medicationId } });
  await prisma.medication.update({where:{id:prescription.medicationId},data:{currentPrescriptionId:prescription.id}});
  const taskTitle = "آزمایش ثبت نوبت";
  const schedule = await prisma.schedule.create({ data: {
    itemType: "medication", title: taskTitle, targetTime: "08:15", category: "medication",
    medicationId, prescriptionId: prescription.id,
  } });
  const scheduleId = schedule.id;
  const post = (index = 0, changes: object = {}) => complete(request(index, {
    scheduleId, taskTitle, occurrenceTime: "08:15", ...changes,
  }));
  const stock = async () => (await prisma.medication.findUniqueOrThrow({ where: { id: medicationId } })).stockCount;
  const slots = async () => {
    const res = await timeline(request(1));
    assert.equal(res.status, 200);
    const data: { schedules: Array<{ scheduleId: string; targetTime: string; isCompleted: boolean; taskLogId?: string }> } = await res.json();
    return data.schedules.filter(s => s.scheduleId === scheduleId);
  };

  assert.equal((await slots()).length, 1);
  assert.equal((await post(0, { occurrenceTime: "08:16" })).status, 409);
  assert.equal((await post(0, { medicationId: "unrelated" })).status, 409);
  const responses = await Promise.all([post(0), post(1)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409], "exactly one nurse can complete the same dose");
  const winner = responses.findIndex(r => r.status === 200);
  const { log } = await responses[winner].json();
  assert.equal(log.stockDeducted, true);
  assert.equal(log.medicationId, medicationId);
  assert.ok(log.occurrenceKey);
  assert.equal(await stock(), 1);
  assert.equal(await prisma.taskLog.count({ where: { scheduleId } }), 1);
  assert.deepEqual((await slots()).map(s => [s.isCompleted, s.taskLogId]), [[true, log.id]]);
  await prisma.schedule.update({where:{id:scheduleId},data:{targetTime:"09:15"}});
  assert.deepEqual((await slots()).map(s => s.isCompleted), [true]);
  assert.equal((await post(0,{occurrenceTime:"09:15"})).status,409);
  await prisma.schedule.update({where:{id:scheduleId},data:{targetTime:"08:15"}});
  assert.equal((await undo(request(1 - winner, { taskLogId: log.id }))).status, 403);
  assert.equal(await stock(), 1);
  assert.equal((await undo(request(winner, { taskLogId: log.id }))).status, 200);
  assert.equal(await stock(), 2);
  assert.deepEqual((await slots()).map(s => s.isCompleted), [false]);
  const skipped = await post(0, { status: "SKIPPED" });
  assert.equal(skipped.status, 200);
  const skip = (await skipped.json()).log;
  assert.equal(skip.stockDeducted, false);
  assert.equal((await undo(request(0, { taskLogId: skip.id }))).status, 200);
  assert.equal(await stock(), 2);

  for (const [label, toggle] of [
    ["schedule", (isActive: boolean) => prisma.schedule.update({ where: { id: scheduleId }, data: { isActive } })],
    ["prescription", (isActive: boolean) => prisma.prescription.update({ where: { id: prescription.id }, data: { isActive } })],
    ["medication", (isActive: boolean) => prisma.medication.update({ where: { id: medicationId }, data: { isActive } })],
  ] as const) {
    await toggle(false);
    assert.equal((await post()).status, 409, "inactive " + label);
    assert.equal(await stock(), 2);
    assert.equal(await prisma.taskLog.count({ where: { scheduleId } }), 0);
    assert.equal((await slots()).length, 0, "timeline must hide inactive " + label);
    await toggle(true);
  }
  await prisma.schedule.update({ where: { id: scheduleId }, data: { intervalUnit: "HOURS", intervalValue: 8 } });
  assert.deepEqual((await slots()).map(s => s.targetTime), ["00:15", "08:15", "16:15"]);
  assert.equal((await post()).status, 200);
  assert.equal((await post(1)).status, 409);
  assert.equal((await post(1, { occurrenceTime: "16:15" })).status, 200);
  assert.equal(await stock(), 0);
  assert.equal((await post(0, { occurrenceTime: "00:15" })).status, 409);
  assert.equal(await stock(), 0);
  assert.deepEqual((await slots()).map(s => s.isCompleted), [false, true, true]);
  console.log("Scheduled duplicate, activity checks, stock, timeline and undo tests passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
