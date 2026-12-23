import { uploadDvt } from "./uploadDvt";
import { PUT as edit } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as undo } from "../src/app/api/nurse/tasks/undo/route";
// Run only against a disposable SQLite database provisioned by the test runner.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { GET, POST } from "../src/app/api/nurse/dvt-timer/route";

let checks = 0;
function eq(actual: unknown, expected: unknown, reason: string) {
  assert.deepEqual(actual, expected, reason);
  checks++;
}

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"), "Requires a disposable /tmp database");
  const suffix = crypto.randomUUID();
  const user = async (role: "ADMIN" | "NURSE" | "VIEWER") => {
    const row = await prisma.user.create({ data: {
      username: role + suffix, role, passwordHash: "test", fullName: role,
    } });
    return { ...row, token: await signToken({ ...row, role }, row.updatedAt) };
  };
  const a = await user("NURSE"), b = await user("VIEWER"), c = await user("ADMIN");
  const endpoint = "http://localhost/api/nurse/dvt-timer";
  const get = async (token: string) => GET(new NextRequest(endpoint, { headers: { Authorization: "Bearer " + token } }));
  const post = async (token: string, body: unknown, status: number) => {
    const res = await POST(new NextRequest(endpoint, {
      method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body),
    }));
    const data = await res.json();
    eq(res.status, status, JSON.stringify({ body, data }));
    return data;
  };
  eq((await get("")).status, 401, "GET anonymous");
  await post("", {}, 401);
  const start = { action: "START", legSide: "right", photoNoteId: "missing", taskTitle: suffix };
  for (const invalid of [
    null, [], { action: "DELETE" }, { action: "CANCEL" }, { action: "STOP" }, { action: "START" },
    { ...start, legSide: undefined }, { ...start, legSide: "both" }, { ...start, taskTitle: 3 }, { ...start, taskTitle: "a".repeat(201) },
    { ...start, emergencyReason: " " }, { ...start, emergencyReason: "a".repeat(501) },
    { ...start, photoNoteId: null }, { ...start, photoNoteId: null, emergencyReason:"test" }, { ...start, occurrenceTime: "24:00" }, { ...start, occurrenceTime: "00:60" },
    { ...start, scheduleId: suffix }, { ...start, scheduleId: suffix, templateId: suffix, occurrenceTime: "20:01" },
  ]) await post(a.token, invalid, 400);
  await post(a.token, { ...start, scheduleId: suffix, occurrenceTime: "23:59" }, 404);
  await post(a.token, { ...start, templateId: suffix }, 404);
  await post(a.token, { action: "STOP", timerId: suffix }, 409);
  const note = async (category = "dvt_leg", deletedAt: Date | null = null, photoUrl: string | null = "/uploads/example.jpg") =>
    prisma.clinicalNote.create({ data: { nurseId: a.id, noteText: suffix, category, deletedAt, photoUrl } });
  const photo = await uploadDvt(a.token);
  const withPhoto = { action: "START", legSide: "right", taskTitle: suffix, photoNoteId: photo.id };
  await post(b.token, withPhoto, 409);
  for (const bad of [await note("pain"), await note("dvt_leg", new Date()), await note("dvt_leg", null, null)]) {
    await post(a.token, { ...withPhoto, photoNoteId: bad.id }, 409);
  }
  const mismatched = await note();
  await prisma.clinicalNote.update({ where: { id: mismatched.id }, data: { legSide: "left" } });
  await post(a.token, { ...withPhoto, photoNoteId: mismatched.id }, 409);
  eq(await prisma.activeTimer.count({ where: { taskTitle: suffix } }), 0, "bad uploads roll back");
  const right = (await post(a.token, withPhoto, 200)).timer;
  eq(right.legSide, "right", "explicit right");
  eq(right.photoUrl, photo.photoUrl, "photo preview");
  await post(c.token, start, 409);
  await post(a.token, { ...withPhoto, legSide: "left" }, 409);
  const left = (await post(a.token, { ...start, legSide: "left", photoNoteId:(await uploadDvt(a.token,"left")).id }, 200)).timer;
  const visible = async (token: string) => (await (await get(token)).json()).timers.filter((t: {taskTitle:string}) => t.taskTitle === suffix);
  for (const person of [a, b, c]) {
    const shared = await visible(person.token);
    eq(shared.length, 2, "shared concurrent timers");
    eq(shared.find((t: {id:string}) => t.id === right.id).starterName, a.fullName, "starter retained");
  }
  await post(b.token, { action: "CANCEL", timerId: left.id }, 400);
  await post(b.token, { action: "CANCEL", timerId: left.id, cancelReason: "سایر" }, 400);
  await post(b.token, { action: "CANCEL", timerId: left.id, cancelReason: "سایر", cancelDetail: "ab" }, 400);
  await post(b.token, { action: "CANCEL", timerId: left.id, cancelReason: "شروع اشتباه" }, 200);
  eq((await visible(a.token)).length, 1, "independent cancel");
  eq(await prisma.taskLog.count({ where: { timerId: left.id } }), 0, "cancel never completes");
  const cancelEvent = await prisma.timerEvent.findFirstOrThrow({ where: { timerId: left.id, action: "CANCEL" } });
  eq(cancelEvent.actorId, b.id, "cancel actor");
  eq(cancelEvent.cancelReason, "شروع اشتباه", "cancel reason persisted");
  const stop = { action: "STOP", timerId: right.id };
  const done = await post(b.token, stop, 200);
  eq(done.taskLog.startedById, a.id, "different starter");
  eq(done.taskLog.nurseId, b.id, "different finisher");
  eq(done.taskLog.legSide, "right", "leg recorded");
  eq(done.taskLog.durationSeconds, done.vital.valueNum, "duration consistency");
  eq((await prisma.clinicalNote.findUniqueOrThrow({ where: { id: photo.id } })).taskLogId, done.taskLog.id, "photo linked to log");
  await post(a.token, stop, 409);
  await post(a.token, withPhoto, 409);
  const correction = (method: string, valueNum?: number, confirmStart?: unknown) => new NextRequest(endpoint, {
    method, headers: { Authorization: "Bearer " + c.token },
    body: JSON.stringify({ taskLogId: done.taskLog.id, valueNum, confirmStart }),
  });
  eq((await edit(correction("PUT", 14401))).status, 400, "duration bound");
  const proposed = await edit(correction("PUT", 125));
  eq(proposed.status,409,"earlier start requires confirmation");
  const {confirmStart}=await proposed.json();
  eq((await edit(correction("PUT",125,{...confirmStart,start:"stale"}))).status,409,"wrong proposal rejected");
  eq((await edit(correction("PUT",125,confirmStart))).status,200,"correct duration");
  const corrected=await prisma.dvtSession.findUniqueOrThrow({where:{timerId:right.id}});
  eq(corrected.endedAt!.getTime()-corrected.startedAt.getTime(),125000,"actual end anchored");
  eq(JSON.parse(corrected.editHistoryJson!)[0].previousStartedAt,confirmStart.previous,"preserve original start");
  eq((await prisma.taskLog.findUniqueOrThrow({ where: { id: done.taskLog.id } })).durationSeconds, 125, "duration updated");
  eq((await prisma.vitalLog.findUniqueOrThrow({ where: { id: done.vital.id } })).valueNum, 125, "vital updated");
  eq((await undo(correction("POST"))).status, 200, "undo timer completion");
  eq(await prisma.vitalLog.count({ where: { id: done.vital.id } }), 0, "undo removes linked vital");
  eq(await prisma.clinicalNote.count({ where: { id: photo.id, deletedAt: null } }), 1, "undo preserves photo");
  eq((await prisma.clinicalNote.findUniqueOrThrow({ where: { id: photo.id } })).taskLogId, null, "undo detaches deleted task from photo");
  eq(await prisma.timerEvent.count({ where: { timerId: right.id, action: "UNDO" } }), 1, "undo audited");
  const legacy = await prisma.activeTimer.create({ data: {
    nurseId: a.id, timerType: "dvt_timer", taskTitle: suffix, startTime: new Date(Date.now() - 15000000),
  } });
  eq((await visible(b.token))[0].stale, true, "legacy stale");
  eq((await visible(c.token)).length, 1, "GET does not drop stale timer");
  for (const confirmedSeconds of [undefined, 0, 0.5, -1, 14401, "600"]) {
    await post(a.token, { ...stop, timerId: legacy.id, confirmedSeconds }, 409);
  }
  const stale = await post(c.token, { ...stop, timerId: legacy.id, confirmedSeconds: 600 }, 200);
  eq(stale.elapsedSeconds, 600, "confirmed stale duration");
  eq(stale.taskLog.legSide, "unknown", "legacy timer side remains unknown");
  eq(JSON.parse(stale.vital.extraData).legSide, "unknown", "legacy vital side remains unknown");
  eq((await prisma.dvtSession.findUniqueOrThrow({ where: { timerId: legacy.id } })).legSide, "unknown", "legacy completed session side remains unknown");
  const schedule = await prisma.schedule.create({ data: {
    itemType: "vital", category: "vital", vitalType: "dvt_care", title: suffix, targetTime: "00:00",
    intervalUnit: "HOURS", intervalValue: 1,
  } });
  const scheduled = { ...start, photoNoteId:(await uploadDvt(a.token)).id, scheduleId: schedule.id, occurrenceTime: "00:00" };
  const starts = await Promise.all([a, b].map(person => POST(new NextRequest(endpoint, {
    method: "POST", headers: { Authorization: "Bearer " + person.token }, body: JSON.stringify(scheduled),
  }))));
  eq(starts.map(r => r.status).sort(), [200, 409], "concurrent start");
  const timed = (await starts.find(r => r.ok)!.json()).timer;
  await post(c.token, { ...scheduled, taskTitle: "new" }, 409);
  await post(a.token, { ...scheduled, occurrenceTime:"01:00" },409);
  await post(a.token, { ...start, taskTitle:"manual same leg" },409);
  const next = (await post(a.token, { ...scheduled, legSide:"left", occurrenceTime: "01:00", photoNoteId:(await uploadDvt(a.token,"left")).id }, 200)).timer;
  const race = await Promise.all([a, b].map(person => POST(new NextRequest(endpoint, {
    method: "POST", headers: { Authorization: "Bearer " + person.token }, body: JSON.stringify({ ...stop, timerId: timed.id }),
  }))));
  eq(race.map(r => r.status).sort(), [200, 409], "concurrent stop");
  eq(await prisma.taskLog.count({ where: { timerId: timed.id } }), 1, "exactly one task");
  eq(await prisma.timerEvent.count({ where: { timerId: timed.id, action: "STOP" } }), 1, "exactly one stop");
  await post(a.token, scheduled, 409);
  await post(c.token, { action: "CANCEL", timerId: next.id, cancelReason: "فعالیت تکراری" }, 200);
  const daily = await prisma.schedule.create({ data: {
    itemType: "vital", category: "vital", vitalType: "dvt_care", title: "daily-" + suffix, targetTime: "11:00",
  } });
  const dailyRequest = { ...start, photoNoteId:(await uploadDvt(a.token)).id, scheduleId: daily.id, occurrenceTime: "11:00" };
  const dailyTimer = (await post(a.token, dailyRequest, 200)).timer;
  await prisma.schedule.update({ where: { id: daily.id }, data: { targetTime: "12:00" } });
  await post(a.token, dailyRequest, 409);
  await post(a.token, { ...dailyRequest, occurrenceTime: "12:00" }, 409);
  eq((await prisma.activeTimer.findUniqueOrThrow({ where: { id: dailyTimer.id } })).occurrenceTime, "11:00", "active timer retains original occurrence");
  await post(b.token, { action: "STOP", timerId: dailyTimer.id }, 200);
  await post(a.token, { ...dailyRequest, occurrenceTime: "12:00" }, 409);
  const leftOnly = await prisma.schedule.create({ data: {
    itemType: "vital", category: "vital", vitalType: "dvt_care", legSide: "left", title: "left-" + suffix, targetTime: "02:00",
  } });
  await post(a.token, { ...start, scheduleId: leftOnly.id, occurrenceTime: "02:00", legSide: "right" }, 400);
  const leftStarted = (await post(a.token, { ...start, scheduleId: leftOnly.id, occurrenceTime: "02:00", legSide: "left", photoNoteId:(await uploadDvt(a.token,"left")).id }, 200)).timer;
  eq(leftStarted.legSide, "left", "locked left schedule starts left");
  await post(c.token, { action: "CANCEL", timerId: leftStarted.id, cancelReason: "سایر", cancelDetail: "تست واحد" }, 200);
  const rightTemplate = await prisma.adhocSuggestion.create({ data: {
    title: "right-tpl-" + suffix, category: "vital", vitalType: "dvt_care", legSide: "right",
  } });
  await post(a.token, { ...start, templateId: rightTemplate.id, legSide: "left" }, 400);
  const rightStarted = (await post(a.token, { ...start, templateId: rightTemplate.id, legSide: "right", photoNoteId:(await uploadDvt(a.token,"right")).id }, 200)).timer;
  eq(rightStarted.legSide, "right", "locked right template starts right");
  await post(c.token, { action: "CANCEL", timerId: rightStarted.id, cancelReason: "انتخاب پای اشتباه" }, 200);
  eq((await visible(a.token)).length, 0, "all closed");
  console.log(checks + " timer checks passed");
}

main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
