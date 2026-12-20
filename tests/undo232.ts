import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { formatDurationFa } from "../src/lib/duration";
import { POST as manual } from "../src/app/api/dvt/sessions/route";
import { POST as undo } from "../src/app/api/nurse/tasks/undo/route";
import { PUT as edit } from "../src/app/api/nurse/tasks/edit-log/route";

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"));
  const admin = await prisma.user.create({ data: {
    username: crypto.randomUUID(), fullName: "مدیر آزمایش", role: "ADMIN", passwordHash: "unused",
  } });
  const token = await signToken({ ...admin, role: "ADMIN" }, admin.updatedAt);
  const request = (body: object, method = "POST") => new NextRequest("http://localhost/api/test", {
    method, headers: { cookie: "care_token=" + token, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const put = (taskLogId: string, data: object) => edit(request({ taskLogId, ...data }, "PUT"));
  const remove = (taskLogId: string) => undo(request({ taskLogId }));
  const nurseId = admin.id;

  // Same time, same nurse, same title. None of these records belong to this task.
  const taskTitle = "مصرف مایعات";
  const log = await prisma.taskLog.create({ data: { taskTitle, nurseId } });
  const otherVitals = [];
  for (const extraData of [null, log.id, JSON.stringify({ taskLogId: log.id + "-other" }),
      JSON.stringify({ nested: { taskLogId: log.id } }), JSON.stringify({ note: log.id })]) {
    otherVitals.push(await prisma.vitalLog.create({ data: { nurseId, type: "water_intake", valueNum: 100, extraData } }));
  }
  const text = "گزارش تسک: " + taskTitle + " - توضیحات: قبلی";
  const other = await prisma.clinicalNote.create({ data: { nurseId, category: "task_report", noteText: text } });
  const linked = await prisma.clinicalNote.create({ data: { nurseId, category: "task_report", noteText: text, taskLogId: log.id } });
  assert.equal((await put(log.id, { valueNum: 45 })).status, 409);
  assert.equal((await put(log.id, { notes: "جدید" })).status, 200);
  assert.match((await prisma.clinicalNote.findUniqueOrThrow({ where: { id: linked.id } })).noteText, /جدید/);
  assert.equal((await remove(log.id)).status, 200);
  assert.equal(await prisma.clinicalNote.findUnique({ where: { id: linked.id } }), null);
  assert.deepEqual(await prisma.clinicalNote.findUnique({ where: { id: other.id } }), other);
  for (const snapshot of otherVitals) {
    assert.deepEqual(await prisma.vitalLog.findUnique({ where: { id: snapshot.id } }), snapshot);
  }

  const start = Date.now() - 3600_000;
  const res = await manual(request({
    legSide: "left", taskTitle: "تمرین ویژه", reason: "ثبت آزمایشی", startedAt: new Date(start),
    durationSeconds: 500, notes: "قبلی",
  }));
  assert.equal(res.status, 200);
  const { session, taskLog, vital } = await res.json();
  const id = taskLog.id;
  for (const valueNum of [0, -1, 1.5, 14401]) assert.equal((await put(id, { valueNum })).status, 400);
  assert.equal((await put(id, { valueNum: 620 })).status, 200);
  const t = await prisma.taskLog.findUniqueOrThrow({ where: { id } });
  const v = await prisma.vitalLog.findUniqueOrThrow({ where: { id: vital.id } });
  const s = await prisma.dvtSession.findUniqueOrThrow({ where: { id: session.id } });
  assert.deepEqual([t.durationSeconds, v.valueNum, s.durationSeconds], [620, 620, 620]);
  assert.equal(s.originalDurationSeconds, 500);
  assert.equal(v.valueText, formatDurationFa(620));
  assert.equal(t.notes, s.notes);
  assert.match(t.notes!, /قبلی/);
  for (const date of [t.completedAt, v.recordedAt, s.endedAt]) assert.equal(date?.getTime(), start + 620000);
  assert.equal(JSON.parse(s.editHistoryJson!)[0].previousDurationSeconds, 500);
  const duplicate = await prisma.vitalLog.create({ data: { nurseId, type: v.type, extraData: v.extraData } });
  assert.equal((await remove(id)).status, 409);
  assert.equal((await put(id, { valueNum: 10 })).status, 409);
  assert.deepEqual(await prisma.taskLog.findUnique({ where: { id } }), t);
  await prisma.vitalLog.delete({ where: { id: duplicate.id } });
  // Explicit session FK also works without the legacy JSON key.
  await prisma.vitalLog.update({ where: { id: vital.id }, data: { extraData: null } });
  assert.equal((await remove(id)).status, 200);
  assert.equal(await prisma.vitalLog.findUnique({ where: { id: vital.id } }), null);
  const undone = await prisma.dvtSession.findUniqueOrThrow({ where: { id: session.id } });
  assert.deepEqual([undone.status, undone.taskLogId, undone.vitalLogId], ["UNDONE", null, null]);

  const med = await prisma.medication.create({ data: { nameFa: "آزمایشی", stockCount: 0 } });
  for (const [stockDeducted, status, expected] of [
    [false, "DONE", 0], [null, "SKIPPED", 0], [true, "DONE", 1], [null, "DONE", 1],
  ] as const) {
    const task = await prisma.taskLog.create({ data: { taskTitle, nurseId, medicationId: med.id, status, stockDeducted } });
    if (stockDeducted === null && status === "DONE") {
      assert.equal((await put(task.id, { notes: "ویرایش" })).status, 200);
      assert.equal((await remove(task.id)).status, 409);
      assert.ok(await prisma.taskLog.findUnique({where:{id:task.id}}));
    } else {
      assert.equal((await remove(task.id)).status, 200);
      assert.equal((await remove(task.id)).status, 404);
    }
    assert.equal((await prisma.medication.findUniqueOrThrow({ where: { id: med.id } })).stockCount, expected);
  }
  console.log("Undo/edit exact links, manual DVT, conflict rollback and stock checks passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
