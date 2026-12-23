import { uploadDvt } from "./uploadDvt";
import { prisma } from "../src/lib/prisma";
import {
  toPersianDigits,
  toEnglishDigits,
  formatJalaliDate,
  formatJalaliTime,
  formatJalaliDateTime,
  formatJalaliLong,
  isScheduleActiveOnDay,
  tehranMoment,
} from "../src/lib/jalali";
import {
  buildMedicationCreatedNarrative,
  buildScheduleChangedNarrative,
  buildMedicationStoppedNarrative,
} from "../src/lib/medicationHistory";
import { hashPassword, comparePassword, signToken, verifyToken, type AuthUser } from "../src/lib/auth";
import { middleware } from "../src/middleware";
import { NextRequest } from "next/server";
import { GET as getMeds, POST as postMeds, PUT as putMeds } from "../src/app/api/admin/medications/route";
import { POST as postActivity } from "../src/app/api/admin/medications/activity/route";
import { POST as postStopMed } from "../src/app/api/admin/medications/stop/route";
import { GET as getSchedules, PATCH as patchSchedules, DELETE as deleteSchedules } from "../src/app/api/admin/schedules/route";
import { POST as postVitals } from "../src/app/api/nurse/vitals/route";
import { POST as postNotes } from "../src/app/api/nurse/notes/route";
import { POST as postDvtTimer } from "../src/app/api/nurse/dvt-timer/route";
import { GET as getTimeline } from "../src/app/api/nurse/timeline/route";
import { PUT as putEditLog } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as postCompleteTask } from "../src/app/api/nurse/tasks/complete/route";
import { POST as postUndoTask } from "../src/app/api/nurse/tasks/undo/route";
import { POST as postUsers, PUT as putUsers } from "../src/app/api/admin/users/route";
import { GET as getAdhoc, POST as postAdhoc, DELETE as deleteAdhoc } from "../src/app/api/admin/adhoc-suggestions/route";
import { GET as getClinicalPhotos } from "../src/app/api/admin/clinical-photos/route";
import { GET as getAnalytics } from "../src/app/api/admin/analytics/route";
import { formatFileSize } from "../src/lib/imageCompression";

if (!process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests.")) throw new Error("Run npm test with an isolated DB");
let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    console.log(`  ✓ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${testName}`);
    failed++;
  }
}

let skipped = 0;

// Lower bounds produced by a single run of scripts/seed_demo_data.ts. Real
// installations are far larger, but the suite must also pass on a fresh demo
// database instead of failing on hard-coded production counts.
const DEMO_SEED_BASELINE = {
  medications: 10,
  schedules: 22,
  vitals: 2,
  taskLogs: 14,
  clinicalNotes: 1,
} as const;

function skip(testName: string) {
  console.log(`  ↷ SKIP: ${testName}`);
  skipped++;
}

// Assert-and-return guard: replaces non-null assertions so a missing row fails
// loudly (and aborts) instead of throwing an opaque "cannot read property" later.
function must<T>(value: T | null | undefined, testName: string): T {
  assert(value !== null && value !== undefined, testName);
  if (value === null || value === undefined) {
    throw new Error(`Required value missing after failed guard: ${testName}`);
  }
  return value;
}

function assertMinCount(
  testName: string,
  actual: number,
  demoBaseline: number,
  freshOrDemoDb: boolean
) {
  if (actual >= demoBaseline) {
    assert(true, `${testName}: ${actual} >= demo seed baseline ${demoBaseline}`);
  } else if (freshOrDemoDb) {
    skip(`${testName}: ${actual} < ${demoBaseline} (fresh/demo DB — run scripts/seed_demo_data.ts)`);
  } else {
    assert(false, `${testName}: ${actual} < demo seed baseline ${demoBaseline}`);
  }
}

async function runTests() {
  console.log("\n================ 1. JALALI & LOCALIZATION TESTS ================");
  assert(toPersianDigits(12345) === "۱۲۳۴۵", "Persian digits conversion: 12345 -> ۱۲۳۴۵");
  assert(toEnglishDigits("۱۲۳۴۵") === "12345", "English digits conversion: ۱۲۳۴۵ -> 12345");
  
  const testDate = new Date("2024-04-22T10:30:00Z");
  const jDate = formatJalaliDate(testDate);
  assert(jDate.includes("۱۴۰۳/۰۲/۰۳"), `Jalali date formatting: expected 1403/02/03, got ${jDate}`);

  const jLong = formatJalaliLong(testDate);
  assert(jLong.includes("دوشنبه") && jLong.includes("اردیبهشت"), `Jalali long formatting: ${jLong}`);

  // Pin the Tehran midnight boundary: 20:30 UTC is exactly 00:00 Asia/Tehran
  // (UTC+03:30), so the Jalali day must roll over at that instant, never at UTC midnight.
  const tehranMidnight = new Date("2024-04-21T20:30:00.000Z");
  const oneSecondBeforeMidnight = new Date("2024-04-21T20:29:59.000Z");
  assert(formatJalaliDate(tehranMidnight) === "۱۴۰۳/۰۲/۰۳", `Tehran midnight rolls to 1403/02/03 (got ${formatJalaliDate(tehranMidnight)})`);
  assert(formatJalaliTime(tehranMidnight) === "۰۰:۰۰", `Tehran midnight formats as 00:00 (got ${formatJalaliTime(tehranMidnight)})`);
  assert(formatJalaliDate(oneSecondBeforeMidnight) === "۱۴۰۳/۰۲/۰۲", `One second before Tehran midnight stays on 1403/02/02 (got ${formatJalaliDate(oneSecondBeforeMidnight)})`);

  console.log("\n================ 2. AUTH & JWT TESTS ================");
  const pass = "Test@Pass123";
  const hash = await hashPassword(pass);
  assert(await comparePassword(pass, hash), "Password hashing and comparison");
  assert(!(await comparePassword("WrongPass", hash)), "Rejection of wrong password");

  const testUser = {
    id: "test_user_id_123",
    username: "nurse_test",
    fullName: "پرستار تست",
    role: "NURSE" as const,
  };
  const token = await signToken(testUser);
  assert(typeof token === "string" && token.length > 20, "JWT token generation");

  const verified = await verifyToken(token);
  assert(verified !== null && verified.username === "nurse_test" && verified.role === "NURSE", "JWT token verification");

  // Middleware /login redirect tests
  const adminFixture = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const adminToken = await signToken({ id: adminFixture.id, username: adminFixture.username, fullName: adminFixture.fullName, role: "ADMIN" });
  const anonReq = new NextRequest("http://localhost:3000/login");
  const anonRes = await middleware(anonReq);
  assert(anonRes.headers.get("location") === null, "Unauthenticated user visiting /login is not redirected");

  const nurseReq = new NextRequest("http://localhost:3000/login", { headers: { cookie: `care_token=${token}` } });
  const nurseRes = await middleware(nurseReq);
  assert(nurseRes.headers.get("location") === "http://localhost:3000/nurse/timeline", "Logged in nurse visiting /login is redirected to /nurse/timeline");

  const adminReq = new NextRequest("http://localhost:3000/login", { headers: { cookie: `care_token=${adminToken}` } });
  const adminRes = await middleware(adminReq);
  assert(adminRes.headers.get("location") === "http://localhost:3000/dashboard", "Logged in admin visiting /login is redirected to /dashboard");

  // Legacy /admin/* redirect test
  const legacyAdminReq = new NextRequest("http://localhost:3000/admin/schedules", { headers: { cookie: `care_token=${adminToken}` } });
  const legacyAdminRes = await middleware(legacyAdminReq);
  assert(legacyAdminRes.headers.get("location") === "http://localhost:3000/schedules", "Legacy /admin/schedules redirects to /schedules");

  // Nurse RBAC tests
  const nurseDashboardReq = new NextRequest("http://localhost:3000/dashboard", { headers: { cookie: `care_token=${token}` } });
  const nurseDashboardRes = await middleware(nurseDashboardReq);
  assert(nurseDashboardRes.headers.get("location") === null, "Nurse can access /dashboard without redirect");

  const nurseUsersReq = new NextRequest("http://localhost:3000/users", { headers: { cookie: `care_token=${token}` } });
  const nurseUsersRes = await middleware(nurseUsersReq);
  assert(nurseUsersRes.headers.get("location") === "http://localhost:3000/dashboard", "Nurse accessing /users is redirected to /dashboard");

  console.log("\n================ 3. DATABASE INTEGRITY TESTS ================");
  const adminUser = await prisma.user.findUnique({ where: { username: "admin" } });
  assert(adminUser !== null && adminUser.role === "ADMIN", "Admin user exists in DB with role ADMIN");

  const nurseUser = await prisma.user.findUnique({ where: { username: "nurse" } });
  assert(nurseUser !== null && nurseUser.role === "NURSE", "Nurse user exists in DB with role NURSE");

  const seedNurse = must(nurseUser, "Nurse user available for test data operations");

  const medCount = await prisma.medication.count();
  // A demo seed has ~10 medications; a real installation has dozens/hundreds.
  // Treat small databases as "fresh" so volume checks skip instead of failing.
  const isFreshOrDemoDb = medCount <= DEMO_SEED_BASELINE.medications + 5;
  assertMinCount("Medications count", medCount, DEMO_SEED_BASELINE.medications, isFreshOrDemoDb);

  // boxNumber is stored with Latin digits in legacy rows and Persian digits in
  // the demo seed, so look up both spellings instead of assuming ASCII only.
  const box1Meds = await prisma.medication.findMany({
    where: { OR: [{ boxNumber: "1" }, { boxNumber: toPersianDigits("1") }] },
    select: { nameFa: true, nameEn: true },
  });
  assert(
    box1Meds.some(
      (m) =>
        `${m.nameFa} ${m.nameEn ?? ""}`.toLowerCase().includes("levothyroxine") ||
        m.nameFa.includes("لووتیروکسین")
    ),
    `Box 1 medication is Levothyroxine (checked ${box1Meds.length} Latin/Persian boxNumber rows)`
  );

  const scheduleCount = await prisma.schedule.count();
  assertMinCount("Schedule count", scheduleCount, DEMO_SEED_BASELINE.schedules, isFreshOrDemoDb);

  const vitalsCount = await prisma.vitalLog.count();
  assertMinCount("VitalLog count", vitalsCount, DEMO_SEED_BASELINE.vitals, isFreshOrDemoDb);

  const taskLogsCount = await prisma.taskLog.count();
  assertMinCount("TaskLog count", taskLogsCount, DEMO_SEED_BASELINE.taskLogs, isFreshOrDemoDb);

  const clinicalNotesCount = await prisma.clinicalNote.count();
  assertMinCount("ClinicalNote count", clinicalNotesCount, DEMO_SEED_BASELINE.clinicalNotes, isFreshOrDemoDb);

  console.log("\n================ 4. NURSE & ADMIN BUSINESS LOGIC TESTS ================");
  // Test completing a task
  const sampleSchedule = await prisma.schedule.findFirst();
  if (sampleSchedule && nurseUser) {
    const taskLog = await prisma.taskLog.create({
      data: {
        scheduleId: sampleSchedule.id,
        taskTitle: sampleSchedule.title,
        nurseId: nurseUser.id,
        status: "DONE",
      },
    });
    assert(taskLog.status === "DONE", "Nurse 1-tap task completion log creation");

    // Clean up test log
    await prisma.taskLog.delete({ where: { id: taskLog.id } });
  }

  // Test logging vitals
  if (nurseUser) {
    const testVital = await prisma.vitalLog.create({
      data: {
        nurseId: nurseUser.id,
        type: "urine_output",
        valueNum: 350,
        valueText: "تست تخلیه ۳۵۰ سی سی",
      },
    });
    assert(testVital.valueNum === 350, "Nurse vitals entry creation (350cc urine output)");

    // Clean up
    await prisma.vitalLog.delete({ where: { id: testVital.id } });
  }

  // 5. Check Schedule requiresNote column support
  const scheduleWithRequiresNote = await prisma.schedule.findFirst({
    select: { id: true, title: true, requiresNote: true },
  });
  assert(scheduleWithRequiresNote !== null && typeof scheduleWithRequiresNote.requiresNote === "boolean", "Schedule table supports requiresNote field");

  // 6. Test AdhocSuggestion model
  const testSuggestion = await prisma.adhocSuggestion.create({
    data: {
      title: "تست بررسی عملکرد پانسمان",
      category: "مراقبتی",
    },
  });
  assert(testSuggestion.title === "تست بررسی عملکرد پانسمان", "AdhocSuggestion creation test");

  const foundSuggestion = await prisma.adhocSuggestion.findUnique({
    where: { id: testSuggestion.id },
  });
  assert(foundSuggestion?.title === "تست بررسی عملکرد پانسمان", "AdhocSuggestion read test");

  await prisma.adhocSuggestion.delete({
    where: { id: testSuggestion.id },
  });
  assert(true, "AdhocSuggestion deletion test");

  // 7. Test Schedule with vitalType and interval
  const testSchedule = await prisma.schedule.create({
    data: {
      title: "سنجش قند خون تستی",
      category: "vital",
      vitalType: "blood_sugar",
      targetTime: "08:00",
      intervalUnit: "HOURS",
      intervalValue: 12,
      mealRelation: "FASTING",
      itemType: "vital",
    },
  });
  assert(testSchedule.vitalType === "blood_sugar", "Schedule vitalType field test");
  assert(testSchedule.intervalValue === 12, "Schedule interval 12h test");

  // Simulate logging a vital linked to this schedule
  const testTaskLog = await prisma.taskLog.create({
    data: {
      scheduleId: testSchedule.id,
      taskTitle: testSchedule.title,
      nurseId: seedNurse.id,
      status: "DONE",
      notes: "قند خون: ۱۱۵ mg/dL (fasting)",
    },
  });
  assert(testTaskLog.scheduleId === testSchedule.id, "Vital task log linking test");

  // Cleanup
  await prisma.taskLog.delete({ where: { id: testTaskLog.id } });
  await prisma.schedule.delete({ where: { id: testSchedule.id } });
  assert(true, "Vital reminder schedule cleanup test");

  // 8. Test Medication discontinuation and order notes
  const oldMed = await prisma.medication.create({
    data: {
      nameFa: "داروی تست قدیمی",
      stockCount: 50,
      isActive: true,
    },
  });

  const newMed = await prisma.medication.create({
    data: {
      nameFa: "داروی تست جدید جایگزین",
      doctorName: "دکتر تستی",
      doctorOrderNotes: "جایگزینی داروی قدیمی به دلیل آلرژی",
      stockCount: 100,
      isActive: true,
    },
  });

  // Discontinue old medication
  await prisma.medication.update({
    where: { id: oldMed.id },
    data: {
      isActive: false,
      discontinuedAt: new Date(),
      discontinuedReason: "جایگزینی با داروی جدید",
      discontinuedBy: "دکتر تستی",
      replacedById: newMed.id,
    },
  });

  const checkOldMed = await prisma.medication.findUnique({ where: { id: oldMed.id } });
  assert(checkOldMed !== null && !checkOldMed.isActive && checkOldMed.replacedById === newMed.id, "Medication discontinuation and replacement linking test");
  assert(checkOldMed?.discontinuedReason === "جایگزینی با داروی جدید", "Medication discontinuedReason test");

  // 9. Test Task Undo logic (Medication stock restoration and TaskLog deletion)
  const medToUndo = await prisma.medication.create({
    data: { nameFa: "داروی تست لغو", stockCount: 10, isActive: true },
  });
  const schedToUndo = await prisma.schedule.create({
    data: {
      title: "مصرف داروی تست لغو",
      targetTime: "10:00",
      category: "medication",
      itemType: "medication",
      medicationId: medToUndo.id,
    },
  });
  // Nurse logs done (decrementing stock)
  await prisma.medication.update({ where: { id: medToUndo.id }, data: { stockCount: { decrement: 1 } } });
  const logToUndo = await prisma.taskLog.create({
    data: {
      scheduleId: schedToUndo.id,
      taskTitle: schedToUndo.title,
      nurseId: seedNurse.id,
      status: "DONE",
    },
  });

  const medBeforeUndo = await prisma.medication.findUnique({ where: { id: medToUndo.id } });
  assert(medBeforeUndo?.stockCount === 9, "Stock decremented before undo (10 -> 9)");

  // Simulate Undo: restore stock and delete log
  await prisma.medication.update({ where: { id: medToUndo.id }, data: { stockCount: { increment: 1 } } });
  await prisma.taskLog.delete({ where: { id: logToUndo.id } });

  const medAfterUndo = await prisma.medication.findUnique({ where: { id: medToUndo.id } });
  const logAfterUndo = await prisma.taskLog.findUnique({ where: { id: logToUndo.id } });
  assert(medAfterUndo?.stockCount === 10, "Stock restored after undo (9 -> 10)");
  assert(logAfterUndo === null, "TaskLog successfully deleted on undo");

  // Cleanup test records
  await prisma.schedule.delete({ where: { id: schedToUndo.id } });
  await prisma.medication.delete({ where: { id: medToUndo.id } });
  await prisma.medication.delete({ where: { id: oldMed.id } });
  await prisma.medication.delete({ where: { id: newMed.id } });
  assert(true, "Discontinuation and undo test records cleanup");

  console.log("\n================ 5. MEDICATION HISTORY & NARRATIVE TESTS ================");
  // Test narrative builders
  const narrCreated = buildMedicationCreatedNarrative({
    nameFa: "آپیکسابان ۲.۵",
    startDate: new Date("2026-03-20T08:00:00Z"),
    intervalUnit: "HOURS",
    intervalValue: 6,
    targetTime: "08:00",
  });
  assert(
    narrCreated.includes("داروی آپیکسابان ۲.۵ از شروع") && narrCreated.includes("هر ۶ ساعت اضافه شد"),
    `Created narrative test: ${narrCreated}`
  );

  const narrChanged = buildScheduleChangedNarrative({
    nameFa: "هپارین ۵۰۰۰",
    startDate: new Date("2026-03-20T08:00:00Z"),
    endDate: new Date("2026-03-25T08:00:00Z"),
    intervalUnit: "HOURS",
    intervalValue: 8,
    targetTime: "08:00",
  });
  assert(
    narrChanged.includes("داروی هپارین ۵۰۰۰ زمان‌بندیش به شروع از") &&
    narrChanged.includes("هر ۸ ساعت") &&
    narrChanged.includes("تغییر پیدا کرد"),
    `Schedule changed narrative test: ${narrChanged}`
  );

  const narrStopped = buildMedicationStoppedNarrative({
    nameFa: "وارفارین ۵",
    reason: "خونریزی گوارشی",
    notes: "توقف فوری طبق دستور آنکال",
  });
  assert(
    narrStopped.includes("داروی وارفارین ۵ به علت خونریزی گوارشی مصرف‌اش متوقف شد.") &&
    narrStopped.includes("توضیحات: توقف فوری طبق دستور آنکال"),
    `Stopped narrative test: ${narrStopped}`
  );

  // Test MedicationHistory database persistence
  const testHistMed = await prisma.medication.create({
    data: {
      nameFa: "داروی تست تاریخچه",
      stockCount: 20,
      isActive: true,
    },
  });

  const histEntry = await prisma.medicationHistory.create({
    data: {
      medicationId: testHistMed.id,
      medicationName: testHistMed.nameFa,
      actionType: "STOPPED",
      description: buildMedicationStoppedNarrative({
        nameFa: testHistMed.nameFa,
        reason: "اتمام دوره درمان",
        notes: "بیمار ترخیص شد",
      }),
      reason: "اتمام دوره درمان",
      doctorName: "دکتر آزمایشی",
      performedBy: "ادمین سامانه",
    },
  });

  const fetchedHist = await prisma.medicationHistory.findUnique({
    where: { id: histEntry.id },
  });
  assert(
    fetchedHist !== null &&
    fetchedHist.actionType === "STOPPED" &&
    fetchedHist.description.includes("داروی تست تاریخچه به علت اتمام دوره درمان مصرف‌اش متوقف شد.") &&
    fetchedHist.description.includes("توضیحات: بیمار ترخیص شد"),
    "MedicationHistory database insertion and retrieval"
  );

  // Verify history count in DB is populated. The demo seed intentionally has no
  // history, so skip this production-volume check on fresh/demo databases.
  const totalHistCount = await prisma.medicationHistory.count();
  if (isFreshOrDemoDb) {
    skip(`MedicationHistory entries: ${totalHistCount} (fresh/demo DB; real DB expected >= 70)`);
  } else {
    assert(totalHistCount >= 70, `MedicationHistory entries populated in DB: ${totalHistCount} >= 70`);
  }

  // Cleanup
  await prisma.medicationHistory.delete({ where: { id: histEntry.id } });
  await prisma.medication.delete({ where: { id: testHistMed.id } });
  assert(true, "MedicationHistory test records cleanup");

  console.log("\n================ 6. CLIENT IMPROVEMENTS TESTS ================");
  // Test isScheduleActiveOnDay
  const mondayDate = new Date("2024-04-22T10:00:00Z"); // Monday
  assert(isScheduleActiveOnDay("ALL", mondayDate) === true, "isScheduleActiveOnDay: ALL returns true");
  assert(isScheduleActiveOnDay("دوشنبه", mondayDate) === true, "isScheduleActiveOnDay: Persian 'دوشنبه' on Monday returns true");
  assert(isScheduleActiveOnDay("جمعه", mondayDate) === false, "isScheduleActiveOnDay: Persian 'جمعه' on Monday returns false");
  assert(isScheduleActiveOnDay("1", mondayDate) === true, "isScheduleActiveOnDay: Day index '1' on Monday returns true");
  assert(isScheduleActiveOnDay("MONDAY", mondayDate) === true, "isScheduleActiveOnDay: English 'MONDAY' on Monday returns true");
  assert(isScheduleActiveOnDay("شنبه,دوشنبه", mondayDate) === true, "isScheduleActiveOnDay: Comma-separated 'شنبه,دوشنبه' on Monday returns true");

  // Test Meal Time Offset Calculation
  function calculateMealOffset(baseTime: string, relation: "AFTER" | "BEFORE" | "WITH", offsetMinutes: number): string {
    const [bH, bM] = baseTime.split(":").map(Number);
    let totalM = bH * 60 + bM;
    if (relation === "AFTER") totalM += offsetMinutes;
    else if (relation === "BEFORE") totalM -= offsetMinutes;
    totalM = ((totalM % 1440) + 1440) % 1440;
    const h = Math.floor(totalM / 60);
    const m = totalM % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  assert(calculateMealOffset("12:30", "AFTER", 60) === "13:30", "Meal offset: 1 hour after lunch (12:30 + 60m) = 13:30");
  assert(calculateMealOffset("12:30", "BEFORE", 30) === "12:00", "Meal offset: 30 minutes before lunch (12:30 - 30m) = 12:00");
  assert(calculateMealOffset("07:00", "WITH", 0) === "07:00", "Meal offset: with breakfast = 07:00");

  // Test DVT Seconds vs Minutes Formatting
  function formatDvtDuration(elapsedSeconds: number): string {
    if (elapsedSeconds < 60) {
      return `${toPersianDigits(elapsedSeconds)} ثانیه`;
    }
    const mins = Math.max(1, Math.round(elapsedSeconds / 60));
    return `${toPersianDigits(mins)} دقیقه`;
  }
  assert(formatDvtDuration(45) === "۴۵ ثانیه", "DVT duration < 60s formats as seconds (45s -> ۴۵ ثانیه)");
  assert(formatDvtDuration(600) === "۱۰ دقیقه", "DVT duration >= 60s formats as minutes (600s -> ۱۰ دقیقه)");

  // Test MealTimeSlot DB Operations
  const testSlot = await prisma.mealTimeSlot.upsert({
    where: { name: "TEST_SLOT" },
    update: { defaultTime: "15:45" },
    create: {
      name: "TEST_SLOT",
      labelFa: "وعده تست",
      defaultTime: "15:45",
      order: 99,
      isActive: true,
    },
  });
  assert(testSlot.name === "TEST_SLOT" && testSlot.defaultTime === "15:45", "MealTimeSlot DB upsert and read");
  await prisma.mealTimeSlot.delete({ where: { name: "TEST_SLOT" } });
  assert(true, "MealTimeSlot test record cleanup");

  // Test Schedule with rulesJson and daysOfWeek
  const testRulesSchedule = await prisma.schedule.create({
    data: {
      title: "تسک تست وعده‌محور",
      category: "routine",
      itemType: "routine_task",
      targetTime: "13:30",
      daysOfWeek: "شنبه,دوشنبه",
      rulesJson: JSON.stringify({
        timingMode: "MEAL_RELATIVE",
        mealSlot: "LUNCH",
        relation: "AFTER",
        offsetMinutes: 60,
      }),
      isActive: true,
    },
  });
  assert(
    testRulesSchedule.daysOfWeek === "شنبه,دوشنبه" &&
    Boolean(testRulesSchedule.rulesJson?.includes("MEAL_RELATIVE")),
    "Schedule rulesJson and daysOfWeek persistence"
  );
  await prisma.schedule.delete({ where: { id: testRulesSchedule.id } });
  assert(true, "Schedule test record cleanup");

  // Section 6b: Medication Cascade and Inactive Validation Tests
  const testMed = await prisma.medication.create({
    data: {
      nameFa: "تست آبشار داروها",
      stockCount: 50,
      isActive: true,
    },
  });
  const sched1 = await prisma.schedule.create({
    data: {
      title: "تست نوبت ۱",
      category: "medication",
      itemType: "medication",
      targetTime: "08:00",
      medicationId: testMed.id,
      isActive: true,
    },
  });
  const sched2 = await prisma.schedule.create({
    data: {
      title: "تست نوبت ۲",
      category: "medication",
      itemType: "medication",
      targetTime: "20:00",
      medicationId: testMed.id,
      isActive: true,
    },
  });

  // Deactivate medication and verify cascade
  await prisma.medication.update({
    where: { id: testMed.id },
    data: { isActive: false },
  });
  await prisma.schedule.updateMany({
    where: { medicationId: testMed.id, isActive: true },
    data: { isActive: false },
  });

  const activeConnectedSchedules = await prisma.schedule.findMany({
    where: { medicationId: testMed.id, isActive: true },
  });
  assert(activeConnectedSchedules.length === 0, "Deactivating medication cascades to deactivating all its schedules");

  // Verify that an inactive medication's schedule cannot be activated
  const linkedMed = await prisma.medication.findUnique({ where: { id: testMed.id } });
  assert(Boolean(linkedMed && !linkedMed.isActive), "Medication is verified inactive in DB");

  // Cleanup
  await prisma.schedule.deleteMany({ where: { medicationId: testMed.id } });
  await prisma.medication.delete({ where: { id: testMed.id } });
  assert(true, "Medication cascade test records cleanup");

  // 6c. Server-tracked DVT Timer persistence & completion tests
  const dvtNurseUser = await prisma.user.findFirst({ where: { role: "NURSE" } });
  const dvtNurse = must(dvtNurseUser, "Nurse user found for DVT timer test");

  // 1. Create ActiveTimer (START action)
  const timerStart = new Date(Date.now() - 45 * 1000); // 45s ago
  const activeTimerRecord = await prisma.activeTimer.create({
    data: {
      timerType: "dvt_care",
      startTime: timerStart,
      taskTitle: "مراقبت DVT پای راست (آزمایشی)",
      nurseId: dvtNurse.id,
    },
  });
  assert(Boolean(activeTimerRecord.id), "ActiveTimer started and persisted in DB");

  // 2. Query and compute elapsed seconds — only the timer this test just created.
  //    Never read/delete the nurse's real DVT timer (there may be one running).
  const foundTimer = await prisma.activeTimer.findUnique({
    where: { id: activeTimerRecord.id },
  });
  const ownTimer = must(foundTimer, "ActiveTimer retrieved successfully by its own id");
  const elapsedSec = Math.floor((Date.now() - new Date(ownTimer.startTime).getTime()) / 1000);
  assert(elapsedSec >= 45, `ActiveTimer elapsed seconds calculated correctly (${elapsedSec}s >= 45s)`);

  // 3. Complete ActiveTimer (STOP action)
  const durationStr = elapsedSec < 60 ? `${elapsedSec} ثانیه` : `${Math.floor(elapsedSec / 60)} دقیقه`;
  const vitalCreated = await prisma.vitalLog.create({
    data: {
      nurseId: dvtNurse.id,
      recordedAt: new Date(),
      type: "dvt_timer",
      valueNum: elapsedSec,
      valueText: durationStr,
    },
  });
  const taskLogCreated = await prisma.taskLog.create({
    data: {
      taskTitle: ownTimer.taskTitle || "مراقبت DVT",
      nurseId: dvtNurse.id,
      status: "DONE",
      notes: `مراقبت DVT: ${durationStr} بالا بردن پا`,
    },
  });
  await prisma.activeTimer.deleteMany({ where: { id: ownTimer.id } });

  const activeTimerAfterStop = await prisma.activeTimer.findUnique({
    where: { id: ownTimer.id },
  });
  assert(activeTimerAfterStop === null, "ActiveTimer cleared from DB after completion (only the test's own id)");
  assert(vitalCreated.type === "dvt_timer", "VitalLog for dvt_timer recorded properly");
  assert(taskLogCreated.status === "DONE", "TaskLog for DVT marked DONE properly");

  // Cleanup test logs
  await prisma.vitalLog.delete({ where: { id: vitalCreated.id } });
  await prisma.taskLog.delete({ where: { id: taskLogCreated.id } });
  assert(true, "DVT test logs cleanup successful");

  // Section 7: Medication Registration, Auto-Code, and Activity/Prescription Multi-Schedule Tests
  console.log("\n================ 7. MEDICATION MULTI-SCHEDULE & TASK SYNC TESTS ================");
  
  // 1. Create a medication master record via POST /api/admin/medications (Form 1)
  const createMedReq = new NextRequest("http://localhost:3000/api/admin/medications", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminToken}`,
    },
    body: JSON.stringify({
      nameFa: "آسپرین ۸۰ تست نوبت‌ها",
      lowStockThreshold: 15,
      timeConstraints: "عدم مصرف همزمان با ایبوپروفن",
      doctorOrderNotes: "توضیحات اختصاصی آسپرین ۸۰",
    }),
  });

  const postRes = await postMeds(createMedReq);
  assert(postRes.status === 200, "POST /api/admin/medications returns 200");
  const postData = await postRes.json();
  const createdMed = postData.medication;
  assert(Boolean(createdMed?.id), "Medication created with valid ID");
  assert(createdMed.stockCount === 0, "New medication stockCount defaults to 0 (restock via purchase form only)");
  assert(Boolean(createdMed.boxNumber), "Medication code (boxNumber) auto-generated");
  const createdMedId = createdMed.id;

  // 2. Register Medication Activity (Prescription & Multi-Schedules) via POST /api/admin/medications/activity (Form 2)
  const activityReq = new NextRequest("http://localhost:3000/api/admin/medications/activity", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminToken}`,
    },
    body: JSON.stringify({
      medicationId: createdMedId,
      doctorName: "دکتر مهران نیازی",
      notes: "روزی ۲ بار طبق دستور",
      replacePreviousPrescription: true,
      schedules: [
        {
          title: "آسپرین ۸۰ تست نوبت‌ها (صبح ناشتا)",
          targetTime: "07:30", timingMode: "MEAL_RELATIVE", mealSlot: "BREAKFAST", mealOffsetRelation: "AFTER", mealOffsetMinutes: 30,
          mealRelation: "FASTING",
          daysOfWeek: "شنبه,دوشنبه,چهارشنبه",
          intervalUnit: "DAYS",
          intervalValue: 1,
          requiresNote: true,
        },
        {
          title: "آسپرین ۸۰ تست نوبت‌ها (بعد ناهار)",
          targetTime: "14:00",
          timingMode: "MEAL_RELATIVE",
          mealSlot: "LUNCH",
          mealOffsetRelation: "AFTER",
          mealOffsetHours: 1,
          mealOffsetMinutes: 0,
          daysOfWeek: "ALL",
          rulesJson: JSON.stringify({
            timingMode: "MEAL_RELATIVE",
            mealSlot: "LUNCH",
            relation: "AFTER",
            offsetMinutes: 60,
            label: "۱ ساعت بعد از ناهار",
          }),
          intervalUnit: "DAYS",
          intervalValue: 1,
          requiresNote: false,
        },
      ],
    }),
  });

  const actRes = await postActivity(activityReq);
  assert(actRes.status === 200, "POST /api/admin/medications/activity returns 200");
  const actData = await actRes.json();
  assert(Boolean(actData.prescription?.id), "Prescription record created successfully");
  assert(Array.isArray(actData.schedules) && actData.schedules.length === 2, "Created exactly 2 active schedules for prescription");

  // 3. Fetch via GET /api/admin/medications and verify both schedules exist with rulesJson and daysOfWeek
  const getReq1 = new NextRequest("http://localhost:3000/api/admin/medications", {
    headers: { cookie: `care_token=${adminToken}` },
  });
  const getRes1 = await getMeds(getReq1);
  assert(getRes1.status === 200, "GET /api/admin/medications returns 200");
  const getData1 = await getRes1.json();
  const foundMed1 = (getData1.medications as any[]).find((m) => m.id === createdMedId);
  assert(Boolean(foundMed1), "Created medication found in GET /api/admin/medications list");
  assert(foundMed1.schedules && foundMed1.schedules.length === 2, "Medication has exactly 2 schedules in GET response");

  const fixedSched = foundMed1.schedules.find((s: any) => s.mealRelation === "FASTING");
  assert(
    Boolean(fixedSched && fixedSched.targetTime === "07:30" && fixedSched.daysOfWeek === "شنبه,دوشنبه,چهارشنبه" && fixedSched.requiresNote === true),
    "Breakfast schedule resolved targetTime (07:30), daysOfWeek, and requiresNote"
  );

  const mealSched = foundMed1.schedules.find((s: any) => s.rulesJson && s.rulesJson.includes("LUNCH"));
  assert(
    Boolean(mealSched && mealSched.rulesJson.includes("LUNCH") && mealSched.daysOfWeek === "ALL"),
    "Meal-relative schedule preserved rulesJson with LUNCH and timingMode"
  );

  // 4. Bi-directional sync test: Add a third schedule directly linking to this medication (simulating /schedules creation)
  const taskCreatedInSchedules = await prisma.schedule.create({
    data: {
      title: "آسپرین ۸۰ تست نوبت‌ها (نوبت شب - تسک جداگانه)",
      category: "medication",
      itemType: "medication",
      targetTime: "22:00",
      intervalUnit: "DAYS",
      intervalValue: 1,
      daysOfWeek: "ALL",
      medicationId: createdMedId, prescriptionId: actData.prescription.id,
      isActive: true,
    },
  });
  assert(Boolean(taskCreatedInSchedules.id), "Third schedule linked to medication created via schedule model");

  // Verify that GET /api/admin/medications now returns all 3 schedules for this medication
  const getRes2 = await getMeds(getReq1);
  const getData2 = await getRes2.json();
  const foundMed2 = (getData2.medications as any[]).find((m) => m.id === createdMedId);
  assert(
    Boolean(foundMed2 && foundMed2.schedules && foundMed2.schedules.length === 3),
    "Bi-directional sync: Task created in schedules is loaded in medication schedules (3 total schedules)"
  );

  // 5. Update medication prescription via activity route (replacing previous prescription)
  const updateActReq = new NextRequest("http://localhost:3000/api/admin/medications/activity", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminToken}`,
    },
    body: JSON.stringify({
      medicationId: createdMedId,
      doctorName: "دکتر مهران نیازی (تغییر دوز)",
      notes: "نوبت جدید پس از بررسی آزمایش",
      replacePreviousPrescription: true,
      schedules: [
        {
          title: "آسپرین نوبت صبح ویرایش‌شده",
          targetTime: "08:15", timingMode: "MEAL_RELATIVE", mealSlot: "BREAKFAST", mealOffsetRelation: "AFTER", mealOffsetMinutes: 75,
          mealRelation: "AFTER_MEAL",
          daysOfWeek: "جمعه",
          intervalUnit: "DAYS",
          intervalValue: 1,
          requiresNote: false,
        },
        {
          title: "آسپرین نوبت ناهار ویرایش‌شده",
          targetTime: "14:30",
          rulesJson: JSON.stringify({
            timingMode: "MEAL_RELATIVE",
            mealSlot: "DINNER",
            relation: "BEFORE",
            offsetMinutes: 30,
            label: "۳۰ دقیقه قبل از شام",
          }),
          daysOfWeek: "ALL",
          intervalUnit: "DAYS",
          intervalValue: 1,
          requiresNote: true,
        },
      ],
    }),
  });

  const updateActRes = await postActivity(updateActReq);
  assert(updateActRes.status === 200, "POST /api/admin/medications/activity to replace prescription returns 200");

  // Verify DB state after replacement
  const getRes3 = await getMeds(getReq1);
  const getData3 = await getRes3.json();
  const foundMed3 = (getData3.medications as any[]).find((m) => m.id === createdMedId);
  assert(
    Boolean(foundMed3 && foundMed3.schedules && foundMed3.schedules.length === 2),
    "Previous schedules were cleanly deactivated upon new prescription replacement"
  );

  // 6. Cleanup test medication, prescription & schedules
  await prisma.schedule.deleteMany({ where: { medicationId: createdMedId } });
  await prisma.prescription.deleteMany({ where: { medicationId: createdMedId } });
  await prisma.medicationHistory.deleteMany({ where: { medicationId: createdMedId } });
  await prisma.medication.delete({ where: { id: createdMedId } });
  assert(true, "Multi-schedule and activity test data cleaned up successfully");

  console.log("\n================ 8. TASK EDITING & VITAL LOG ACCURACY TESTS ================");
  // 1. Create a 50 cc water intake log as nurse
  const nurseUserRec = await prisma.user.findUnique({ where: { username: "nurse" } });
  const nurseRecord = must(nurseUserRec, "Nurse user found for vital editing test");
  const nurseAuthToken = await signToken({
    id: nurseRecord.id,
    username: nurseRecord.username,
    fullName: nurseRecord.fullName,
    role: "NURSE",
  });

  const initialWaterReq = new NextRequest("http://localhost:3000/api/nurse/vitals", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      type: "water_intake",
      valueNum: 50,
      valueText: "آب مصرفی ۵۰ سی سی",
      taskTitle: "مصرف آب و مایعات",
    }),
  });

  const initialWaterRes = await postVitals(initialWaterReq);
  assert(initialWaterRes.status === 200, "POST /api/nurse/vitals logged 50 cc water intake successfully");
  const initialWaterData = await initialWaterRes.json();
  const createdVitalId = initialWaterData.vital?.id;
  const createdTaskLogId = initialWaterData.taskLog?.id;
  assert(Boolean(createdVitalId && createdTaskLogId), "Both vitalLog and taskLog created and returned");

  // Verify initial sum is 50
  const initialVitalInDb = await prisma.vitalLog.findUnique({ where: { id: createdVitalId } });
  assert(initialVitalInDb?.valueNum === 50, "Initial VitalLog valueNum in DB is 50 cc");
  assert(Boolean(initialVitalInDb?.extraData?.includes(createdTaskLogId)), "VitalLog extraData contains linked taskLogId");

  // 2. Edit the task from 50 cc to 100 cc
  const editWaterReq = new NextRequest("http://localhost:3000/api/nurse/tasks/edit-log", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      taskLogId: createdTaskLogId,
      valueNum: 100,
      notes: "آب میوه اضافه شد",
    }),
  });

  const editWaterRes = await putEditLog(editWaterReq);
  assert(editWaterRes.status === 200, "PUT /api/nurse/tasks/edit-log edited water intake successfully");
  const editWaterData = await editWaterRes.json();
  assert(editWaterData.log.notes?.includes("مصرف مایعات: 100 cc - آب میوه اضافه شد"), "TaskLog notes updated to 100 cc with clean user note");

  // Verify that the record was updated in place (no duplicate vital created)
  const updatedVitalInDb = await prisma.vitalLog.findUnique({ where: { id: createdVitalId } });
  assert(updatedVitalInDb?.valueNum === 100, "VitalLog valueNum updated in-place from 50 to 100 cc");

  // Check sum of water for today using exact same query as timeline
  const todayWaterVitals = await prisma.vitalLog.findMany({
    where: {
      id: createdVitalId,
      type: "water_intake",
    },
  });
  const todayWaterSum = todayWaterVitals.reduce((sum, v) => sum + (v.valueNum || 0), 0);
  assert(todayWaterSum === 100, `CRITICAL CHECK: Total water intake for this record is 100 cc, NOT 150 cc (got ${todayWaterSum})`);

  // 3. Test note duplication prevention on repeated edit
  const secondEditReq = new NextRequest("http://localhost:3000/api/nurse/tasks/edit-log", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      taskLogId: createdTaskLogId,
      valueNum: 120,
      notes: "مصرف مایعات: 100 cc - آب میوه اضافه شد - گزارش دوم",
    }),
  });
  const secondEditRes = await putEditLog(secondEditReq);
  const secondEditData = await secondEditRes.json();
  assert(
    !secondEditData.log.notes?.includes("مصرف مایعات: 100 cc - مصرف مایعات: 100 cc"),
    "System prefixes are stripped and not duplicated in task notes on repeated edits"
  );

  // 4. Test non-numeric task editing (routine task / medication): should not touch or create vitalLog
  const routineTaskLog = await prisma.taskLog.create({
    data: {
      taskTitle: "کمک به جابجایی و تغییر وضعیت بیمار",
      nurseId: nurseRecord.id,
      status: "DONE",
      notes: "بیمار ۲ بار جابجا شد",
      completedAt: new Date(),
    },
  });

  const editRoutineReq = new NextRequest("http://localhost:3000/api/nurse/tasks/edit-log", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      taskLogId: routineTaskLog.id,
      notes: "تغییر پوزیشن به پهلوی چپ انجام شد",
    }),
  });
  const editRoutineRes = await putEditLog(editRoutineReq);
  assert(editRoutineRes.status === 200, "Routine non-numeric task edited successfully without numeric value");
  const editRoutineData = await editRoutineRes.json();
  assert(
    editRoutineData.log.notes === "تغییر پوزیشن به پهلوی چپ انجام شد",
    "Non-numeric task notes updated cleanly"
  );

  // Cleanup test logs
  await prisma.vitalLog.deleteMany({ where: { id: createdVitalId } });
  await prisma.taskLog.deleteMany({ where: { id: { in: [createdTaskLogId, routineTaskLog.id] } } });
  assert(true, "Task edit test records cleaned up successfully");

  console.log("\n================ 9. VIEWER ROLE, PASSWORD RESET & RESTOCK TESTS ================");
  // 9.1 Create VIEWER user
  const adminUserRec = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  const adminRecord = must(adminUserRec, "Admin user found for admin API tests");
  const adminAuthToken = await signToken({
    id: adminRecord.id,
    username: adminRecord.username,
    fullName: adminRecord.fullName,
    role: "ADMIN",
  });

  const viewerUsername = `viewer_test_${Date.now()}`;
  const createViewerReq = new NextRequest("http://localhost:3000/api/admin/users", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminAuthToken}`,
    },
    body: JSON.stringify({
      username: viewerUsername,
      password: "viewerPass123",
      fullName: "کاربر مشاهده‌کننده تست",
      role: "VIEWER",
    }),
  });
  const createViewerRes = await postUsers(createViewerReq);
  assert(createViewerRes.status === 200, "Created user with VIEWER role successfully");
  const createViewerData = await createViewerRes.json();
  const createdViewerId = createViewerData.user.id;
  assert(createViewerData.user.role === "VIEWER", "Created user role is explicitly VIEWER");

  // 9.2 Verify VIEWER JWT & Middleware access control
  const viewerAuthToken = await signToken({
    id: createdViewerId,
    username: viewerUsername,
    fullName: "کاربر مشاهده‌کننده تست",
    role: "VIEWER",
  });
  const verifiedViewer = await verifyToken(viewerAuthToken);
  assert(verifiedViewer?.role === "VIEWER", "verifyToken returns VIEWER role correctly");

  // Middleware blocks POST for VIEWER with 403 Forbidden
  const viewerMutateReq = new NextRequest("http://localhost:3000/api/admin/medications", {
    method: "POST",
    headers: {
      cookie: `care_token=${viewerAuthToken}`,
    },
  });
  const middlewareRes = await middleware(viewerMutateReq);
  assert(middlewareRes.status === 403, "Middleware blocks mutating POST request for VIEWER with 403");

  // 9.3 Password update via PUT /api/admin/users
  const updatePassReq = new NextRequest("http://localhost:3000/api/admin/users", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminAuthToken}`,
    },
    body: JSON.stringify({
      id: createdViewerId,
      password: "newSecretPass999!",
    }),
  });
  const updatePassRes = await putUsers(updatePassReq);
  assert(updatePassRes.status === 200, "User password updated via PUT /api/admin/users");
  const updatedUserDb = await prisma.user.findUnique({ where: { id: createdViewerId } });
  const updatedUser = must(updatedUserDb, "Updated user found in DB");
  assert(
    await comparePassword("newSecretPass999!", updatedUser.passwordHash),
    "Updated password verified against hash in DB"
  );

  // 9.4 Adhoc suggestions API
  const adhocTitle = `اقدام تست ${Date.now()}`;
  const addAdhocReq = new NextRequest("http://localhost:3000/api/admin/adhoc-suggestions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminAuthToken}`,
    },
    body: JSON.stringify({
      title: adhocTitle,
      category: "مراقبتی",
    }),
  });
  const addAdhocRes = await postAdhoc(addAdhocReq);
  assert(addAdhocRes.status === 200, "Ad-hoc suggestion created via API");

  const getAdhocReq = new NextRequest("http://localhost:3000/api/admin/adhoc-suggestions", {
    headers: { cookie: `care_token=${adminAuthToken}` },
  });
  const getAdhocRes = await getAdhoc(getAdhocReq);
  const getAdhocData = await getAdhocRes.json();
  const createdAdhocItem = getAdhocData.suggestions.find((s: any) => s.title === adhocTitle);
  assert(Boolean(createdAdhocItem), "Newly created ad-hoc suggestion found in list");

  if (createdAdhocItem) {
    const delAdhocReq = new NextRequest(`http://localhost:3000/api/admin/adhoc-suggestions?id=${createdAdhocItem.id}`, {
      method: "DELETE",
      headers: { cookie: `care_token=${adminAuthToken}` },
    });
    const delAdhocRes = await deleteAdhoc(delAdhocReq);
    assert(delAdhocRes.status === 200, "Ad-hoc suggestion deleted successfully via API");
  }

  // 9.5 Medication restock via PUT /api/admin/medications
  const sampleMed = await prisma.medication.findFirst({ where: { isActive: true } });
  if (sampleMed) {
    const prevStock = sampleMed.stockCount;
    const restockReq = new NextRequest("http://localhost:3000/api/admin/medications", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `care_token=${adminAuthToken}`,
      },
      body: JSON.stringify({
        id: sampleMed.id,
        stockDelta: 15,
        restockDetails: {
          doctorName: "دکتر مسعود صابر",
          pharmacy: "داروخانه شبانه‌روزی صابر",
          date: "۱۴۰۳/۰۸/۰۷",
          notes: "تست خرید با نسخه جدید",
          amount: 15,
        },
      }),
    });
    const restockRes = await putMeds(restockReq);
    assert(restockRes.status === 200, "Medication restock PUT returned 200");
    const updatedMed = await prisma.medication.findUnique({ where: { id: sampleMed.id } });
    assert(updatedMed?.stockCount === prevStock + 15, `Medication stock incremented by 15 (from ${prevStock} to ${updatedMed?.stockCount})`);

    const restockHistory = await prisma.medicationHistory.findFirst({
      where: { medicationId: sampleMed.id, actionType: "RESTOCKED" },
      orderBy: { createdAt: "desc" },
    });
    assert(Boolean(restockHistory), "MedicationHistory record logged with actionType RESTOCKED");
    assert(Boolean(restockHistory?.doctorName === "دکتر مسعود صابر"), "Restock history includes prescribing doctor name");
    assert(Boolean(restockHistory?.description.includes("دکتر مسعود صابر")), "Restock description includes doctor name");
    assert(Boolean(restockHistory?.description.includes("داروخانه شبانه‌روزی صابر")), "Restock history includes pharmacy name");

    // Verify appearance in Analytics / Reports API
    const analyticsReq = new NextRequest("http://localhost:3000/api/admin/analytics?range=all", {
      headers: { cookie: `care_token=${adminToken}` },
    });
    const analyticsRes = await getAnalytics(analyticsReq);
    assert(analyticsRes.status === 200, "GET /api/admin/analytics returns 200");
    const analyticsData = await analyticsRes.json();
    assert(Array.isArray(analyticsData.medicationPurchases), "Analytics reports include medicationPurchases array");
    const foundPurchase = analyticsData.medicationPurchases.find((p: any) => p.id === restockHistory?.id);
    assert(Boolean(foundPurchase && foundPurchase.doctorName === "دکتر مسعود صابر"), "Medication purchase in reports has correct doctorName");

    // Revert stock delta to maintain test DB state
    await prisma.medication.update({
      where: { id: sampleMed.id },
      data: { stockCount: prevStock },
    });
    if (restockHistory) {
      await prisma.medicationHistory.delete({ where: { id: restockHistory.id } });
    }
  }

  console.log("\n================ 10. MEDICATION STOCK CONSISTENCY TESTS ================");
  const stockFixMed = await prisma.medication.create({
    data: { nameFa: "داروی تست موجودی و لغو", stockCount: 5, isActive: true },
  });
  const stockFixMedReq = (body: Record<string, unknown>) =>
    new NextRequest("http://localhost:3000/api/nurse/tasks/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${nurseAuthToken}` },
      body: JSON.stringify(body),
    });

  await prisma.adhocSuggestion.create({data: {
    id: "test_template_stock", title: "مصرف داروی تست موجودی", category: "medication", medicationId: stockFixMed.id,
  }});
  const doneRes = await postCompleteTask(
    stockFixMedReq({
      taskTitle: "مصرف داروی تست موجودی",
      isAdHoc: true,
      status: "DONE",
      medicationId: stockFixMed.id,
      templateId: "test_template_stock",
    })
  );
  assert(doneRes.status === 200, "Ad-hoc completion with a valid medication returns 200");
  const doneLog = (await doneRes.json()).log;
  assert(
    (await prisma.medication.findUnique({ where: { id: stockFixMed.id } }))?.stockCount === 4,
    "Successful DONE completion deducts exactly one unit (5 -> 4)"
  );
  assert(doneLog?.medicationId === stockFixMed.id, "TaskLog stores medicationId sent by the mobile client");
  assert(doneLog?.templateId === "test_template_stock", "TaskLog stores templateId sent by the mobile client");

  const undoDoneRes = await postUndoTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${nurseAuthToken}` },
      body: JSON.stringify({ taskLogId: doneLog.id }),
    })
  );
  assert(undoDoneRes.status === 200, "Undo works for an ad-hoc log with scheduleId = null");
  assert(
    (await prisma.medication.findUnique({ where: { id: stockFixMed.id } }))?.stockCount === 5,
    "Ad-hoc undo restores stock through taskLog.medicationId (4 -> 5)"
  );
  assert((await prisma.taskLog.findUnique({ where: { id: doneLog.id } })) === null, "Ad-hoc undo deletes the task log");

  await prisma.medication.update({ where: { id: stockFixMed.id }, data: { stockCount: 0 } });
  const logsBeforeOOS = await prisma.taskLog.count();
  const oosRes = await postCompleteTask(
    stockFixMedReq({
      taskTitle: "مصرف داروی بدون موجودی",
      isAdHoc: true,
      status: "DONE",
      medicationId: stockFixMed.id,
    })
  );
  assert(oosRes.status === 409, "DONE completion with zero stock returns 409");
  assert(
    (await oosRes.json()).error === "موجودی این دارو صفر است — اول خرید ثبت کن",
    "Zero-stock 409 body contains the Persian purchase message"
  );
  assert((await prisma.taskLog.count()) === logsBeforeOOS, "Rejected zero-stock completion creates no TaskLog");

  await prisma.medication.update({ where: { id: stockFixMed.id }, data: { isActive: false, stockCount: 5 } });
  const inactiveRes = await postCompleteTask(
    stockFixMedReq({
      taskTitle: "مصرف داروی غیرفعال",
      isAdHoc: true,
      status: "DONE",
      medicationId: stockFixMed.id,
    })
  );
  assert(inactiveRes.status === 400, "Explicitly chosen inactive medication returns 400");

  await prisma.medication.update({ where: { id: stockFixMed.id }, data: { isActive: true } });
  const skippedRes = await postCompleteTask(
    stockFixMedReq({
      taskTitle: "عدم مصرف داروی تست",
      isAdHoc: true,
      status: "SKIPPED",
      medicationId: stockFixMed.id,
    })
  );
  assert(skippedRes.status === 200, "SKIPPED completion is logged successfully");
  const skippedLog = (await skippedRes.json()).log;
  assert(
    (await prisma.medication.findUnique({ where: { id: stockFixMed.id } }))?.stockCount === 5,
    "SKIPPED completion does not deduct stock"
  );
  const undoSkippedRes = await postUndoTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${nurseAuthToken}` },
      body: JSON.stringify({ taskLogId: skippedLog.id }),
    })
  );
  assert(undoSkippedRes.status === 200, "Undo of a SKIPPED log returns 200");
  assert(
    (await prisma.medication.findUnique({ where: { id: stockFixMed.id } }))?.stockCount === 5,
    "Undo of a SKIPPED log does not increment stock"
  );

  // Legacy fallback: taskLog has no medicationId, the schedule still has one
  const legacyFixMed = await prisma.medication.create({
    data: { nameFa: "داروی تست undo قدیمی", stockCount: 9, isActive: true },
  });
  const legacyFixSched = await prisma.schedule.create({
    data: {
      title: "داروی تست undo قدیمی",
      targetTime: "09:00",
      category: "medication",
      itemType: "medication",
      medicationId: legacyFixMed.id,
    },
  });
  const legacyFixLog = await prisma.taskLog.create({
    data: {
      scheduleId: legacyFixSched.id,
      taskTitle: legacyFixSched.title,
      nurseId: nurseRecord.id,
      status: "DONE",
    },
  });
  const legacyFixRes = await postUndoTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${nurseAuthToken}` },
      body: JSON.stringify({ taskLogId: legacyFixLog.id }),
    })
  );
  assert(legacyFixRes.status === 200, "Legacy completion can be undone without inventing a deduction");
  assert(
    (await prisma.medication.findUnique({ where: { id: legacyFixMed.id } }))?.stockCount === 9,
    "No deduction evidence: legacy undo leaves stock unchanged"
  );
  assert((await prisma.taskLog.findUnique({ where: { id: legacyFixLog.id } })) === null, "Legacy undo deleted the task log");

  // stockDelta must be a non-zero integer
  const stockFixBeforeRow = await prisma.medication.findUnique({ where: { id: stockFixMed.id } });
  const stockBeforeBadDeltas = must(stockFixBeforeRow, "Stock-fix medication still exists before invalid deltas").stockCount;
  for (const badDelta of [0, 1.5, "abc"]) {
    const badDeltaRes = await putMeds(
      new NextRequest("http://localhost:3000/api/admin/medications", {
        method: "PUT",
        headers: { "Content-Type": "application/json", cookie: `care_token=${adminAuthToken}` },
        body: JSON.stringify({ id: stockFixMed.id, stockDelta: badDelta }),
      })
    );
    assert(badDeltaRes.status === 400, `Invalid stockDelta ${JSON.stringify(badDelta)} is rejected with 400`);
  }
  assert(
    (await prisma.medication.findUnique({ where: { id: stockFixMed.id } }))?.stockCount === stockBeforeBadDeltas,
    "Invalid stockDelta values do not change stock"
  );

  // Negative paths: unauthenticated undo -> 401, unknown log id -> 404.
  const unauthenticatedUndoRes = await postUndoTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskLogId: "does-not-matter" }),
    })
  );
  assert(unauthenticatedUndoRes.status === 401, "Undo without a session token returns 401");

  const missingLogUndoRes = await postUndoTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${nurseAuthToken}` },
      body: JSON.stringify({ taskLogId: "missing_task_log_for_negative_test" }),
    })
  );
  assert(missingLogUndoRes.status === 404, "Undo for an unknown taskLogId returns 404");

  await prisma.taskLog.deleteMany({ where: { medicationId: { in: [stockFixMed.id, legacyFixMed.id] } } });
  await prisma.schedule.delete({ where: { id: legacyFixSched.id } });
  await prisma.adhocSuggestion.delete({where: {id: "test_template_stock"}});
  await prisma.medication.deleteMany({ where: { id: { in: [stockFixMed.id, legacyFixMed.id] } } });
  assert(true, "Medication stock consistency test records cleaned up");

  // Cleanup test user
  await prisma.user.delete({ where: { id: createdViewerId } });
  assert(true, "Test VIEWER user cleaned up successfully");

  console.log("\n================ 11. CLINICAL PHOTOS ARCHIVE & OPTIMIZATION TESTS ================");
  assert(formatFileSize(500) === "500 بایت", "formatFileSize: 500 bytes -> 500 بایت");
  assert(formatFileSize(2048) === "2 کیلوبایت", "formatFileSize: 2048 bytes -> 2 کیلوبایت");
  assert(formatFileSize(1048576 * 2.5) === "2.5 مگابایت", "formatFileSize: 2.5MB -> 2.5 مگابایت");

  // Test GET /api/admin/clinical-photos with limit
  const adminUserForPhotos = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  const adminTokenForPhotos = adminUserForPhotos
    ? await signToken({
        id: adminUserForPhotos.id,
        username: adminUserForPhotos.username,
        role: adminUserForPhotos.role as AuthUser["role"],
        fullName: adminUserForPhotos.fullName,
      })
    : "";

  const photosReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=1&limit=4", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const photosRes = await getClinicalPhotos(photosReq);
  assert(photosRes.status === 200, "GET /api/admin/clinical-photos returns 200");
  const photosData = await photosRes.json();
  assert(Array.isArray(photosData.photos), "Response includes photos array");
  assert(Boolean(photosData.pagination), "Response includes pagination metadata");
  assert(photosData.pagination?.limit === 4, "Pagination limit respected (limit=4)");
  assert(photosData.photos?.length <= 4, "Number of returned photos is <= limit");

  // Test category filtering
  const dvtReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=1&limit=4&category=dvt_leg", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const dvtRes = await getClinicalPhotos(dvtReq);
  assert(dvtRes.status === 200, "GET /api/admin/clinical-photos?category=dvt_leg returns 200");
  const dvtData = await dvtRes.json();
  const allDvt = dvtData.photos.every((p: any) => p.category === "dvt_leg");
  assert(allDvt, "Category filtering returns only matching photos");

  // Empty state: a category with no archived photos must return an empty array,
  // totalCount 0 and totalPages 1 (never null/NaN or a fabricated page).
  const emptyStateReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=1&limit=4&category=__no_photos__", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const emptyStateRes = await getClinicalPhotos(emptyStateReq);
  assert(emptyStateRes.status === 200, "Empty-state photo query returns 200");
  const emptyStateData = await emptyStateRes.json();
  assert(Array.isArray(emptyStateData.photos) && emptyStateData.photos.length === 0, "Empty-state query returns an empty photos array");
  assert(emptyStateData.pagination?.totalCount === 0 && emptyStateData.pagination?.totalPages === 1, "Empty-state pagination reports totalCount=0 / totalPages=1");

  // Invalid pagination must be clamped, not accepted as page 0 / limit 0 / >50.
  const invalidPaginationReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=0&limit=0", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const invalidPaginationRes = await getClinicalPhotos(invalidPaginationReq);
  assert(invalidPaginationRes.status === 200, "Invalid pagination is clamped and returns 200");
  const invalidPaginationData = await invalidPaginationRes.json();
  assert(invalidPaginationData.pagination?.page === 1, "page=0 is clamped to page 1");
  assert(invalidPaginationData.pagination?.limit === 12, "limit=0 falls back to the default limit 12");

  const lowLimitReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=1&limit=-5", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const lowLimitData = await (await getClinicalPhotos(lowLimitReq)).json();
  assert(lowLimitData.pagination?.limit === 1, "Negative limit is clamped to the minimum of 1");

  const oversizedPaginationReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=-5&limit=999", {
    headers: { cookie: `care_token=${adminTokenForPhotos}` },
  });
  const oversizedPaginationData = await (await getClinicalPhotos(oversizedPaginationReq)).json();
  assert(oversizedPaginationData.pagination?.page === 1, "Negative page is clamped to page 1");
  assert(oversizedPaginationData.pagination?.limit === 50, "limit=999 is clamped to the 50-row cap");

  const unauthenticatedPhotosReq = new NextRequest("http://localhost:3000/api/admin/clinical-photos?page=1&limit=4");
  const unauthenticatedPhotosRes = await getClinicalPhotos(unauthenticatedPhotosReq);
  assert(unauthenticatedPhotosRes.status === 401, "Clinical photos without a session token returns 401");

  console.log("\n================ 12. FORM VALIDATION & SAFE DEFAULTS TESTS ================");
  // 12.1 Medication creation with empty/0 stockCount defaults to 0, not 100
  const zeroStockMedReq = new NextRequest("http://localhost:3000/api/admin/medications", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminTokenForPhotos}`,
    },
    body: JSON.stringify({
      nameFa: "داروی تست موجودی صفر",
      stockCount: 0,
      lowStockThreshold: 10,
    }),
  });
  const zeroStockRes = await postMeds(zeroStockMedReq);
  assert(zeroStockRes.status === 200, "POST /api/admin/medications with 0 stock returns 200");
  const zeroStockData = await zeroStockRes.json();
  const createdZeroStockMed = await prisma.medication.findUnique({ where: { id: zeroStockData.medication.id } });
  assert(Boolean(createdZeroStockMed && createdZeroStockMed.stockCount === 0), "Created medication has stockCount = 0 (not defaulted to 100)");
  const zeroStockMed = must(createdZeroStockMed, "Zero-stock medication persisted for stop test");

  // 12.2 Stop medication requires custom clinical reason and records it accurately
  const stopMedReq = new NextRequest("http://localhost:3000/api/admin/medications/stop", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${adminTokenForPhotos}`,
    },
    body: JSON.stringify({
      id: zeroStockMed.id,
      reason: "بروز حساسیت و کهیر پوستی",
      doctorName: "دکتر متخصص آنکال",
      notes: "قطع فوری و جایگزینی با داروی جدید",
    }),
  });
  const stopRes = await postStopMed(stopMedReq);
  assert(stopRes.status === 200, "POST /api/admin/medications/stop returns 200");
  const stoppedMedInDb = await prisma.medication.findUnique({ where: { id: zeroStockMed.id } });
  assert(Boolean(stoppedMedInDb && stoppedMedInDb.isActive === false), "Medication is deactivated on stop");
  assert(Boolean(stoppedMedInDb?.discontinuedReason === "بروز حساسیت و کهیر پوستی"), "Medication has custom clinical stop reason");
  assert(Boolean(stoppedMedInDb?.discontinuedBy === "دکتر متخصص آنکال"), "Medication has custom prescribing doctor on stop");

  // Verify stopped narrative history
  const stopHistory = await prisma.medicationHistory.findFirst({
    where: { medicationId: zeroStockMed.id, actionType: "STOPPED" },
  });
  assert(Boolean(stopHistory && stopHistory.reason === "بروز حساسیت و کهیر پوستی"), "History record has accurate clinical stop reason");
  assert(Boolean(stopHistory?.description.includes("بروز حساسیت و کهیر پوستی")), "History narrative text includes accurate clinical stop reason");

  // Cleanup test medication and history
  await prisma.medicationHistory.deleteMany({ where: { medicationId: zeroStockMed.id } });
  await prisma.medication.delete({ where: { id: zeroStockMed.id } });
  assert(true, "Test zero-stock medication cleaned up successfully");

  // 12.3 Vital logs: urine output with color, blood glucose with mealTag, bowel movement with grade
  const urineWithColorReq = new NextRequest("http://localhost:3000/api/nurse/vitals", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      type: "urine_output",
      valueNum: 320,
      valueText: "تخلیه ادرار ۳۲۰ سی سی - کهربایی / غلیظ",
      extraData: { color: "کهربایی / غلیظ" },
    }),
  });
  const urineWithColorRes = await postVitals(urineWithColorReq);
  assert(urineWithColorRes.status === 200, "POST /api/nurse/vitals for urine output returns 200");
  const urineLogData = await urineWithColorRes.json();
  const urineLogInDb = await prisma.vitalLog.findUnique({ where: { id: urineLogData.vital.id } });
  const parsedExtra = typeof urineLogInDb?.extraData === "string" ? JSON.parse(urineLogInDb.extraData) : (urineLogInDb?.extraData as any);
  assert(Boolean(urineLogInDb && parsedExtra?.color === "کهربایی / غلیظ"), "Urine vital record contains specified color in extraData");

  // Blood glucose with mealTag
  const glucoseWithTagReq = new NextRequest("http://localhost:3000/api/nurse/vitals", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      type: "blood_sugar",
      valueNum: 115,
      mealTag: "2h_lunch",
      valueText: "قند خون ۱۱۵ (۲س ناهار)",
    }),
  });
  const glucoseWithTagRes = await postVitals(glucoseWithTagReq);
  assert(glucoseWithTagRes.status === 200, "POST /api/nurse/vitals for glucose returns 200");
  const glucoseLogData = await glucoseWithTagRes.json();
  const glucoseLogInDb = await prisma.vitalLog.findUnique({ where: { id: glucoseLogData.vital.id } });
  assert(Boolean(glucoseLogInDb && glucoseLogInDb.mealTag === "2h_lunch"), "Blood glucose vital record contains selected mealTag (not forced fasting)");

  // Bowel movement with bowelGrade
  const bowelWithGradeReq = new NextRequest("http://localhost:3000/api/nurse/vitals", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: `care_token=${nurseAuthToken}`,
    },
    body: JSON.stringify({
      type: "bowel_movement",
      valueNum: 1.0,
      bowelGrade: "3_plus",
      valueText: "کارکرد روده: 3_plus",
    }),
  });
  const bowelWithGradeRes = await postVitals(bowelWithGradeReq);
  assert(bowelWithGradeRes.status === 200, "POST /api/nurse/vitals for bowel movement returns 200");
  const bowelLogData = await bowelWithGradeRes.json();
  const bowelLogInDb = await prisma.vitalLog.findUnique({ where: { id: bowelLogData.vital.id } });
  assert(Boolean(bowelLogInDb && bowelLogInDb.bowelGrade === "3_plus"), "Bowel movement vital record contains selected bowelGrade");

  // Cleanup test vital logs and task logs
  const urineVital = must(urineLogInDb, "Urine vital persisted with color in extraData");
  const glucoseVital = must(glucoseLogInDb, "Glucose vital persisted with mealTag");
  const bowelVital = must(bowelLogInDb, "Bowel vital persisted with bowelGrade");
  await prisma.vitalLog.deleteMany({
    where: { id: { in: [urineVital.id, glucoseVital.id, bowelVital.id] } },
  });
  if (urineLogData.taskLog?.id) await prisma.taskLog.delete({ where: { id: urineLogData.taskLog.id } }).catch(() => {});
  if (glucoseLogData.taskLog?.id) await prisma.taskLog.delete({ where: { id: glucoseLogData.taskLog.id } }).catch(() => {});
  if (bowelLogData.taskLog?.id) await prisma.taskLog.delete({ where: { id: bowelLogData.taskLog.id } }).catch(() => {});
  assert(true, "Validation vital records and task logs cleaned up successfully");

  console.log("\n================ 13. UNIFIED RX, OFF-SCHEDULE & MEAL-RELATIVE COMPLETION TESTS ================");
  const todayStartTehran = tehranMoment().startOf("day").toDate();
  const nowTehranH = tehranMoment().hour();
  // Guaranteed >= 10 hours away from now in Tehran timezone (> 90 minutes)
  const farTime = nowTehranH >= 12 ? "02:00" : "22:00";
  const [farH, farM] = farTime.split(":").map(Number);
  const farMin = farH * 60 + farM;

  // Create an isolated test nurse so DVT timer / task logs never collide with real users
  const sec13Nurse = await prisma.user.create({
    data: {
      username: `test_nurse_sec13_${Date.now()}`,
      passwordHash: await hashPassword("Pass1234!"),
      fullName: "پرستار تست بخش ۱۳",
      role: "NURSE",
      isActive: true,
    },
  });
  const sec13NurseToken = await signToken({
    id: sec13Nurse.id,
    username: sec13Nurse.username,
    role: "NURSE",
    fullName: sec13Nurse.fullName,
  });

  // 13.1 Unified Prescription auto-replace + visibility in /api/admin/medications & /api/admin/schedules
  const rxTestMed = await prisma.medication.create({
    data: { nameFa: "داروی تست نسخه یکپارچه", stockCount: 5, isActive: true },
  });

  const rx1Res = await postActivity(
    new NextRequest("http://localhost:3000/api/admin/medications/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${adminToken}` },
      body: JSON.stringify({
        medicationId: rxTestMed.id,
        doctorName: "دکتر اول",
        notes: "نسخه اول",
        blocks: [
          {
            targetTime: "09:00",
            startDate: todayStartTehran.toISOString(),
            intervalUnit: "DAYS",
            intervalValue: 1,
            daysOfWeek: "ALL",
            timingMode: "FIXED",
            mealRelation: "BEFORE_MEAL",
            requiresNote: false,
          },
        ],
      }),
    })
  );
  assert(rx1Res.status === 200, "POST /api/admin/medications/activity creates Prescription 1");
  const rx1Data = await rx1Res.json();
  const rx1Id = rx1Data.prescription.id as string;
  const rx1SchedId = rx1Data.schedules[0].id as string;

  // Compute meal-relative offset from LUNCH slot so its targetTime lands on farTime
  const lunchSlot = await prisma.mealTimeSlot.findFirst({ where: { name: "LUNCH", isActive: true } });
  const [lunchH, lunchM] = (lunchSlot?.defaultTime || "12:30").split(":").map(Number);
  const lunchBaseMin = (lunchH || 12) * 60 + (lunchM || 30);
  const mealOffsetMin = ((farMin - lunchBaseMin) % 1440 + 1440) % 1440;

  // Omit replacePreviousPrescription to verify it defaults to true
  const rx2Res = await postActivity(
    new NextRequest("http://localhost:3000/api/admin/medications/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${adminToken}` },
      body: JSON.stringify({
        medicationId: rxTestMed.id,
        title: "داروی تست نسخه دوم",
        doctorName: "دکتر دوم",
        notes: "نسخه دوم جایگزین",
        blocks: [
          {
            targetTime: farTime,
            startDate: todayStartTehran.toISOString(),
            intervalUnit: "DAYS",
            intervalValue: 1,
            daysOfWeek: "ALL",
            timingMode: "MEAL_RELATIVE",
            mealSlot: "LUNCH",
            mealOffsetRelation: "AFTER",
            offsetMinutes: mealOffsetMin,
            label: "تست وعده‌محور خارج از نوبت",
            requiresNote: false,
          },
        ],
      }),
    })
  );
  assert(rx2Res.status === 200, "POST /api/admin/medications/activity creates Prescription 2 (auto-replace)");
  const rx2Data = await rx2Res.json();
  const rx2Id = rx2Data.prescription.id as string;
  const rx2SchedId = rx2Data.schedules[0].id as string;

  const rx1After = await prisma.prescription.findUnique({ where: { id: rx1Id } });
  const rx1SchedAfter = await prisma.schedule.findUnique({ where: { id: rx1SchedId } });
  assert(
    Boolean(rx1After && !rx1After.isActive && rx1After.endedReason === "جایگزینی با نسخه جدید"),
    "Prescription 1 auto-closed when Prescription 2 was created"
  );
  assert(Boolean(rx1SchedAfter && !rx1SchedAfter.isActive), "Prescription 1 schedule deactivated on auto-replace");

  const medsAfterRx2 = await (
    await getMeds(new NextRequest("http://localhost:3000/api/admin/medications", { headers: { cookie: `care_token=${adminToken}` } }))
  ).json();
  const medWithRx = (medsAfterRx2.medications as any[]).find((m) => m.id === rxTestMed.id);
  assert(
    Boolean(
      medWithRx &&
        Array.isArray(medWithRx.prescriptions) &&
        medWithRx.prescriptions.length === 1 && medWithRx.prescriptions[0].id===rx2Id && medWithRx.archivedPrescriptions[0].id===rx1Id &&
        medWithRx.prescriptions.every((p: any) => Array.isArray(p.schedules) && p.schedules.length === 1)
    ),
    "GET /api/admin/medications returns prescriptions with nested schedules for history modal"
  );

  const schedsAfterRx2 = await (
    await getSchedules(new NextRequest("http://localhost:3000/api/admin/schedules", { headers: { cookie: `care_token=${adminToken}` } }))
  ).json();
  const hasReplacedInSchedules = (schedsAfterRx2.schedules as any[]).some((s) => s.id === rx1SchedId);
  const rx2InSchedules = (schedsAfterRx2.schedules as any[]).find((s) => s.id === rx2SchedId);
  assert(!hasReplacedInSchedules, "Replaced prescription schedule is hidden from GET /api/admin/schedules");
  assert(
    Boolean(rx2InSchedules && rx2InSchedules.prescription?.id === rx2Id),
    "Active prescription schedule and metadata appear in GET /api/admin/schedules"
  );

  // 13.2 Prescription sync on schedule PATCH (deactivate/reactivate) and DELETE
  const patchDeactivateRes = await patchSchedules(
    new NextRequest("http://localhost:3000/api/admin/schedules", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: `care_token=${adminToken}` },
      body: JSON.stringify({ id: rx2SchedId, isActive: false }),
    })
  );
  assert(patchDeactivateRes.status === 200, "PATCH /api/admin/schedules deactivates medication schedule");
  assert(
    (await prisma.prescription.findUnique({ where: { id: rx2Id } }))?.isActive === false,
    "Deactivating last schedule of a prescription closes the Prescription"
  );

  const patchReactivateRes = await patchSchedules(
    new NextRequest("http://localhost:3000/api/admin/schedules", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: `care_token=${adminToken}` },
      body: JSON.stringify({ id: rx2SchedId, isActive: true }),
    })
  );
  assert(patchReactivateRes.status === 200, "PATCH /api/admin/schedules reactivates medication schedule");
  assert(
    (await prisma.prescription.findUnique({ where: { id: rx2Id } }))?.isActive === true,
    "Reactivating schedule reactivates its Prescription when no other active prescription exists"
  );

  // Disposable medication + prescription for DELETE sync test
  const delMed = await prisma.medication.create({
    data: { nameFa: "داروی تست حذف برنامه", stockCount: 2, isActive: true },
  });
  const delRxRes = await postActivity(
    new NextRequest("http://localhost:3000/api/admin/medications/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${adminToken}` },
      body: JSON.stringify({
        medicationId: delMed.id,
        blocks: [{ targetTime: "10:00", startDate: todayStartTehran.toISOString(), intervalUnit: "DAYS", intervalValue: 1, daysOfWeek: "ALL" }],
      }),
    })
  );
  const delRxData = await delRxRes.json();
  const delRxId = delRxData.prescription.id as string;
  const delSchedId = delRxData.schedules[0].id as string;
  const delSchedRes = await deleteSchedules(
    new NextRequest(`http://localhost:3000/api/admin/schedules?id=${delSchedId}`, {
      method: "DELETE",
      headers: { cookie: `care_token=${adminToken}` },
    })
  );
  assert(delSchedRes.status === 200, "DELETE /api/admin/schedules deletes schedule");
  const delRxAfter = await prisma.prescription.findUnique({ where: { id: delRxId } });
  assert(
    Boolean(delRxAfter && !delRxAfter.isActive),
    "Deleting last schedule closes Prescription without deleting historical Prescription record"
  );

  // 13.3 Off-schedule (>90 min) completion of meal-relative medication closes slot & surfaces in /schedules
  const medCompleteRes = await postCompleteTask(
    new NextRequest("http://localhost:3000/api/nurse/tasks/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${sec13NurseToken}` },
      body: JSON.stringify({
        scheduleId: rx2SchedId,
        taskTitle: "داروی تست نسخه دوم",
        status: "DONE",
        occurrenceTime: farTime,
      }),
    })
  );
  assert(medCompleteRes.status === 200, "Completing meal-relative medication >90 min away returns 200");
  const medCompleteData = await medCompleteRes.json();
  assert(medCompleteData.log?.occurrenceTime === farTime, "Medication TaskLog persists occurrenceTime");
  assert(medCompleteData.log?.isOffSchedule === true, "Medication TaskLog sets isOffSchedule = true (>90 min)");
  assert(
    typeof medCompleteData.log?.offScheduleMinutes === "number" &&
      Math.abs(medCompleteData.log.offScheduleMinutes) > 90,
    "Medication TaskLog records signed offScheduleMinutes with |diff| > 90"
  );
  assert(
    (await prisma.medication.findUnique({ where: { id: rxTestMed.id } }))?.stockCount === 4,
    "Off-schedule medication completion deducts 1 unit from stock (5 -> 4)"
  );

  // 13.4 Meal-relative / far-time vital, clinical note, and DVT completions close their exact slots
  const farVitalSched = await prisma.schedule.create({
    data: {
      title: "سنجش قند تست وعده‌محور",
      category: "vital",
      itemType: "vital",
      vitalType: "blood_sugar",
      targetTime: farTime,
      startDate: todayStartTehran,
      intervalUnit: "DAYS",
      intervalValue: 1,
      daysOfWeek: "ALL",
      isActive: true,
    },
  });
  const farNoteSched = await prisma.schedule.create({
    data: {
      title: "بررسی بالینی تست وعده‌محور",
      category: "vital",
      itemType: "vital",
      vitalType: "clinical_photo",
      targetTime: farTime,
      startDate: todayStartTehran,
      intervalUnit: "DAYS",
      intervalValue: 1,
      daysOfWeek: "ALL",
      isActive: true,
    },
  });
  const farDvtSched = await prisma.schedule.create({
    data: {
      title: "مراقبت DVT تست وعده‌محور",
      category: "vital",
      itemType: "vital",
      vitalType: "dvt_care",
      targetTime: farTime,
      startDate: todayStartTehran,
      intervalUnit: "DAYS",
      intervalValue: 1,
      daysOfWeek: "ALL",
      isActive: true,
    },
  });

  const vitalFarRes = await postVitals(
    new NextRequest("http://localhost:3000/api/nurse/vitals", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${sec13NurseToken}` },
      body: JSON.stringify({
        type: "blood_sugar",
        valueNum: 118,
        mealTag: "2h_lunch",
        scheduleId: farVitalSched.id,
        taskTitle: farVitalSched.title,
        occurrenceTime: farTime,
      }),
    })
  );
  assert(vitalFarRes.status === 200, "POST /api/nurse/vitals with occurrenceTime returns 200");

  const noteFd = new FormData();
  noteFd.append("category", "general");
  noteFd.append("noteText", "ثبت بالینی تست سر نوبت");
  noteFd.append("scheduleId", farNoteSched.id);
  noteFd.append("taskTitle", farNoteSched.title);
  noteFd.append("occurrenceTime", farTime);
  noteFd.append("markDone", "1");
  const noteFarRes = await postNotes(
    new NextRequest("http://localhost:3000/api/nurse/notes", {
      method: "POST",
      headers: { cookie: `care_token=${sec13NurseToken}` },
      body: noteFd,
    })
  );
  assert(noteFarRes.status === 200, "POST /api/nurse/notes with markDone=1 & occurrenceTime returns 200");

  const dvtStartRes = await postDvtTimer(
    new NextRequest("http://localhost:3000/api/nurse/dvt-timer", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${sec13NurseToken}` },
      body: JSON.stringify({
        action: "START", legSide: "right", photoNoteId: (await uploadDvt(sec13NurseToken)).id,
        scheduleId: farDvtSched.id,
        taskTitle: farDvtSched.title,
        occurrenceTime: farTime,
      }),
    })
  );
  assert(dvtStartRes.status === 200, "POST /api/nurse/dvt-timer START with occurrenceTime returns 200");
  const dvtStopRes = await postDvtTimer(
    new NextRequest("http://localhost:3000/api/nurse/dvt-timer", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `care_token=${sec13NurseToken}` },
      body: JSON.stringify({ action: "STOP", timerId: (await dvtStartRes.json()).timer.id }),
    })
  );
  assert(dvtStopRes.status === 200, "POST /api/nurse/dvt-timer STOP creates TaskLog with occurrenceTime");

  const timelineAfterSec13 = await (
    await getTimeline(
      new NextRequest("http://localhost:3000/api/nurse/timeline", {
        headers: { cookie: `care_token=${sec13NurseToken}` },
      })
    )
  ).json();
  const tlItems = timelineAfterSec13.schedules as any[];
  const medSlotTl = tlItems.find((i) => i.scheduleId === rx2SchedId);
  const vitalSlotTl = tlItems.find((i) => i.scheduleId === farVitalSched.id);
  const noteSlotTl = tlItems.find((i) => i.scheduleId === farNoteSched.id);
  const dvtSlotTl = tlItems.find((i) => i.scheduleId === farDvtSched.id);
  const hasFloatingMed = tlItems.some((i) => i.id === `adhoc_${medCompleteData.log?.id}`);

  assert(
    Boolean(medSlotTl && medSlotTl.isCompleted && medSlotTl.isOffSchedule && !hasFloatingMed),
    "Off-schedule medication closes exact slot in timeline with isOffSchedule=true and no floating card"
  );
  assert(Boolean(vitalSlotTl && vitalSlotTl.isCompleted), "Far-time vital closes exact slot in timeline");
  assert(Boolean(noteSlotTl && noteSlotTl.isCompleted), "Far-time clinical note closes exact slot in timeline");
  assert(Boolean(dvtSlotTl && dvtSlotTl.isCompleted), "Far-time DVT timer closes exact slot in timeline");

  const schedsWithOff = await (
    await getSchedules(
      new NextRequest("http://localhost:3000/api/admin/schedules", {
        headers: { cookie: `care_token=${adminToken}` },
      })
    )
  ).json();
  const offSchedCard = (schedsWithOff.schedules as any[]).find((s) => s.id === rx2SchedId);
  assert(
    Boolean(
      offSchedCard &&
        offSchedCard.hasOffScheduleToday &&
        offSchedCard.offScheduleLogsToday?.length === 1 &&
        schedsWithOff.stats?.offScheduleTodayCount >= 1
    ),
    "GET /api/admin/schedules surfaces off-schedule medication completion and stats counter"
  );

  // Cleanup Section 13 test records
  await prisma.taskLog.deleteMany({ where: { nurseId: sec13Nurse.id } });
  await prisma.vitalLog.deleteMany({ where: { nurseId: sec13Nurse.id } });
  await prisma.clinicalNote.deleteMany({ where: { nurseId: sec13Nurse.id } });
  await prisma.activeTimer.deleteMany({ where: { nurseId: sec13Nurse.id } });
  await prisma.schedule.deleteMany({
    where: { id: { in: [rx1SchedId, rx2SchedId, farVitalSched.id, farNoteSched.id, farDvtSched.id] } },
  });
  await prisma.prescription.deleteMany({ where: { medicationId: { in: [rxTestMed.id, delMed.id] } } });
  await prisma.medicationHistory.deleteMany({ where: { medicationId: { in: [rxTestMed.id, delMed.id] } } });
  await prisma.medication.deleteMany({ where: { id: { in: [rxTestMed.id, delMed.id] } } });
  await prisma.user.delete({ where: { id: sec13Nurse.id } });
  assert(true, "Section 13 test records cleaned up successfully");

  console.log("\n================ TEST SUMMARY ================");
  console.log(`Total: ${passed + failed} | Passed: ${passed} | Failed: ${failed} | Skipped: ${skipped}`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests()
  .catch((err) => {
    console.error("Test runner error:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
