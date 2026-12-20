import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { buildDvtSummary, queryDvtHistory, resolveTehranDateRange } from "../src/lib/dvt";
import { GET as analytics } from "../src/app/api/admin/analytics/route";
import { POST } from "../src/app/api/dvt/sessions/route";
import { POST as recover } from "../src/app/api/dvt/sessions/[id]/recover/route";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"));
  const user = await prisma.user.create({ data: {
    username: crypto.randomUUID(), fullName: "test", passwordHash: "test", role: "ADMIN",
  } });
  const token = await signToken({ ...user, role: "ADMIN" }, user.updatedAt);
  const manual = (startedAt: Date, durationSeconds: number) =>
    POST(new NextRequest("http://localhost/api/dvt/sessions", {
      method: "POST", headers: { Authorization: "Bearer " + token },
      body: JSON.stringify({ startedAt, durationSeconds, legSide: "right", reason: "test" }),
    }));
  assert.equal((await manual(new Date(Date.now() - 30_000), 900)).status, 400);
  assert.equal((await manual(new Date(Date.now() + 30_000), 1)).status, 400);
  assert.equal(await prisma.dvtSession.count(), 0);
  assert.equal(await prisma.taskLog.count(), 0);
  assert.equal(await prisma.vitalLog.count(), 0);

  // 23:50–00:10 Tehran right, 23:55–00:05 left. A third ends exactly at 00:00.
  const midnight = Date.parse("2025-02-01T20:30:00Z");
  const at = (seconds: number) => new Date(midnight + seconds * 1000);
  const duplicate = await Promise.all([manual(at(-600), 1200), manual(at(-600), 1200)]);
  assert.deepEqual(duplicate.map(r => r.status).sort(), [200, 409]);
  assert.equal((await manual(at(-600), 1200)).status, 409);
  assert.equal(await prisma.dvtSession.count(), 1);
  await prisma.dvtSession.createMany({ data: [
    { startedAt: at(-300), endedAt: at(300), durationSeconds: 600, legSide: "left", status: "RECOVERED" },
    { startedAt: at(-900), endedAt: at(0), durationSeconds: 900, legSide: "left", status: "COMPLETED", timerId: "boundary" },
    { startedAt: at(-120), endedAt: at(120), durationSeconds: 240, legSide: "left", status: "CANCELLED" },
  ] });
  const range = { range: "custom", from: "2025-02-01", to: "2025-02-02" };
  const second = { ...range, from: range.to };
  const both = await buildDvtSummary(range);
  assert.deepEqual(both.dailyChart.map(d => d.combinedSeconds), [1800, 900]);
  assert.deepEqual(both.dailyChart.map(d => d.uniqueSeconds), [900, 600]);
  assert.equal(both.combined.count, 3);
  assert.equal(both.combined.seconds, 2700);
  assert.equal(both.uniquePatientSeconds, 1500);
  assert.equal(both.overlapSeconds, 1200);
  assert.equal(both.activeDaysCount, 2);
  assert.equal(both.cancelledCount, 1);
  const firstOnly = await buildDvtSummary({ ...range, to: range.from });
  assert.equal(firstOnly.combined.seconds, 1800);
  assert.equal(firstOnly.uniquePatientSeconds, 900);
  const secondOnly = await buildDvtSummary(second);
  assert.equal(secondOnly.combined.count, 0); // carry-over seconds, no new starts
  assert.deepEqual(both.dailyChart.map(d => d.totalCount), [3, 0]);
  const report = async (from = range.to, auth = token) => {
    const response = await analytics(new NextRequest(
      "http://localhost/api/admin/analytics?range=custom&report=1&from=" + from + "&to=" + range.to,
      { headers: { Authorization: "Bearer " + auth } },
    ));
    assert.equal(response.status, 200);
    return response.json();
  };
  const record = (type: string, valueNum: number) => prisma.vitalLog.create({ data: {
    nurseId: user.id, type, recordedAt: at(7200), valueNum,
  } });
  await record("water_intake", 1100.4);
  await record("water_intake", 100.4);
  const incomplete = await report();
  assert.equal(incomplete.fluidBalanceChart.length, 12);
  assert.deepEqual(incomplete.fluidBalanceChart.map((d: any) => d.intake).slice(0,4), [null,1201,null,null]);
  assert.equal(incomplete.kpi.retentionRisk, false);
  assert.equal(incomplete.kpi.outputCount, 0);
  assert.equal(incomplete.dvtSummary.reportSessions.length, 2);
  assert.equal(incomplete.dvtSummary.reportSessions.reduce((sum: number, s: any) => sum + s.seconds, 0), 900);
  await record("urine_output", 0);
  const complete = await report();
  assert.equal(complete.fluidBalanceChart[1].output, 0);
  assert.equal(complete.kpi.outputCount, 1);
  assert.equal(complete.kpi.retentionRisk, true);
  assert.equal((await report(range.from)).kpi.retentionRisk, false);
  assert.equal(secondOnly.combined.seconds, 900);
  assert.equal(secondOnly.uniquePatientSeconds, 600);
  assert.equal(secondOnly.cancelledCount, 0);
  assert.equal((await queryDvtHistory(second)).total, 2);
  assert.equal((await buildDvtSummary({ ...range, legSide: "left", status: "completed" })).combined.seconds, 900);
  assert.equal((await buildDvtSummary({ ...range, status: "recovered" })).combined.seconds, 600);
  assert.equal((await buildDvtSummary({ ...range, status: "cancelled" })).combined.count, 0);

  // Legacy imports for the same execution may omit vitalLogId.
  for (const timerId of ["boundary", "orphan", "orphan"]) {
    await prisma.vitalLog.create({ data: { nurseId: user.id, type: "dvt_timer", recordedAt: at(30),
      valueNum: 60, extraData: JSON.stringify({ timerId }) } });
  }
  const legacy = await buildDvtSummary(second);
  assert.equal(legacy.combined.seconds, 960);
  assert.equal(legacy.uniquePatientSeconds, 600);
  assert.equal(legacy.uniqueInsufficientCount, 1);

  const today = resolveTehranDateRange("today").startDate.getTime();
  await prisma.dvtSession.create({ data: {
    startedAt: new Date(today - 30_000), endedAt: new Date(today + 30_000),
    durationSeconds: 60, legSide: "right", status: "COMPLETED",
  } });
  const comparison = (await buildDvtSummary({range: "today"})).previousDayComparison;
  assert.equal(comparison.todayCount, 0);
  assert.equal(comparison.yesterdayCount, 1);
  assert.equal(comparison.todaySeconds, 30);
  assert.equal(comparison.yesterdaySeconds, 30);
  assert.equal(comparison.todayUniqueSeconds, 30);
  assert.equal(comparison.yesterdayUniqueSeconds, 30);
  const unrelatedTask = await prisma.taskLog.create({ data: { taskTitle: "unrelated", nurseId: user.id } });
  const oldPhoto = await prisma.clinicalNote.create({ data: {
    nurseId: user.id, category: "dvt_leg", noteText: "legacy photo", photoUrl: "/uploads/legacy.jpg",
    taskLogId: unrelatedTask.id, timerId: "unrelated-timer",
  } });
  const cancelled = await prisma.dvtSession.create({ data: {
    startedAt: at(-600), endedAt: at(-540), durationSeconds: 60, legSide: "unknown",
    status: "CANCELLED", timerId: "legacy-cancel", photoNoteId: oldPhoto.id,
  } });
  const recovery = (id: string, durationSeconds: number) => recover(new NextRequest("http://localhost/api/dvt/sessions/" + id + "/recover", {
    method: "POST", headers: { Authorization: "Bearer " + token },
    body: JSON.stringify({ reason: "test legacy", durationSeconds }),
  }), { params: Promise.resolve({ id }) });
  const recovered = await recovery(cancelled.id, 60);
  assert.equal(recovered.status, 200);
  const data = await recovered.json();
  assert.equal(data.session.legSide, "unknown");
  assert.equal(data.taskLog.legSide, "unknown");
  assert.equal(JSON.parse(data.vital.extraData).legSide, "unknown");
  assert.equal((await prisma.timerEvent.findUniqueOrThrow({ where: { timerId_action: { timerId: "legacy-cancel", action: "RECOVER" } } })).legSide, "unknown");
  assert.equal((await prisma.clinicalNote.findUniqueOrThrow({ where: { id: oldPhoto.id } })).taskLogId, unrelatedTask.id);
  assert.equal((await recovery(cancelled.id, 60)).status, 409);
  const recentCancel = await prisma.dvtSession.create({ data: {
    startedAt: new Date(Date.now() - 1000), endedAt: new Date(), durationSeconds: 1, legSide: "right", status: "CANCELLED",
  } });
  assert.equal((await recovery(recentCancel.id, 900)).status, 400);
  assert.equal((await prisma.dvtSession.findUniqueOrThrow({ where: { id: recentCancel.id } })).status, "CANCELLED");
  const orphanPhoto = await prisma.clinicalNote.create({ data: {
    nurseId: user.id, category: "dvt_leg", noteText: "unlinked legacy photo", photoUrl: "/uploads/orphan.jpg", timerId: "orphan-timer", taskLogId: unrelatedTask.id,
  } });
  assert.equal((await queryDvtHistory({range:"today"})).items.find(i => i.photoNoteId === orphanPhoto.id)?.kind, "PHOTO_ONLY");
  console.log("DVT Tehran midnight, overlap, deduplication, future-entry, legacy recovery and photo preservation checks passed");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
