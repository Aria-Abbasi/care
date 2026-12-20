// Isolated V2.1.0 Canonical DvtSession backend, analytics, and API test suite.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { tehranMoment } from "../src/lib/jalali";
import {
  buildDvtSummary,
  computeUniqueElapsedSeconds,
  resolveTehranDateRange,
} from "../src/lib/dvt";
import { POST as postTimer } from "../src/app/api/nurse/dvt-timer/route";
import { PUT as putEditLog } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as postUndo } from "../src/app/api/nurse/tasks/undo/route";
import { GET as getDvtSummary } from "../src/app/api/dvt/summary/route";
import {
  GET as getDvtSessions,
  POST as postDvtSessions,
} from "../src/app/api/dvt/sessions/route";
import { POST as postRecoverSession } from "../src/app/api/dvt/sessions/[id]/recover/route";
import {
  GET as getDvtMeasurements,
  POST as postDvtMeasurements,
} from "../src/app/api/dvt/measurements/route";
import { GET as getAnalytics } from "../src/app/api/admin/analytics/route";

let checks = 0;
function eq(actual: unknown, expected: unknown, reason: string) {
  assert.deepEqual(actual, expected, reason);
  checks++;
}
function ok(condition: unknown, reason: string) {
  assert.ok(condition, reason);
  checks++;
}

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(
    url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"),
    "Requires disposable /tmp DB"
  );

  // 1. Pure interval-union & Tehran date-range unit tests
  const baseMs = Date.UTC(2026, 4, 1, 8, 0, 0);
  eq(
    computeUniqueElapsedSeconds([
      { startMs: baseMs, endMs: baseMs + 1800_000 },
      { startMs: baseMs, endMs: baseMs + 1800_000 },
    ]),
    1800,
    "exact simultaneous 30-min right+left overlap = 1800s"
  );
  eq(
    computeUniqueElapsedSeconds([
      { startMs: baseMs, endMs: baseMs + 1800_000 },
      { startMs: baseMs + 900_000, endMs: baseMs + 2700_000 },
    ]),
    2700,
    "partial overlap merges accurately to 2700s"
  );
  eq(
    computeUniqueElapsedSeconds([
      { startMs: baseMs, endMs: baseMs + 1800_000 },
      { startMs: baseMs + 3600_000, endMs: baseMs + 5400_000 },
    ]),
    3600,
    "non-overlapping intervals sum to 3600s"
  );
  eq(
    computeUniqueElapsedSeconds([
      { startMs: baseMs, endMs: baseMs },
      { startMs: baseMs + 5000, endMs: baseMs + 1000 },
    ]),
    0,
    "invalid intervals produce 0s"
  );

  const range7d = resolveTehranDateRange("7d");
  eq(range7d.dayCount, 7, "7d range covers 7 Tehran days");
  const range30d = resolveTehranDateRange("30d");
  eq(range30d.dayCount, 30, "30d range covers 30 Tehran days");
  const rangeYest = resolveTehranDateRange("yesterday");
  eq(rangeYest.dayCount, 1, "yesterday range covers 1 Tehran day");
  const rangeCustom = resolveTehranDateRange("custom", "2026-05-01", "2026-05-05");
  eq(rangeCustom.dayCount, 5, "custom range covers exact inclusive days");
  eq(rangeCustom.fromIso, "2026-05-01", "custom fromIso");
  eq(rangeCustom.toIso, "2026-05-05", "custom toIso");

  // Users setup
  const suffix = crypto.randomUUID().slice(0, 8);
  const mkUser = async (role: "ADMIN" | "NURSE" | "VIEWER", name: string) => {
    const row = await prisma.user.create({
      data: {
        username: `${role.toLowerCase()}_${suffix}_${Math.random().toString(36).slice(2, 6)}`,
        role,
        passwordHash: "x",
        fullName: name,
      },
    });
    return { ...row, token: await signToken({ ...row, role }, row.updatedAt) };
  };

  const admin = await mkUser("ADMIN", "مدیر سیستم");
  const nurse1 = await mkUser("NURSE", "پرستار سارا");
  const nurse2 = await mkUser("NURSE", "پرستار مریم");
  const viewer = await mkUser("VIEWER", "مشاهده‌گر خانواده");

  const authReq = (path: string, token: string, method = "GET", body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  // 2. DvtSession transactional sync: START -> STOP -> EDIT -> UNDO
  const photo1 = await prisma.clinicalNote.create({
    data: {
      nurseId: nurse1.id,
      category: "dvt_leg",
      noteText: "عکس قبل از بالا بردن پای راست",
      photoUrl: "/api/photos/v210_right.jpg",
      legSide: "right",
    },
  });

  const startRes = await postTimer(
    authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
      action: "START",
      legSide: "right",
      taskTitle: "مراقبت DVT پای راست تست",
      photoNoteId: photo1.id,
    })
  );
  eq(startRes.status, 200, "START succeeds");
  const startedTimer = (await startRes.json()).timer;

  const runningSession = await prisma.dvtSession.findUniqueOrThrow({
    where: { timerId: startedTimer.id },
  });
  eq(runningSession.status, "RUNNING", "START creates DvtSession with RUNNING");
  eq(runningSession.starterId, nurse1.id, "START records starterId");
  eq(runningSession.photoNoteId, photo1.id, "START records photoNoteId");
  eq(runningSession.legSide, "right", "START records legSide");

  const stopRes = await postTimer(
    authReq("/api/nurse/dvt-timer", nurse2.token, "POST", {
      action: "STOP",
      timerId: startedTimer.id,
    })
  );
  eq(stopRes.status, 200, "STOP succeeds");
  const stopData = await stopRes.json();

  const stoppedSession = await prisma.dvtSession.findUniqueOrThrow({
    where: { timerId: startedTimer.id },
  });
  eq(stoppedSession.status, "COMPLETED", "STOP updates DvtSession to COMPLETED");
  eq(stoppedSession.finisherId, nurse2.id, "STOP records finisherId");
  eq(stoppedSession.taskLogId, stopData.taskLog.id, "STOP links taskLogId");
  eq(stoppedSession.vitalLogId, stopData.vital.id, "STOP links vitalLogId");
  eq(
    stoppedSession.originalDurationSeconds,
    stopData.elapsedSeconds,
    "STOP preserves originalDurationSeconds"
  );
  const origDur = stoppedSession.originalDurationSeconds;

  // EDIT sync: preserves originalDurationSeconds and appends to editHistoryJson
  const editRes = await putEditLog(
    authReq("/api/nurse/tasks/edit-log", nurse1.token, "PUT", {
      taskLogId: stopData.taskLog.id,
      confirmStart: {start:new Date(stoppedSession.endedAt!.getTime()-1200000).toISOString(),
        previous:stoppedSession.startedAt.toISOString(),end:stoppedSession.endedAt!.toISOString(),previousDuration:origDur},
      valueNum: 1200,
      notes: "تصحیح مدت زمان جلسه",
    })
  );
  eq(editRes.status, 200, "EDIT succeeds");
  const editedSession = await prisma.dvtSession.findUniqueOrThrow({
    where: { timerId: startedTimer.id },
  });
  eq(editedSession.durationSeconds, 1200, "EDIT updates DvtSession durationSeconds");
  eq(
    editedSession.originalDurationSeconds,
    origDur,
    "EDIT preserves originalDurationSeconds"
  );
  eq(editedSession.editedById, nurse1.id, "EDIT records editedById");
  ok(editedSession.editedAt !== null, "EDIT sets editedAt");
  const parsedEditHist = JSON.parse(editedSession.editHistoryJson || "[]");
  eq(parsedEditHist.length, 1, "EDIT appends to editHistoryJson");
  eq(parsedEditHist[0].newDurationSeconds, 1200, "editHistoryJson captures newDurationSeconds");

  // UNDO sync: sets UNDONE & nulls taskLogId/vitalLogId
  const undoRes = await postUndo(
    authReq("/api/nurse/tasks/undo", admin.token, "POST", {
      taskLogId: stopData.taskLog.id,
    })
  );
  eq(undoRes.status, 200, "UNDO succeeds");
  const undoneSession = await prisma.dvtSession.findUniqueOrThrow({
    where: { timerId: startedTimer.id },
  });
  eq(undoneSession.status, "UNDONE", "UNDO sets DvtSession status to UNDONE");
  eq(undoneSession.taskLogId, null, "UNDO clears taskLogId");
  eq(undoneSession.vitalLogId, null, "UNDO clears vitalLogId");

  // 3. CANCEL sync + ADMIN recovery + idempotency + RBAC
  const photoCancel = await prisma.clinicalNote.create({
    data: {
      nurseId: nurse1.id,
      category: "dvt_leg",
      noteText: "عکس جلسه لغو و بازیابی",
      photoUrl: "/api/photos/v210_recover.jpg",
      legSide: "left",
    },
  });
  const startCancel = (
    await (
      await postTimer(
        authReq("/api/nurse/dvt-timer", nurse1.token, "POST", {
          action: "START",
          legSide: "left",
          taskTitle: "مراقبت DVT پای چپ قابل بازیابی",
          photoNoteId: photoCancel.id,
        })
      )
    ).json()
  ).timer;

  // Existing recovery fixture intentionally overrides a duration. Move its
  // start into the past so that recovery never creates a future execution.
  const recoveryStart = tehranMoment().subtract(3, "days").hour(10).minute(0).second(0).millisecond(0).toDate();
  await prisma.activeTimer.update({ where: { id: startCancel.id }, data: { startTime: recoveryStart } });
  await prisma.dvtSession.update({ where: { timerId: startCancel.id }, data: { startedAt: recoveryStart } });
  await prisma.timerEvent.update({ where: { timerId_action: { timerId: startCancel.id, action: "START" } }, data: { startedAt: recoveryStart } });
  const cancelRes = await postTimer(
    authReq("/api/nurse/dvt-timer", nurse2.token, "POST", {
      action: "CANCEL",
      timerId: startCancel.id,
      cancelReason: "شروع اشتباه",
    })
  );
  eq(cancelRes.status, 200, "CANCEL succeeds");
  const cancelledSession = await prisma.dvtSession.findUniqueOrThrow({
    where: { timerId: startCancel.id },
  });
  eq(cancelledSession.status, "CANCELLED", "CANCEL sets DvtSession status to CANCELLED");
  eq(cancelledSession.cancelReason, "شروع اشتباه", "CANCEL stores cancelReason");
  eq(cancelledSession.finisherId, nurse2.id, "CANCEL stores finisherId");

  // Recovery RBAC: NURSE and VIEWER get 403
  eq(
    (
      await postRecoverSession(
        authReq(`/api/dvt/sessions/${cancelledSession.id}/recover`, nurse1.token, "POST", {
          reason: "بازیابی توسط پرستار غیرمجاز",
        }),
        { params: Promise.resolve({ id: cancelledSession.id }) }
      )
    ).status,
    403,
    "NURSE blocked on recover (403)"
  );
  eq(
    (
      await postRecoverSession(
        authReq(`/api/dvt/sessions/${cancelledSession.id}/recover`, viewer.token, "POST", {
          reason: "بازیابی توسط مشاهده‌گر غیرمجاز",
        }),
        { params: Promise.resolve({ id: cancelledSession.id }) }
      )
    ).status,
    403,
    "VIEWER blocked on recover (403)"
  );
  // Validation: reason < 3 chars -> 400
  eq(
    (
      await postRecoverSession(
        authReq(`/api/dvt/sessions/${cancelledSession.id}/recover`, admin.token, "POST", {
          reason: "ab",
        }),
        { params: Promise.resolve({ id: cancelledSession.id }) }
      )
    ).status,
    400,
    "recover rejects short reason (400)"
  );

  // ADMIN recovers with explicit override duration = 900s (15 min)
  const recRes = await postRecoverSession(
    authReq(`/api/dvt/sessions/${cancelledSession.id}/recover`, admin.token, "POST", {
      reason: "لغو سهوی توسط پرستار کشیک شب",
      durationSeconds: 900,
    }),
    { params: Promise.resolve({ id: cancelledSession.id }) }
  );
  eq(recRes.status, 200, "ADMIN recover succeeds");
  const recData = await recRes.json();
  eq(recData.session.status, "RECOVERED", "recovered session status is RECOVERED");
  eq(recData.session.recoveredById, admin.id, "recoveredById set to admin");
  eq(recData.session.durationSeconds, 900, "override duration applied on recovery");
  eq(
    (await prisma.clinicalNote.findUniqueOrThrow({ where: { id: photoCancel.id } })).taskLogId,
    recData.taskLog.id,
    "recovery links ClinicalNote.taskLogId"
  );
  eq(
    await prisma.timerEvent.count({ where: { timerId: startCancel.id, action: "RECOVER" } }),
    1,
    "recovery creates TimerEvent(action=RECOVER)"
  );

  // Idempotency: second recovery attempt returns 409
  const recAgain = await postRecoverSession(
    authReq(`/api/dvt/sessions/${cancelledSession.id}/recover`, admin.token, "POST", {
      reason: "تلاش مجدد بازیابی",
    }),
    { params: Promise.resolve({ id: cancelledSession.id }) }
  );
  eq(recAgain.status, 409, "second recover attempt returns 409 (idempotent)");

  // 4. Overlapping simultaneous right+left 30-min sessions + non-overlapping + unknown legacy
  // Place them on Tehran yesterday (clean slate day) so exact math is isolated!
  const yestNoon = tehranMoment().subtract(1, "day").hour(12).minute(0).second(0).millisecond(0).toDate();
  const yest1230 = new Date(yestNoon.getTime() + 1800_000);
  const yest1500 = new Date(yestNoon.getTime() + 3 * 3600_000);
  const yest1515 = new Date(yest1500.getTime() + 900_000);

  // Simultaneous right + left 30-min sessions on yesterday
  await prisma.dvtSession.create({
    data: {
      status: "COMPLETED",
      legSide: "right",
      taskTitle: "بالا بردن هم‌زمان پای راست",
      starterId: nurse1.id,
      finisherId: nurse1.id,
      startedAt: yestNoon,
      endedAt: yest1230,
      durationSeconds: 1800,
      originalDurationSeconds: 1800,
    },
  });
  await prisma.dvtSession.create({
    data: {
      status: "COMPLETED",
      legSide: "left",
      taskTitle: "بالا بردن هم‌زمان پای چپ",
      starterId: nurse1.id,
      finisherId: nurse1.id,
      startedAt: yestNoon,
      endedAt: yest1230,
      durationSeconds: 1800,
      originalDurationSeconds: 1800,
    },
  });
  // Non-overlapping 15-min right session later on yesterday
  await prisma.dvtSession.create({
    data: {
      status: "COMPLETED",
      legSide: "right",
      taskTitle: "بالا بردن عصر پای راست",
      starterId: nurse2.id,
      finisherId: nurse2.id,
      startedAt: yest1500,
      endedAt: yest1515,
      durationSeconds: 900,
      originalDurationSeconds: 900,
    },
  });
  // Legacy unknown session with missing endedAt (must NOT invent interval!)
  await prisma.dvtSession.create({
    data: {
      status: "COMPLETED",
      legSide: "unknown",
      taskTitle: "سابقه قدیمی نامشخص",
      starterId: nurse1.id,
      finisherId: nurse1.id,
      startedAt: new Date(yestNoon.getTime() + 5 * 3600_000),
      endedAt: null,
      durationSeconds: 600,
      originalDurationSeconds: 600,
      isLegacy: true,
    },
  });

  const yestSummary = await buildDvtSummary({ range: "yesterday" });
  eq(yestSummary.right.seconds, 2700, "yesterday right = 1800 + 900 = 2700s");
  eq(yestSummary.left.seconds, 1800, "yesterday left = 1800s");
  eq(yestSummary.unknown.seconds, 600, "yesterday unknown legacy = 600s");
  eq(yestSummary.combined.seconds, 5100, "yesterday combined = 2700 + 1800 + 600 = 5100s");
  eq(
    yestSummary.uniquePatientSeconds,
    2700,
    "yesterday uniquePatientSeconds = 1800 (overlap merged) + 900 (non-overlap) = 2700s (legacy not invented)"
  );
  eq(yestSummary.uniqueInsufficientCount, 1, "legacy session without endedAt counted in uniqueInsufficientCount");
  eq(yestSummary.overlapSeconds, 1800, "overlapSeconds accurately reports 1800s");
  eq(yestSummary.dailyChart.length, 1, "yesterday dailyChart has 1 day");

  // Verify 30d summary does NOT truncate dailyChart to 14 days
  const summary30 = await buildDvtSummary({ range: "30d" });
  eq(summary30.dailyChart.length, 30, "30d dailyChart includes all 30 days including zero-activity days");
  eq(summary30.undoneCount, 1, "undoneCount tracks undone session");
  eq(summary30.recoveredCount, 1, "recoveredCount tracks recovered session");
  ok(
    summary30.previousDayComparison.yesterdaySeconds === 5100,
    "previousDayComparison includes yesterday 5100s"
  );

  // 5. ADMIN manual historical DVT entry + RBAC
  const manualStart = tehranMoment().subtract(2, "days").hour(10).minute(0).second(0).millisecond(0).toDate();
  eq(
    (
      await postDvtSessions(
        authReq("/api/dvt/sessions", nurse1.token, "POST", {
          legSide: "right",
          startedAt: manualStart.toISOString(),
          durationSeconds: 1800,
          reason: "ثبت توسط پرستار",
        })
      )
    ).status,
    403,
    "NURSE blocked on manual session POST (403)"
  );
  eq(
    (
      await postDvtSessions(
        authReq("/api/dvt/sessions", viewer.token, "POST", {
          legSide: "right",
          startedAt: manualStart.toISOString(),
          durationSeconds: 1800,
          reason: "ثبت توسط مشاهده‌گر",
        })
      )
    ).status,
    403,
    "VIEWER blocked on manual session POST (403)"
  );
  eq(
    (
      await postDvtSessions(
        authReq("/api/dvt/sessions", admin.token, "POST", {
          legSide: "right",
          startedAt: manualStart.toISOString(),
          durationSeconds: 1800,
          reason: "کم",
        })
      )
    ).status,
    400,
    "manual POST rejects reason < 3 chars"
  );

  const manualRes = await postDvtSessions(
    authReq("/api/dvt/sessions", admin.token, "POST", {
      legSide: "right",
      taskTitle: "ثبت دستی پای راست پریروز",
      startedAt: manualStart.toISOString(),
      durationSeconds: 1800,
      reason: "ثبت جاافتاده شیفت صبح با تأیید سرپرستار",
      notes: "تورم کاهش یافته بود",
    })
  );
  eq(manualRes.status, 200, "ADMIN manual session POST succeeds");
  const manualData = await manualRes.json();
  eq(manualData.session.isManual, true, "manual session sets isManual=true");
  eq(manualData.session.status, "COMPLETED", "manual session status=COMPLETED");
  ok(manualData.taskLog?.id && manualData.vital?.id, "manual session atomically creates TaskLog & VitalLog");

  // 6. Unified history: linked photo+session = 1 item (zero duplication), standalone PHOTO_ONLY = 1 item
  const standalonePhoto = await prisma.clinicalNote.create({
    data: {
      nurseId: nurse2.id,
      category: "dvt_leg",
      noteText: "عکس مستقل بدون تایمر برای بررسی کبودی",
      photoUrl: "/api/photos/v210_standalone.jpg",
      legSide: "left",
    },
  });

  // All three roles can read GET /api/dvt/summary and GET /api/dvt/sessions
  for (const roleUser of [admin, viewer, nurse1]) {
    eq(
      (await getDvtSummary(authReq("/api/dvt/summary?range=30d", roleUser.token))).status,
      200,
      `${roleUser.role} can GET /api/dvt/summary`
    );
    eq(
      (await getDvtSessions(authReq("/api/dvt/sessions?range=all", roleUser.token))).status,
      200,
      `${roleUser.role} can GET /api/dvt/sessions`
    );
  }
  eq(
    (await getDvtSummary(authReq("/api/dvt/summary", ""))).status,
    401,
    "anonymous blocked on /api/dvt/summary (401)"
  );

  const histData = await (
    await getDvtSessions(authReq("/api/dvt/sessions?range=all&limit=50", admin.token))
  ).json();

  // Check linked photoCancel appears EXACTLY ONCE (inside recovered session, never duplicated as PHOTO_ONLY)
  const matchingCancelPhoto = histData.items.filter(
    (it: any) => it.photoNoteId === photoCancel.id
  );
  eq(matchingCancelPhoto.length, 1, "linked photo+session appears as exactly ONE unified item");
  eq(matchingCancelPhoto[0].kind, "SESSION", "linked item is SESSION");
  eq(matchingCancelPhoto[0].photoUrl, "/api/photos/v210_recover.jpg", "linked item carries photoUrl");

  // Check standalone photo appears as ONE PHOTO_ONLY item
  const matchingStandalone = histData.items.filter(
    (it: any) => it.photoNoteId === standalonePhoto.id
  );
  eq(matchingStandalone.length, 1, "standalone photo appears as 1 item");
  eq(matchingStandalone[0].kind, "PHOTO_ONLY", "standalone item kind is PHOTO_ONLY");

  // Test filtering: photo=only, source=manual, q=کبودی
  const photoOnlyRes = await (
    await getDvtSessions(authReq("/api/dvt/sessions?range=all&photo=only", viewer.token))
  ).json();
  eq(photoOnlyRes.items.length, 1, "photo=only returns only standalone photo");
  eq(photoOnlyRes.items[0].photoNoteId, standalonePhoto.id, "photo=only returns exact standalone photo");

  const manualFilterRes = await (
    await getDvtSessions(authReq("/api/dvt/sessions?range=all&source=manual", admin.token))
  ).json();
  eq(manualFilterRes.items.length, 1, "source=manual returns manual session");
  eq(manualFilterRes.items[0].id, manualData.session.id, "source=manual matches manual session id");

  const searchRes = await (
    await getDvtSessions(
      authReq(`/api/dvt/sessions?range=all&q=${encodeURIComponent("کبودي")}`, admin.token)
    )
  ).json();
  eq(searchRes.items.length, 1, "Persian-normalized search matches Arabic yeh against Persian yeh");

  // 7. dvt_measurement GET & POST + RBAC
  eq(
    (
      await postDvtMeasurements(
        authReq("/api/dvt/measurements", viewer.token, "POST", {
          valueCm: 38.5,
          legSide: "right",
          site: "calf",
        })
      )
    ).status,
    403,
    "VIEWER blocked on POST /api/dvt/measurements (403)"
  );
  eq(
    (await getDvtMeasurements(authReq("/api/dvt/measurements", viewer.token))).status,
    200,
    "VIEWER allowed on GET /api/dvt/measurements (200)"
  );
  eq(
    (
      await postDvtMeasurements(
        authReq("/api/dvt/measurements", nurse1.token, "POST", {
          valueCm: 5,
          legSide: "right",
          site: "calf",
        })
      )
    ).status,
    400,
    "measurement out-of-range rejected (400)"
  );

  const measPost = await postDvtMeasurements(
    authReq("/api/dvt/measurements", nurse1.token, "POST", {
      valueCm: 38.5,
      legSide: "right",
      site: "calf",
      notes: "اندازه‌گیری صبح",
    })
  );
  eq(measPost.status, 200, "NURSE POST /api/dvt/measurements returns 200");
  const measPostData = await measPost.json();
  eq(measPostData.measurement.valueCm, 38.5, "measurement valueCm persisted");
  eq(measPostData.measurement.legSide, "right", "measurement legSide persisted");
  eq(measPostData.measurement.site, "calf", "measurement site persisted");

  const measGet = await getDvtMeasurements(
    authReq("/api/dvt/measurements?legSide=right&site=calf", nurse1.token)
  );
  eq(measGet.status, 200, "NURSE GET /api/dvt/measurements returns 200");
  const measGetData = await measGet.json();
  eq(measGetData.measurements.length, 1, "filtered measurement returned");

  // 8. Analytics API backward compatibility + yesterday/custom range + bowelTimeline full Jalali date-time
  await prisma.vitalLog.create({
    data: {
      nurseId: nurse1.id,
      recordedAt: yestNoon,
      type: "bowel_movement",
      bowelGrade: "1_plus",
      valueText: "دفع عادی",
    },
  });

  const analyticsYestRes = await getAnalytics(
    authReq("/api/admin/analytics?range=yesterday", admin.token)
  );
  eq(analyticsYestRes.status, 200, "analytics supports range=yesterday");
  const analyticsYest = await analyticsYestRes.json();
  eq(analyticsYest.range, "yesterday", "analytics returns range=yesterday");
  eq(analyticsYest.dvtSummary.combined.seconds, 5100, "analytics embeds canonical dvtSummary");
  eq(analyticsYest.kpi.totalDvtMinutes, 85, "analytics kpi.totalDvtMinutes = Math.round(5100/60) = 85");
  eq(analyticsYest.dvtChart.length, 1, "analytics dvtChart populated for yesterday");
  eq(analyticsYest.dvtChart[0].rightMinutes, 45, "dvtChart has rightMinutes");
  eq(analyticsYest.dvtChart[0].leftMinutes, 30, "dvtChart has leftMinutes");
  eq(analyticsYest.dvtChart[0].unknownMinutes, 10, "dvtChart has unknownMinutes");
  eq(analyticsYest.dvtChart[0].uniqueMinutes, 45, "dvtChart has uniqueMinutes");
  eq(analyticsYest.dvtChart[0].totalCount, 4, "dvtChart has totalCount");
  ok(Array.isArray(analyticsYest.medicationPurchases), "analytics preserves medicationPurchases");
  ok(Array.isArray(analyticsYest.fluidBalanceChart), "analytics preserves fluidBalanceChart");
  ok(analyticsYest.bowelTimeline.length >= 1, "bowelTimeline populated");
  ok(
    analyticsYest.bowelTimeline[0].jalaliDateTime.includes("/") &&
      analyticsYest.bowelTimeline[0].jalaliDateTime.includes(":"),
    "bowelTimeline.jalaliDateTime includes full Jalali date and time"
  );

  // Custom range on analytics
  const yestIso = rangeYest.fromIso!;
  const analyticsCustomRes = await getAnalytics(
    authReq(`/api/admin/analytics?range=custom&from=${yestIso}&to=${yestIso}`, viewer.token)
  );
  eq(analyticsCustomRes.status, 200, "analytics supports custom from/to for VIEWER");
  const analyticsCustom = await analyticsCustomRes.json();
  eq(analyticsCustom.range, "custom", "analytics returns range=custom");
  eq(analyticsCustom.dvtSummary.combined.seconds, 5100, "analytics custom matches exact yesterday data");

  console.log(`V2.1.0 DVT backend/analytics/API tests passed (${checks} checks)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
