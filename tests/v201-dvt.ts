// Isolated V2.0.1 regression tests: duration formatter, dual-leg schedules, ad-hoc DVT classification,
// starter/finisher permissions, VIEWER server-side guards, dvt_measurement, and recovery script idempotency.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { formatDurationFa, formatDurationSummaryFa } from "../src/lib/duration";
import { POST as postTimer } from "../src/app/api/nurse/dvt-timer/route";
import { GET as getTimeline } from "../src/app/api/nurse/timeline/route";
import { POST as postComplete } from "../src/app/api/nurse/tasks/complete/route";
import { POST as postVitals } from "../src/app/api/nurse/vitals/route";
import { PUT as putEdit } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as postUndo } from "../src/app/api/nurse/tasks/undo/route";

let checks = 0;
function eq(actual: unknown, expected: unknown, reason: string) {
  assert.deepEqual(actual, expected, reason);
  checks++;
}

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"), "Requires disposable /tmp DB");
  const dbPath = url.slice(5);

  // 1. Canonical Persian duration formatter
  eq(formatDurationFa(0), "۰ ثانیه", "0s");
  eq(formatDurationFa(30), "۳۰ ثانیه", "30s");
  eq(formatDurationFa(900), "۱۵ دقیقه", "15m");
  eq(formatDurationFa(3600), "۱ ساعت", "60m");
  eq(formatDurationFa(4500), "۱ ساعت و ۱۵ دقیقه", "75m");
  eq(formatDurationFa(9240), "۲ ساعت و ۳۴ دقیقه", "154m");
  eq(formatDurationFa(6375), "۱ ساعت و ۴۶ دقیقه و ۱۵ ثانیه", "exact seconds");
  eq(formatDurationFa(6375, { omitSecondsAtHour: true }), "۱ ساعت و ۴۶ دقیقه", "compact hour");
  eq(formatDurationSummaryFa(0), "۰ دقیقه", "summary 0");
  eq(formatDurationSummaryFa(45), "۴۵ ثانیه", "summary < 1m");
  eq(formatDurationSummaryFa(9240), "۲ ساعت و ۳۴ دقیقه", "summary 154m");

  const suffix = crypto.randomUUID().slice(0, 8);
  const mkUser = async (role: "ADMIN" | "NURSE" | "VIEWER", name: string) => {
    const row = await prisma.user.create({
      data: { username: `${role.toLowerCase()}_${name}_${suffix}`, role, passwordHash: "x", fullName: name },
    });
    return { ...row, token: await signToken({ ...row, role }, row.updatedAt) };
  };
  const nurse1 = await mkUser("NURSE", "پرستار یک");
  const nurse2 = await mkUser("NURSE", "پرستار دو");
  const viewer = await mkUser("VIEWER", "مشاهده‌گر");
  const admin = await mkUser("ADMIN", "مدیر");

  const authReq = (path: string, token: string, method = "GET", body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  // 2. Server-side defense-in-depth VIEWER 403 guards on 4 nurse mutation routes
  eq((await postComplete(authReq("/api/nurse/tasks/complete", viewer.token, "POST", { taskTitle: "t" }))).status, 403, "VIEWER blocked on complete");
  eq((await postVitals(authReq("/api/nurse/vitals", viewer.token, "POST", { type: "water_intake", valueNum: 200 }))).status, 403, "VIEWER blocked on vitals");
  eq((await putEdit(authReq("/api/nurse/tasks/edit-log", viewer.token, "PUT", { taskLogId: "x", notes: "y" }))).status, 403, "VIEWER blocked on edit-log");
  eq((await postUndo(authReq("/api/nurse/tasks/undo", viewer.token, "POST", { taskLogId: "x" }))).status, 403, "VIEWER blocked on undo");

  // 3. dvt_measurement vital type accepted for NURSE
  const measRes = await postVitals(authReq("/api/nurse/vitals", nurse1.token, "POST", {
    type: "dvt_measurement",
    valueNum: 38.5,
    valueText: "دور ساق پای راست ۳۸.۵ سانتی‌متر",
    extraData: { legSide: "right", site: "calf" },
  }));
  eq(measRes.status, 200, "dvt_measurement accepted");

  // 4. Same-schedule legSide="both" expands into independent right & left slots
  const bothSched = await prisma.schedule.create({
    data: {
      itemType: "vital",
      category: "vital",
      vitalType: "dvt_care",
      legSide: "both",
      title: `بالا بردن پا ${suffix}`,
      targetTime: "10:00",
    },
  });
  const tlBefore = await (await getTimeline(authReq("/api/nurse/timeline", nurse1.token))).json();
  const bothSlotsBefore = tlBefore.schedules.filter((s: any) => s.scheduleId === bothSched.id);
  eq(bothSlotsBefore.length, 2, "both schedule emits 2 independent leg slots");
  eq(bothSlotsBefore.map((s: any) => s.targetLegSide).sort(), ["left", "right"], "right and left targetLegSide");

  // Complete right leg only -> left leg must stay PENDING!
  const rStart = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "START", scheduleId: bothSched.id, occurrenceTime: "10:00", legSide: "right", emergencyReason: "تست راست",
  }))).json();
  eq(rStart.active, true, "right slot started");
  const rStop = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse2.token, "POST", {
    action: "STOP", timerId: rStart.timer.id,
  }))).json();
  eq(rStop.success, true, "right slot stopped by nurse2");

  const tlAfterRight = await (await getTimeline(authReq("/api/nurse/timeline", nurse1.token))).json();
  const slotsAfterRight = tlAfterRight.schedules.filter((s: any) => s.scheduleId === bothSched.id);
  eq(slotsAfterRight.find((s: any) => s.targetLegSide === "right").isCompleted, true, "right slot completed");
  eq(slotsAfterRight.find((s: any) => s.targetLegSide === "left").isCompleted, false, "left slot remains pending");

  // Complete left leg -> both slots completed independently
  const lStart = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "START", scheduleId: bothSched.id, occurrenceTime: "10:00", legSide: "left", emergencyReason: "تست چپ",
  }))).json();
  const lStop = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "STOP", timerId: lStart.timer.id,
  }))).json();
  eq(lStop.success, true, "left slot stopped");

  const tlAfterBoth = await (await getTimeline(authReq("/api/nurse/timeline", nurse1.token))).json();
  const slotsAfterBoth = tlAfterBoth.schedules.filter((s: any) => s.scheduleId === bothSched.id);
  eq(slotsAfterBoth.filter((s: any) => s.isCompleted).length, 2, "both legs completed independently");

  // 5. Cross-user starter permission on edit-log and undo
  const starterEdit = await putEdit(authReq("/api/nurse/tasks/edit-log", nurse1.token, "PUT", {
    taskLogId: rStop.taskLog.id, valueNum: 180, notes: "تصحیح توسط شروع‌کننده",
  }));
  eq(starterEdit.status, 409, "longer duration needs confirmation");
  const {confirmStart} = await starterEdit.json();
  const confirmedEdit = await putEdit(authReq("/api/nurse/tasks/edit-log", nurse1.token, "PUT", {
    taskLogId: rStop.taskLog.id, valueNum: 180, notes: "تصحیح توسط شروع‌کننده", confirmStart,
  }));
  eq(confirmedEdit.status, 200, "starter nurse can edit cross-user DVT completion");
  const starterUndo = await postUndo(authReq("/api/nurse/tasks/undo", nurse1.token, "POST", {
    taskLogId: rStop.taskLog.id,
  }));
  eq(starterUndo.status, 200, "starter nurse can undo cross-user DVT completion");

  // 6. Ad-hoc DVT unusedLog with custom Persian title (no "DVT" substring) still gets vitalType="dvt_timer"
  const adhocStart = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "START", taskTitle: "پای چپ جوارب تد", legSide: "left", emergencyReason: "تست موردی",
  }))).json();
  const adhocStop = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "STOP", timerId: adhocStart.timer.id,
  }))).json();
  const tlAdhoc = await (await getTimeline(authReq("/api/nurse/timeline", nurse1.token))).json();
  const adhocCard = tlAdhoc.schedules.find((s: any) => s.taskLogId === adhocStop.taskLog.id);
  eq(adhocCard?.vitalType, "dvt_timer", "ad-hoc custom-title DVT gets vitalType=dvt_timer");
  eq(adhocCard?.category, "vital", "ad-hoc custom-title DVT gets category=vital");
  eq(adhocCard?.legSide, "left", "ad-hoc custom-title DVT preserves legSide");

  // 7. Controlled historical recovery script (dry-run, apply, idempotency, discrepancy check)
  const photo = await prisma.clinicalNote.create({
    data: { nurseId: nurse1.id, category: "dvt_leg", noteText: "عکس تست بازیابی", photoUrl: "/api/photos/test_rec.jpg", legSide: "right" },
  });
  const recTimerStart = await (await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "START", taskTitle: "پای راست بالا", legSide: "right", photoNoteId: photo.id,
  }))).json();
  const recTimerId = recTimerStart.timer.id;
  // Backdate START by 100 minutes so CANCEL has exact realistic elapsed ms
  const startedMs = Date.now() - 6000_560;
  await prisma.activeTimer.update({ where: { id: recTimerId }, data: { startTime: new Date(startedMs) } });
  await prisma.timerEvent.update({ where: { timerId_action: { timerId: recTimerId, action: "START" } }, data: { startedAt: new Date(startedMs), createdAt: new Date(startedMs) } });
  const cancelRes = await postTimer(authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
    action: "CANCEL", timerId: recTimerId, cancelReason: "شروع اشتباه",
  }));
  eq(cancelRes.status, 200, "setup accidental cancel");
  // Set exact CANCEL timestamp (+6375560 ms) to test exact millisecond floor (= 6375s)
  const cancelledMs = startedMs + 6375_560;
  await prisma.timerEvent.update({ where: { timerId_action: { timerId: recTimerId, action: "CANCEL" } }, data: { createdAt: new Date(cancelledMs) } });

  // Dry-run
  const dryOut = JSON.parse(execFileSync("python3", [
    "scripts/recover_cancelled_dvt.py", dbPath,
    "--timer-ids", recTimerId,
    "--operator-id", admin.id,
  ], { encoding: "utf-8" }));
  eq(dryOut.mode, "DRY_RUN", "default mode is DRY_RUN");
  eq(dryOut.plannedCount, 1, "dry-run plans 1 recovery");
  eq(dryOut.planned[0].durationSeconds, 6375, "exact millisecond floor duration");
  eq(await prisma.taskLog.count({ where: { timerId: recTimerId } }), 0, "dry-run makes zero DB writes");

  // Apply
  const applyOut = JSON.parse(execFileSync("python3", [
    "scripts/recover_cancelled_dvt.py", dbPath,
    "--timer-ids", recTimerId,
    "--operator-id", admin.id,
    "--apply",
  ], { encoding: "utf-8" }));
  eq(applyOut.mode, "APPLY", "apply mode ran");
  eq(applyOut.appliedCount, 1, "applied 1 recovery");
  const recTask = await prisma.taskLog.findUniqueOrThrow({ where: { timerId: recTimerId } });
  eq(recTask.durationSeconds, 6375, "recovered TaskLog durationSeconds");
  eq(recTask.completedAt.getTime(), cancelledMs, "recovered TaskLog preserves historical completion timestamp");
  eq(recTask.startedAt?.getTime(), startedMs, "recovered TaskLog preserves historical start timestamp");
  eq(recTask.recoveredById, admin.id, "recoveredById records operator separately");
  eq(recTask.nurseId, nurse1.id, "original finisher preserved");
  eq(recTask.startedById, nurse1.id, "original starter preserved");
  const recNote = await prisma.clinicalNote.findUniqueOrThrow({ where: { id: photo.id } });
  eq(recNote.taskLogId, recTask.id, "photo ClinicalNote linked to recovered TaskLog");
  eq(await prisma.timerEvent.count({ where: { timerId: recTimerId, action: "CANCEL" } }), 1, "original CANCEL preserved");
  eq(await prisma.timerEvent.count({ where: { timerId: recTimerId, action: "RECOVER" } }), 1, "explicit RECOVER audit event created");
  eq(await prisma.timerEvent.count({ where: { timerId: recTimerId, action: "STOP" } }), 0, "no misleading synthetic STOP created");

  // Idempotency (second run)
  const rerunOut = JSON.parse(execFileSync("python3", [
    "scripts/recover_cancelled_dvt.py", dbPath,
    "--timer-ids", recTimerId,
    "--operator-id", admin.id,
    "--apply",
  ], { encoding: "utf-8" }));
  eq(rerunOut.appliedCount, 0, "second recovery run applies 0");
  eq(rerunOut.alreadyRecoveredCount, 1, "second run reports ALREADY_RECOVERED");
  eq(await prisma.taskLog.count({ where: { timerId: recTimerId } }), 1, "no duplicate TaskLog on rerun");

  console.log(`V2.0.1 DVT regression tests passed (${checks} checks)`);
}

main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
