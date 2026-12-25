import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken, hashPassword } from "../src/lib/auth";
import { middleware } from "../src/middleware";
import { GET as getAnalytics } from "../src/app/api/admin/analytics/route";
import { GET as getPerformance } from "../src/app/api/admin/performance/route";
import { GET as getUsers, POST as postUser, PUT as putUser } from "../src/app/api/admin/users/route";
import { GET as getPhotos, DELETE as deletePhoto } from "../src/app/api/admin/clinical-photos/route";
import { GET as getBackups } from "../src/app/api/admin/backups/route";
import { GET as getSystemHealth } from "../src/app/api/admin/system-health/route";
import { POST as postSchedule } from "../src/app/api/admin/schedules/route";
import { GET as getHr, POST as postHr } from "../src/app/api/hr/route";
import { GET as getDvtSummary } from "../src/app/api/dvt/summary/route";
import { GET as getDvtSessions } from "../src/app/api/dvt/sessions/route";
import { GET as getDvtMeasurements } from "../src/app/api/dvt/measurements/route";
import { POST as postVitals } from "../src/app/api/nurse/vitals/route";
import { formatTimerClock, formatTimerClockFa } from "../src/lib/duration";
import { computePerformanceTiming, formatTimingDiffFa, type PerformanceData } from "../src/lib/performance";
import { resolveTehranDateRange } from "../src/lib/dvt";
import { tehranMoment, tehranTodayISO } from "../src/lib/jalali";

async function main() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests."), "Must use isolated test DB");

  const mkUser = async (role: "ADMIN" | "NURSE" | "VIEWER", username: string, fullName: string) => {
    const user = await prisma.user.create({
      data: {
        role,
        username,
        fullName,
        passwordHash: await hashPassword("Pass1234!"),
        isActive: true,
      },
    });
    const token = await signToken({ id: user.id, username: user.username, fullName: user.fullName, role }, user.updatedAt);
    return { ...user, token };
  };

  const admin1 = await mkUser("ADMIN", "admin_v258_1", "مدیر یک");
  const admin2 = await mkUser("ADMIN", "admin_v258_2", "مدیر دو");
  const nurse1 = await mkUser("NURSE", "nurse_v258_1", "محمد");
  const nurse2 = await mkUser("NURSE", "nurse_v258_2", "مریم");
  const viewer1 = await mkUser("VIEWER", "viewer_v258_1", "مشاهده‌گر");

  const mkReq = (path: string, token?: string, opts?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = { ...(opts?.headers || {}) };
    if (token) headers.cookie = `care_token=${token}`;
    if (opts?.body !== undefined && typeof opts.body !== "string") {
      headers["content-type"] = "application/json";
    }
    return new NextRequest(`http://localhost:3000${path}`, {
      method: opts?.method || "GET",
      headers,
      body: opts?.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
    });
  };

  // =========================================================================
  // A. AUTHORIZATION MATRIX (Anonymous, NURSE, VIEWER, ADMIN)
  // =========================================================================
  // Anonymous blocked from dashboard, performance, analytics, users, backups, system-health
  assert.equal((await middleware(mkReq("/dashboard"))).status, 307);
  assert.equal((await middleware(mkReq("/performance"))).status, 307);
  assert.equal((await getAnalytics(mkReq("/api/admin/analytics"))).status, 401);
  assert.equal((await getPerformance(mkReq("/api/admin/performance"))).status, 401);
  assert.equal((await getUsers(mkReq("/api/admin/users"))).status, 401);

  // NURSE allowed on /dashboard, /performance, /api/admin/analytics, /api/admin/performance, /api/admin/clinical-photos
  assert.equal((await middleware(mkReq("/dashboard", nurse1.token))).status, 200);
  assert.equal((await middleware(mkReq("/performance", nurse1.token))).status, 200);
  assert.equal((await middleware(mkReq("/api/admin/performance", nurse1.token))).status, 200);
  assert.equal((await getAnalytics(mkReq("/api/admin/analytics", nurse1.token))).status, 200);
  assert.equal((await getPerformance(mkReq("/api/admin/performance", nurse1.token))).status, 200);
  assert.equal((await getPhotos(mkReq("/api/admin/clinical-photos", nurse1.token))).status, 200);

  // NURSE denied on admin-only pages & APIs
  assert.equal((await middleware(mkReq("/users", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/backups", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/system-health", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/medical-documents", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/schedules", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/%73chedules", nurse1.token))).status, 307, "Percent-encoded /schedules blocked for NURSE");
  assert.equal((await middleware(mkReq("/%6dedications", nurse1.token))).status, 307, "Percent-encoded /medications blocked for NURSE");
  assert.equal((await middleware(mkReq("/%75sers", nurse1.token))).status, 307, "Percent-encoded /users blocked for NURSE");
  assert.equal((await middleware(mkReq("/medications", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/recipes", nurse1.token))).status, 307);
  assert.equal((await middleware(mkReq("/report", nurse1.token))).status, 307);

  // /login?expired=1 clears stale cookie and renders login without redirect loop
  const expiredLoginRes = await middleware(mkReq("/login?expired=1", nurse1.token));
  assert.equal(expiredLoginRes.status, 200, "/login?expired=1 must not redirect loop");
  assert(
    (expiredLoginRes.headers.get("set-cookie") || "").includes("care_token="),
    "/login?expired=1 must clear stale care_token cookie"
  );

  assert.equal((await getUsers(mkReq("/api/admin/users", nurse1.token))).status, 403);
  assert.equal((await putUser(mkReq("/api/admin/users", nurse1.token, { method: "PUT", body: { id: nurse2.id, role: "ADMIN" } }))).status, 403);
  assert.equal((await getBackups(mkReq("/api/admin/backups", nurse1.token))).status, 403);
  assert.equal((await getSystemHealth(mkReq("/api/admin/system-health", nurse1.token))).status, 403);
  assert([401, 403].includes((await postSchedule(mkReq("/api/admin/schedules", nurse1.token, { method: "POST", body: { title: "test" } }))).status), "NURSE denied on POST /api/admin/schedules");
  assert.equal((await getPhotos(mkReq("/api/admin/clinical-photos?deleted=1", nurse1.token))).status, 403);
  assert.equal((await deletePhoto(mkReq("/api/admin/clinical-photos", nurse1.token, { method: "DELETE", body: { id: "x", reason: "y" } }))).status, 403);

  // NURSE cannot access other employees' HR profiles or banking details
  const pNurse1 = await prisma.personnel.create({
    data: { userId: nurse1.id, firstName: "محمد", lastName: "یک", birth: "1990-01-01", start: "2024-01-01" },
  });
  const pNurse2 = await prisma.personnel.create({
    data: { userId: nurse2.id, firstName: "مریم", lastName: "دو", birth: "1991-01-01", start: "2024-01-01" },
  });
  const hrOther = await getHr(mkReq(`/api/hr?id=${pNurse2.id}`, nurse1.token));
  assert.equal(hrOther.status, 404, "NURSE must not view another employee's HR profile");
  const hrOwn = await getHr(mkReq(`/api/hr`, nurse1.token));
  assert.equal(hrOwn.status, 200);
  const hrOwnJson = await hrOwn.json();
  assert.equal(hrOwnJson.id, pNurse1.id);
  assert.deepEqual(hrOwnJson.accounts, [], "NURSE HR response must never expose bank accounts");

  // VIEWER preserves existing behavior: allowed on dashboard/analytics/schedules/meds, denied on performance & HR
  assert.equal((await middleware(mkReq("/dashboard", viewer1.token))).status, 200);
  assert.equal((await middleware(mkReq("/performance", viewer1.token))).status, 307);
  assert.equal((await getPerformance(mkReq("/api/admin/performance", viewer1.token))).status, 403);
  assert.equal((await getAnalytics(mkReq("/api/admin/analytics", viewer1.token))).status, 200);
  assert.equal((await getHr(mkReq("/api/hr", viewer1.token))).status, 403);

  // =========================================================================
  // B. ROLE MANAGEMENT, LAST-ADMIN CONCURRENCY, SESSION INVALIDATION, NO HASH LEAKAGE
  // =========================================================================
  // No password hash exposed in GET / POST / PUT /api/admin/users
  const usersListRes = await getUsers(mkReq("/api/admin/users", admin1.token));
  assert.equal(usersListRes.status, 200);
  const usersListBody = await usersListRes.text();
  assert(!usersListBody.includes("passwordHash"), "GET /api/admin/users must never expose passwordHash");

  // Promote NURSE -> ADMIN, verify audit log & session invalidation
  const promoteRes = await putUser(
    mkReq("/api/admin/users", admin1.token, {
      method: "PUT",
      body: { id: nurse2.id, role: "ADMIN" },
    })
  );
  assert.equal(promoteRes.status, 200);
  const promoteJson = await promoteRes.json();
  assert.equal(promoteJson.user.role, "ADMIN");
  assert(!("passwordHash" in promoteJson.user));

  // Verify UserRoleAudit + HrAudit recorded
  const roleAudits = await prisma.userRoleAudit.findMany({ where: { targetUserId: nurse2.id } });
  assert.equal(roleAudits.length, 1);
  assert.equal(roleAudits[0].actorId, admin1.id);
  assert.equal(roleAudits[0].previousRole, "NURSE");
  assert.equal(roleAudits[0].newRole, "ADMIN");
  const hrRoleAudits = await prisma.hrAudit.findMany({ where: { personId: pNurse2.id, action: "role_changed" } });
  assert.equal(hrRoleAudits.length, 1);
  assert.equal(hrRoleAudits[0].target, "NURSE->ADMIN");

  // Old NURSE token is immediately invalidated after promotion
  assert.equal((await getPerformance(mkReq("/api/admin/performance", nurse2.token))).status, 401);

  // Issue new ADMIN token for nurse2, verify elevated access, then downgrade back to NURSE
  const nurse2AsAdmin = await prisma.user.findUniqueOrThrow({ where: { id: nurse2.id } });
  const nurse2AdminTok = await signToken(
    { id: nurse2AsAdmin.id, username: nurse2AsAdmin.username, fullName: nurse2AsAdmin.fullName, role: "ADMIN" },
    nurse2AsAdmin.updatedAt
  );
  assert.equal((await getUsers(mkReq("/api/admin/users", nurse2AdminTok))).status, 200);

  // Downgrade ADMIN -> NURSE
  const demoteRes = await putUser(
    mkReq("/api/admin/users", admin1.token, { method: "PUT", body: { id: nurse2.id, role: "NURSE" } })
  );
  assert.equal(demoteRes.status, 200);
  // Stale ADMIN token MUST immediately lose elevated access!
  assert.equal((await getUsers(mkReq("/api/admin/users", nurse2AdminTok))).status, 401);
  assert.equal((await getBackups(mkReq("/api/admin/backups", nurse2AdminTok))).status, 401);

  // Change NURSE with existing HR profile -> VIEWER: HR profile preserved, VIEWER blocked from HR, ADMIN still sees it
  const toViewerRes = await putUser(
    mkReq("/api/admin/users", admin1.token, { method: "PUT", body: { id: nurse2.id, role: "VIEWER" } })
  );
  assert.equal(toViewerRes.status, 200);
  const nurse2ViewerRow = await prisma.user.findUniqueOrThrow({ where: { id: nurse2.id } });
  const nurse2ViewerTok = await signToken(
    { id: nurse2ViewerRow.id, username: nurse2ViewerRow.username, fullName: nurse2ViewerRow.fullName, role: "VIEWER" },
    nurse2ViewerRow.updatedAt
  );
  assert.equal((await getHr(mkReq("/api/hr", nurse2ViewerTok))).status, 403, "VIEWER cannot access own old HR profile");
  assert.equal((await getHr(mkReq(`/api/hr?id=${pNurse2.id}`, admin1.token))).status, 200, "ADMIN still sees historical HR profile");
  // Restore nurse2 to NURSE
  assert.equal((await putUser(mkReq("/api/admin/users", admin1.token, { method: "PUT", body: { id: nurse2.id, role: "NURSE" } }))).status, 200);

  // Concurrent removal of ALL active administrators (admin1 + admin2 simultaneously!)
  // Exactly ONE may succeed and the OTHER must fail with 409 so >= 1 active admin ALWAYS remains!
  const [raceA, raceB] = await Promise.all([
    putUser(mkReq("/api/admin/users", admin1.token, { method: "PUT", body: { id: admin1.id, role: "NURSE" } })),
    putUser(mkReq("/api/admin/users", admin2.token, { method: "PUT", body: { id: admin2.id, role: "NURSE" } })),
  ]);
  const activeAdminsAfterRace = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
  assert(activeAdminsAfterRace >= 1, `Concurrent downgrade must leave >= 1 active admin (got ${activeAdminsAfterRace})`);
  assert(
    [raceA.status, raceB.status].includes(409),
    `At least one concurrent last-admin downgrade must return 409 (got ${raceA.status}, ${raceB.status})`
  );

  // Identify surviving active admin and confirm direct demotion of last admin is rejected (409)
  const survivingAdmin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN", isActive: true } });
  const survivingToken = await signToken(
    { id: survivingAdmin.id, username: survivingAdmin.username, fullName: survivingAdmin.fullName, role: "ADMIN" },
    survivingAdmin.updatedAt
  );
  assert.equal(
    (await putUser(mkReq("/api/admin/users", survivingToken, { method: "PUT", body: { id: survivingAdmin.id, role: "NURSE" } }))).status,
    409,
    "Last active admin cannot be demoted"
  );
  assert.equal(
    (await putUser(mkReq("/api/admin/users", survivingToken, { method: "PUT", body: { id: survivingAdmin.id, isActive: false } }))).status,
    409,
    "Last active admin cannot be deactivated"
  );

  // =========================================================================
  // C. GLOBAL TODAY DEFAULTS & TEHRAN BOUNDARIES
  // =========================================================================
  const todayIso = tehranTodayISO();
  const defSpec = resolveTehranDateRange(undefined, undefined, undefined);
  assert.equal(defSpec.range, "today");
  assert.equal(defSpec.fromIso, todayIso);
  assert.equal(defSpec.toIso, todayIso);
  assert.equal(defSpec.dayCount, 1);

  const defAnalytics = await (await getAnalytics(mkReq("/api/admin/analytics", survivingToken))).json();
  assert.equal(defAnalytics.range, "today");
  assert.equal(defAnalytics.fromIso, todayIso);
  assert.equal(defAnalytics.toIso, todayIso);

  const defDvtSum = await (await getDvtSummary(mkReq("/api/dvt/summary", nurse1.token))).json();
  assert.equal(defDvtSum.range, "today");
  assert.equal(defDvtSum.fromIso, todayIso);

  const defDvtMeas = await (await getDvtMeasurements(mkReq("/api/dvt/measurements", nurse1.token))).json();
  assert.equal(defDvtMeas.range, "today");

  // Historical records remain accessible with explicit custom / 30d / all
  const histDvtSum = await (await getDvtSummary(mkReq("/api/dvt/summary?range=30d", nurse1.token))).json();
  assert.equal(histDvtSum.range, "30d");
  // Jalali New Year / Esfand-Farvardin boundary (2026-03-20 -> 1404/12/29, 2026-03-21 -> 1405/01/01)
  const jalaliBoundary = resolveTehranDateRange("custom", "2026-03-20", "2026-03-21");
  assert.equal(jalaliBoundary.dayCount, 2);
  assert.equal(jalaliBoundary.fromIso, "2026-03-20");
  assert.equal(jalaliBoundary.toIso, "2026-03-21");

  // =========================================================================
  // D. DURATION FORMATTING, TIMING DIFFERENCES, PERFORMANCE REPORT & LAXATIVE
  // =========================================================================
  // Exact duration boundaries (Section 10)
  assert.equal(formatTimerClockFa(5), "۰۰:۰۵");
  assert.equal(formatTimerClockFa(65), "۰۱:۰۵");
  assert.equal(formatTimerClockFa(754), "۱۲:۳۴");
  assert.equal(formatTimerClockFa(2700), "۴۵:۰۰");
  assert.equal(formatTimerClockFa(3599), "۵۹:۵۹");
  assert.equal(formatTimerClockFa(3600), "۰۱:۰۰:۰۰");
  assert.equal(formatTimerClockFa(4510), "۰۱:۱۵:۱۰");
  assert.equal(formatTimerClock(3600), "01:00:00");

  // Exact timing difference examples (Section 8)
  const dayTehran = tehranMoment("2026-05-10T08:00:00+03:30");
  const atTehran = (iso: string) => tehranMoment(iso).valueOf();
  const tEarly = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "08:00",
    completedAt: atTehran("2026-05-10T07:45:00+03:30"),
  });
  assert.equal(tEarly.minutes, -15);
  assert.equal(tEarly.status, "early");
  assert.equal(tEarly.label, "۱۵ دقیقه زودتر");

  const tOnTime = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "08:00",
    completedAt: atTehran("2026-05-10T08:00:35+03:30"),
  });
  assert.equal(tOnTime.minutes, 0);
  assert.equal(tOnTime.status, "on_time");
  assert.equal(tOnTime.label, "به‌موقع");

  const tLate15 = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "08:00",
    completedAt: atTehran("2026-05-10T08:15:00+03:30"),
  });
  assert.equal(tLate15.minutes, 15);
  assert.equal(tLate15.status, "late");
  assert.equal(tLate15.label, "۱۵ دقیقه تأخیر");

  const tLate90 = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "08:00",
    completedAt: atTehran("2026-05-10T09:30:00+03:30"),
  });
  assert.equal(tLate90.minutes, 90);
  assert.equal(tLate90.label, "۱ ساعت و ۳۰ دقیقه تأخیر");

  // Overnight completion across Tehran midnight (scheduled 23:30 Day 1, completed 00:15 Day 2 -> +45 min late)
  const day1StartMs = tehranMoment("2026-05-10T00:00:00+03:30").valueOf();
  const tOvernightWithKey = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "23:30",
    occurrenceKey: JSON.stringify(["sched1", day1StartMs, "daily"]),
    completedAt: atTehran("2026-05-11T00:15:00+03:30"),
  });
  assert.equal(tOvernightWithKey.minutes, 45);
  assert.equal(tOvernightWithKey.label, "۴۵ دقیقه تأخیر");

  const tOvernightNoKey = computePerformanceTiming({
    scheduled: true,
    kind: "medication",
    occurrenceTime: "23:30",
    completedAt: atTehran("2026-05-11T00:15:00+03:30"),
  });
  assert.equal(tOvernightNoKey.minutes, 45);

  // DVT uses startedAt, NOT completedAt (scheduled 12:25, started 12:30, finished 12:42:34 -> +5 min late)
  const tDvt = computePerformanceTiming({
    scheduled: true,
    kind: "dvt_timer",
    occurrenceTime: "12:25",
    startedAt: atTehran("2026-05-10T12:30:00+03:30"),
    completedAt: atTehran("2026-05-10T12:42:34+03:30"),
  });
  assert.equal(tDvt.minutes, 5);
  assert.equal(tDvt.label, "۵ دقیقه تأخیر");

  // Ad-hoc activity never invents timing; legacy scheduled record without occurrenceTime never invents timing
  assert.equal(computePerformanceTiming({ scheduled: false, kind: "blood_sugar", completedAt: dayTehran.valueOf() }).label, "");
  assert.equal(computePerformanceTiming({ scheduled: true, kind: "medication", occurrenceTime: null, completedAt: dayTehran.valueOf() }).label, "");
  assert.equal(formatTimingDiffFa(null).label, "");

  // End-to-end Performance API check with real rows: medication code, DVT MM:SS + start timing,
  // blood sugar with mealTag, blood pressure, laxative quantity, and purchase isolation for NURSE
  const med27 = await prisma.medication.create({
    data: { nameFa: "متفورمین", boxNumber: "27", dosage: "500mg", unit: "عدد", stockCount: 30, isActive: true },
  });
  const schedMed = await prisma.schedule.create({
    data: { itemType: "medication", category: "medication", title: "کد ۲۷ - متفورمین", targetTime: "08:00", medicationId: med27.id },
  });
  const nowStart = tehranMoment().startOf("day");
  const medTime = nowStart.clone().hour(8).minute(15).toDate();
  await prisma.taskLog.create({
    data: {
      scheduleId: schedMed.id,
      medicationId: med27.id,
      taskTitle: "کد ۲۷ - متفورمین",
      nurseId: nurse1.id,
      completedAt: medTime,
      occurrenceTime: "08:00",
      notes: "بعد از صبحانه",
      status: "DONE",
    },
  });

  // Purchase record (must be visible to ADMIN, COMPLETELY hidden from NURSE!)
  const buyHist = await prisma.medicationHistory.create({
    data: {
      medicationId: med27.id,
      medicationName: "کد ۲۷ - متفورمین",
      actionType: "RESTOCKED",
      description: "خرید داروی محرمانه داروخانه نمونه",
      performedBy: survivingAdmin.fullName,
      detailsJson: JSON.stringify({ amount: 20, pharmacy: "داروخانه نمونه" }),
      createdAt: nowStart.clone().hour(9).minute(0).toDate(),
    },
  });
  await prisma.taskLog.create({
    data: {
      restockHistoryId: buyHist.id,
      medicationId: med27.id,
      taskTitle: "خرید داروی کد ۲۷ - متفورمین",
      nurseId: nurse1.id,
      completedAt: nowStart.clone().hour(9).minute(0).toDate(),
      notes: "خرید و شارژ موجودی دارو",
      status: "DONE",
    },
  });

  // Scheduled DVT session (754s = ۱۲:۳۴, scheduled 12:25, started 12:30 -> ۵ دقیقه تأخیر)
  const schedDvt = await prisma.schedule.create({
    data: { itemType: "dvt_care", category: "dvt_care", title: "مراقبت DVT", targetTime: "12:25", legSide: "right" },
  });
  const dvtStart = nowStart.clone().hour(12).minute(30).toDate();
  const dvtEnd = new Date(dvtStart.getTime() + 754_000);
  const dvtLog = await prisma.taskLog.create({
    data: {
      scheduleId: schedDvt.id,
      taskTitle: "مراقبت DVT",
      nurseId: nurse2.id,
      startedById: nurse2.id,
      startedAt: dvtStart,
      completedAt: dvtEnd,
      durationSeconds: 754,
      legSide: "right",
      occurrenceTime: "12:25",
      timerId: "tmr-v258-1",
      status: "DONE",
    },
  });
  await prisma.dvtSession.create({
    data: {
      timerId: "tmr-v258-1",
      taskLogId: dvtLog.id,
      scheduleId: schedDvt.id,
      status: "COMPLETED",
      legSide: "right",
      taskTitle: "مراقبت DVT",
      occurrenceTime: "12:25",
      starterId: nurse2.id,
      finisherId: nurse2.id,
      startedAt: dvtStart,
      endedAt: dvtEnd,
      durationSeconds: 754,
    },
  });

  // Blood sugar with mealTag = fasting + Laxative with explicit quantity (2 ساشه)
  await postVitals(
    mkReq("/api/nurse/vitals", nurse1.token, {
      method: "POST",
      body: { type: "blood_sugar", valueNum: 125, mealTag: "fasting" },
    })
  );
  const laxRes = await postVitals(
    mkReq("/api/nurse/vitals", nurse1.token, {
      method: "POST",
      body: {
        type: "laxative",
        valueNum: 2,
        laxativeGiven: "پودر پیدرولاکس",
        extraData: { amount: 2, unit: "ساشه", notes: "در یک لیوان آب" },
      },
    })
  );
  assert.equal(laxRes.status, 200);

  // Query as ADMIN (default range = today)
  const adminPerf: PerformanceData = await (
    await getPerformance(mkReq("/api/admin/performance", survivingToken))
  ).json();
  assert.equal(adminPerf.canViewPurchases, true);
  assert.equal(adminPerf.counts.purchase, 1, "ADMIN sees purchase count");

  const medRow = adminPerf.rows.find((r) => r.kind === "medication");
  assert(medRow, "Medication row present");
  assert.equal(medRow.group, "دارو");
  assert.equal(medRow.subgroup, "کد ۲۷");
  assert.equal(medRow.displayTitle, "متفورمین");
  assert.equal(medRow.displayNote, "بعد از صبحانه");
  assert.equal(medRow.timingLabel, "۱۵ دقیقه تأخیر");
  assert.equal(medRow.actor, "محمد");

  const dvtRow = adminPerf.rows.find((r) => r.kind === "dvt_timer");
  assert(dvtRow, "DVT row present");
  assert.equal(dvtRow.group, "DVT");
  assert.equal(dvtRow.subgroup, "پای راست");
  assert.equal(dvtRow.value, "۱۲:۳۴");
  assert.equal(dvtRow.valueDir, "ltr");
  assert.equal(dvtRow.timingLabel, "۵ دقیقه تأخیر");

  const sugarRow = adminPerf.rows.find((r) => r.kind === "blood_sugar");
  assert(sugarRow, "Blood sugar row present");
  assert.equal(sugarRow.group, "سنجش بالینی");
  assert.equal(sugarRow.subgroup, "قند خون");
  assert.equal(sugarRow.displayTitle, "");
  assert.equal(sugarRow.displayNote, "ناشتا");
  assert.equal(sugarRow.value, "125 mg/dL");
  assert.equal(sugarRow.timingLabel, "");

  const laxRow = adminPerf.rows.find((r) => r.kind === "laxative");
  assert(laxRow, "Laxative row present");
  assert.equal(laxRow.group, "ملین");
  assert.equal(laxRow.subgroup, "پودر پیدرولاکس");
  assert.equal(laxRow.value, "۲ ساشه");
  assert.equal(laxRow.displayNote, "در یک لیوان آب");

  // Legacy pre-restockHistoryId purchase TaskLog (identified only via notes) must also stay hidden from NURSE
  await prisma.taskLog.create({
    data: {
      medicationId: med27.id,
      taskTitle: "تأمین موجودی قدیمی",
      nurseId: admin1.id,
      completedAt: nowStart.clone().hour(9).minute(5).toDate(),
      notes: "خرید و شارژ موجودی دارو به میزان ۱۵ عدد",
      status: "DONE",
    },
  });

  // Query as NURSE: sees other nurses' clinical records, ZERO purchase exposure anywhere in payload!
  const nursePerf: PerformanceData = await (
    await getPerformance(mkReq("/api/admin/performance", nurse1.token))
  ).json();
  assert.equal(nursePerf.canViewPurchases, false);
  assert.equal(nursePerf.counts.purchase, undefined, "NURSE counts must not include purchase");
  assert(!nursePerf.rows.some((r) => r.kind === "purchase"), "NURSE rows must not include purchases");
  assert(!nursePerf.rows.some((r) => r.displayNote.includes("خرید و شارژ موجودی دارو") || r.title.includes("تأمین موجودی قدیمی")), "Legacy purchase note must not leak to NURSE");
  assert(!nursePerf.titles.some((t) => t.includes("خرید دارو")), "NURSE title options must not leak purchases");
  assert(nursePerf.rows.some((r) => r.actor === "مریم"), "NURSE can view clinical records by other nurses");
  assert.equal(
    (await getPerformance(mkReq("/api/admin/performance?kind=purchase", nurse1.token))).status,
    403,
    "NURSE explicitly querying kind=purchase must get 403"
  );

  // Confirm DVT sessions default range = today returns today's session cleanly
  const dvtSessRes = await (await getDvtSessions(mkReq("/api/dvt/sessions", nurse1.token))).json();
  assert(dvtSessRes.total >= 1, "DVT sessions today returns today's session");

  console.log("CARE v2.5.8 comprehensive release verification passed (all authorization, role, today-default, timing, duration, laxative, and isolation assertions)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
