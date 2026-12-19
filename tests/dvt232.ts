import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { buildDvtSummary, queryDvtHistory, resolveTehranDateRange } from "../src/lib/dvt";
import { POST } from "../src/app/api/dvt/sessions/route";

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
  assert.equal((await manual(at(-600), 1200)).status, 200);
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
  assert.equal(secondOnly.combined.count, 2);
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
  assert.equal(comparison.todaySeconds, 30);
  assert.equal(comparison.yesterdaySeconds, 30);
  assert.equal(comparison.todayUniqueSeconds, 30);
  assert.equal(comparison.yesterdayUniqueSeconds, 30);
  console.log("DVT Tehran midnight, overlap, deduplication and future-entry checks passed");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
