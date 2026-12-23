import { occurrencesForDay } from "@/lib/occurrences";
import { assertMedicationTimings, MealTimingError, resolveScheduleTimings, displayMeal } from "@/lib/mealEngine";
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { getTehranTodayStart, getTehranTodayEnd, formatRecurrenceText, tehranMoment } from "@/lib/jalali";
import {
  SCHEDULE_TIME_REGEX,
  findDuplicateTimingSignature,
  resolveTimingModePatch, readMealTimingRules,
} from "@/lib/scheduleForm";

const TIME_REGEX = SCHEDULE_TIME_REGEX;
const SCHEDULE_CATEGORIES = ["medication", "meal", "vital", "dvt_care", "routine", "medical_care", "hygiene_care"];
const VALID_LEG_SIDES = new Set(["right", "left", "both"]);
const INTERVAL_UNITS = ["ONCE", "HOURS", "DAYS", "WEEKS"];
const ITEM_TYPES = ["medication", "vital", "dvt_care", "routine_task", "meal"];
const MAX_TITLE_LENGTH = 200;

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function normalizeTargetTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return TIME_REGEX.test(trimmed) ? trimmed : null;
}

function parseOptionalDate(value: unknown, fieldLabel: string): { ok: true; date: Date | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") return { ok: true, date: null };
  const date = new Date(value as string | number | Date);
  if (isNaN(date.getTime())) return { ok: false, error: `${fieldLabel} نامعتبر است` };
  return { ok: true, date };
}

type ParsedTimingFields =
  | { ok: true; data: Record<string, any> }
  | { ok: false; error: string };

/**
 * Validate the timing fields that may be carried by one per-time block.
 * Only keys explicitly present are returned, so callers can merge them over
 * their shared defaults / stored row without clobbering untouched fields.
 */
function parseTimingFields(source: Record<string, unknown>): ParsedTimingFields {
  const data: Record<string, any> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(source, key);

  if (has("targetTime")) {
    const cleanTargetTime = normalizeTargetTime(source.targetTime);
    if (!cleanTargetTime) {
      return { ok: false, error: "ساعت انجام باید در قالب HH:MM باشد." };
    }
    data.targetTime = cleanTargetTime;
  }

  if (has("startDate")) {
    const startParsed = parseOptionalDate(source.startDate, "تاریخ شروع");
    if (!startParsed.ok) return { ok: false, error: startParsed.error };
    if (!startParsed.date) return { ok: false, error: "تاریخ شروع الزامی است." };
    data.startDate = startParsed.date;
  }

  if (has("endDate")) {
    const endParsed = parseOptionalDate(source.endDate, "تاریخ پایان");
    if (!endParsed.ok) return { ok: false, error: endParsed.error };
    data.endDate = endParsed.date;
  }

  if (has("intervalUnit")) {
    if (!INTERVAL_UNITS.includes(String(source.intervalUnit))) {
      return { ok: false, error: "بازه تکرار فعالیت نامعتبر است." };
    }
    data.intervalUnit = source.intervalUnit;
  }

  if (has("intervalValue")) {
    const parsedIntervalValue = Number(source.intervalValue);
    if (!Number.isInteger(parsedIntervalValue) || parsedIntervalValue < 1 || parsedIntervalValue > 1000) {
      return { ok: false, error: "تعداد تکرار باید عددی بین ۱ تا ۱۰۰۰ باشد." };
    }
    data.intervalValue = Math.round(parsedIntervalValue);
  }

  if (has("requiresNote")) {
    data.requiresNote = Boolean(source.requiresNote);
  }

  if (has("vitalType")) {
    data.vitalType = source.vitalType ? String(source.vitalType) : null;
  }

  if (has("mealRelation")) {
    data.mealRelation = source.mealRelation ? String(source.mealRelation) : null;
  }

  if (has("daysOfWeek")) {
    data.daysOfWeek =
      typeof source.daysOfWeek === "string" && source.daysOfWeek.trim()
        ? source.daysOfWeek.trim()
        : "ALL";
  }

  // Per-block timing mode. An explicit rulesJson is authoritative; otherwise
  // an explicit timingMode + this block's own meal fields is normalized into
  // the same stored shape. Blocks without either keep their stored mode.
  const timingModePatch = resolveTimingModePatch(source);
  if (!timingModePatch.ok) {
    return { ok: false, error: timingModePatch.error };
  }
  if (timingModePatch.handled) {
    data.rulesJson = timingModePatch.rulesJson;
  }

  return { ok: true, data };
}

/** Shared cross-field guard for a start/end pair. */
function invalidDateOrder(start: Date | null | undefined, end: Date | null | undefined): boolean {
  return Boolean(start && end && end.getTime() <= start.getTime());
}

function prismaErrorResponse(error: unknown) {
  if (error instanceof MealTimingError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      return NextResponse.json({ error: "رکورد مورد نظر یافت نشد." }, { status: 404 });
    }
    if (error.code === "P2034") return NextResponse.json({ error: "برنامه هم‌زمان تغییر کرده است. فهرست را به‌روز کنید." }, { status: 409 });
    if (error.code === "P2002") {
      return NextResponse.json({ error: "رکورد تکراری است و امکان ذخیره وجود ندارد." }, { status: 400 });
    }
  }
  return null;
}

// GET /api/admin/schedules
export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const todayStart = getTehranTodayStart();
    const todayEnd = getTehranTodayEnd();

    const schedules = await prisma.schedule.findMany({
      where:{archivedAt:null,OR:[{medicationId:null},{prescriptionId:null,medication:{prescriptions:{none:{}}}},{prescription:{currentFor:{isNot:null}}}]},
      include: {
        medication: {
          select: {
            id: true,
            nameFa: true,
            nameEn: true,
            boxNumber: true,
            dosage: true,
            stockCount: true,
            isActive: true,
          },
        },
        prescription: {
          select: {
            id: true,
            doctorName: true,
            prescribedAt: true,
            notes: true,
            isActive: true,
            endedAt: true,
            endedReason: true,
          },
        },
        taskLogs: {
          // All recorded outcomes close a slot, but only DONE counts as completed.
          where: {
            completedAt: {
              gte: todayStart,
              lte: todayEnd,
            },
          },
          select: {
            id: true,
            status: true,
            completedAt: true,
            occurrenceTime: true,
            isOffSchedule: true,
            offScheduleMinutes: true,
            notes: true,
            nurse: {
              select: { fullName: true },
            },
          },
          orderBy: { completedAt: "asc" },
        },
      },
      orderBy: [{ isActive: "desc" }, { targetTime: "asc" }],
    });

    // Replaced-prescription historical schedules belong to medication history /
    // prescription archive and stay hidden from /schedules. Also hide legacy
    // unlinked inactive schedules (prescriptionId == null) for medications that
    // already have an active schedule, so superseded pre-prescription rows never
    // appear duplicated in the inactive section.
    const activeMedIds = new Set(
      schedules
        .filter((s) => s.isActive && s.medicationId)
        .map((s) => s.medicationId as string)
    );
    const visibleSchedules = schedules.filter((s) => {
      if (
        !s.isActive &&
        s.medicationId &&
        s.prescription &&
        !s.prescription.isActive &&
        s.prescription.endedReason === "جایگزینی با نسخه جدید"
      ) {
        return false;
      }
      if (
        !s.isActive &&
        s.medicationId &&
        !s.prescriptionId &&
        activeMedIds.has(s.medicationId)
      ) {
        return false;
      }
      return true;
    });

    const slots = await prisma.mealTimeSlot.findMany();
    const enriched = visibleSchedules.map((s) => {
      const meal = displayMeal(s, slots);
      if (meal) {
        s.targetTime = meal.targetTime ?? s.targetTime;
        s.rulesJson = meal.rulesJson ?? null;
      }
      const isExpired = s.endDate ? new Date(s.endDate).getTime() < todayStart.getTime() : false;
      let status: "ACTIVE" | "INACTIVE" | "EXPIRED" = "ACTIVE";
      if (!s.isActive) status = "INACTIVE";
      else if (isExpired) status = "EXPIRED";

      const recurrenceText = formatRecurrenceText(
        s.intervalUnit,
        s.intervalValue,
        s.targetTime,
        s.endDate,
        s.startDate
      );

      const offScheduleLogsToday = s.taskLogs
        .filter((l) => l.status === "DONE" && l.isOffSchedule)
        .map((l) => ({
          id: l.id,
          completedAt: l.completedAt,
          occurrenceTime: l.occurrenceTime || s.targetTime,
          offScheduleMinutes: l.offScheduleMinutes ?? null,
          nurseName: l.nurse?.fullName || "پرستار",
          notes: l.notes || null,
        }));

      return {
        id: s.id,
        groupId: s.groupId,
        title: s.title,
        targetTime: s.targetTime,
        category: s.category,
        itemType: s.itemType,
        mealRelation: s.mealRelation,
        startDate: s.startDate,
        intervalUnit: s.intervalUnit || "DAYS",
        intervalValue: s.intervalValue || 1,
        endDate: s.endDate,
        requiresNote: s.requiresNote || false,
        vitalType: s.vitalType || null,
        legSide: s.legSide || null,
        daysOfWeek: s.daysOfWeek || "ALL",
        rulesJson: s.rulesJson || null,
        isActive: s.isActive,
        status,
        recurrenceText,
        medication: s.medication,
        prescription: s.prescription,
        pendingTimesToday: occurrencesForDay(s, s.targetTime, todayStart).filter(time =>
          !s.taskLogs.some(log => s.intervalUnit !== "HOURS" || !log.occurrenceTime || log.occurrenceTime === time)),
        completedTodayCount: s.taskLogs.filter(log => log.status === "DONE").length,
        isCompletedToday: s.taskLogs.some((l) => l.status === "DONE"),
        offScheduleLogsToday,
        hasOffScheduleToday: offScheduleLogsToday.length > 0,
        createdAt: s.createdAt,
      };
    });

    const stats = {
      total: enriched.length,
      active: enriched.filter((s) => s.status === "ACTIVE").length,
      inactive: enriched.filter((s) => s.status === "INACTIVE").length,
      expired: enriched.filter((s) => s.status === "EXPIRED").length,
      offScheduleTodayCount: enriched.filter((s) => s.hasOffScheduleToday).length,
    };

    return NextResponse.json({ schedules: enriched, stats });
  } catch (error) {
    console.error("GET schedules error:", error);
    return NextResponse.json({ error: "Failed to load schedules" }, { status: 500 });
  }
}

// POST /api/admin/schedules
export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, any>;
    try {
      body = await request.json();
      if (!body || Array.isArray(body) || typeof body !== "object") return badRequest("بدنه درخواست نامعتبر است");
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

    const {
      title,
      category,
      itemType,
      targetTime,
      times,
      blocks,
      startDate,
      intervalUnit = "DAYS",
      intervalValue = 1,
      endDate,
      requiresNote = false,
      vitalType,
      legSide,
      mealRelation,
      daysOfWeek = "ALL",
      medicationId,
      rulesJson,
      discontinueMedIds,
      discontinueReason,
    } = body;

    if (!title || !category) {
      return badRequest("عنوان، دسته‌بندی و ساعت انجام الزامی هستند.");
    }
    if (typeof title !== "string" || !title.trim()) {
      return badRequest("عنوان فعالیت الزامی است.");
    }
    if (title.trim().length > MAX_TITLE_LENGTH) {
      return badRequest("عنوان فعالیت بیش از حد طولانی است.");
    }
    if (!SCHEDULE_CATEGORIES.includes(category)) {
      return badRequest("دسته‌بندی فعالیت نامعتبر است.");
    }
    // P4: `blocks` carries the full per-time fields. The legacy `times` and
    // single `targetTime` payloads stay supported for older clients.
    const rawBlocks: unknown[] | null = Array.isArray(blocks) ? blocks : null;
    const rawBlockInputs: Record<string, unknown>[] = [];
    if (rawBlocks) {
      if (rawBlocks.length === 0) {
        return badRequest("حداقل یک زمان اجرا لازم است.");
      }
      for (const rawBlock of rawBlocks) {
        if (!rawBlock || typeof rawBlock !== "object") {
          return badRequest("بلوک زمانی نامعتبر است.");
        }
        rawBlockInputs.push(rawBlock as Record<string, unknown>);
      }
    } else if (Array.isArray(times) && times.length > 0) {
      for (const rawTime of times) {
        rawBlockInputs.push({ targetTime: rawTime });
      }
    } else {
      rawBlockInputs.push({ targetTime });
    }
    if (!INTERVAL_UNITS.includes(String(intervalUnit))) {
      return badRequest("بازه تکرار فعالیت نامعتبر است.");
    }
    const parsedIntervalValue = Number(intervalValue);
    if (!Number.isInteger(parsedIntervalValue) || parsedIntervalValue < 1 || parsedIntervalValue > 1000) {
      return badRequest("تعداد تکرار باید عددی بین ۱ تا ۱۰۰۰ باشد.");
    }
    if (itemType !== undefined && itemType !== null && !ITEM_TYPES.includes(String(itemType))) {
      return badRequest("نوع فعالیت نامعتبر است.");
    }

    const startParsed = parseOptionalDate(startDate, "تاریخ شروع");
    if (!startParsed.ok) return badRequest(startParsed.error);
    const parsedStartDate = startParsed.date || new Date();

    const endParsed = parseOptionalDate(endDate, "تاریخ پایان");
    if (!endParsed.ok) return badRequest(endParsed.error);
    const parsedEndDate = endParsed.date;

    if (parsedEndDate && parsedEndDate.getTime() <= parsedStartDate.getTime()) {
      return badRequest("تاریخ پایان باید بعد از تاریخ شروع باشد.");
    }

    let cleanRulesJson: string | null = null;
    if (rulesJson !== undefined && rulesJson !== null && String(rulesJson).trim()) {
      const rawRules = typeof rulesJson === "string" ? rulesJson : JSON.stringify(rulesJson);
      try {
        JSON.parse(rawRules);
        cleanRulesJson = rawRules;
      } catch {
        return badRequest("تنظیمات زمان‌بندی فعالیت نامعتبر است.");
      }
    }

    // Resolve every block: per-block timing fields override the shared
    // defaults, while omitted fields inherit the shared payload.
    const scheduleBlocks: Array<Record<string, any>> = [];
    for (const rawBlock of rawBlockInputs) {
      const parsedBlock = parseTimingFields(rawBlock);
      if (!parsedBlock.ok) return badRequest(parsedBlock.error);
      const blockData = parsedBlock.data;
      if (!blockData.targetTime) {
        return badRequest("ساعت انجام باید در قالب HH:MM باشد.");
      }

      const blockStartDate: Date =
        "startDate" in blockData ? blockData.startDate : parsedStartDate;
      const blockEndDate: Date | null =
        "endDate" in blockData ? blockData.endDate : parsedEndDate;
      if (invalidDateOrder(blockStartDate, blockEndDate)) {
        return badRequest("تاریخ پایان باید بعد از تاریخ شروع باشد.");
      }

      if ((blockData.intervalUnit ?? intervalUnit) === "ONCE" && !blockData.startDate && !startParsed.date)
        return badRequest("تاریخ شروع فعالیت یک‌باره الزامی است.");
      scheduleBlocks.push({
        targetTime: blockData.targetTime,
        startDate: blockStartDate,
        endDate: blockEndDate,
        intervalUnit:
          "intervalUnit" in blockData ? blockData.intervalUnit : intervalUnit,
        intervalValue:
          "intervalValue" in blockData
            ? blockData.intervalValue
            : Math.round(parsedIntervalValue),
        requiresNote:
          "requiresNote" in blockData ? blockData.requiresNote : Boolean(requiresNote),
        vitalType: "vitalType" in blockData ? blockData.vitalType : (vitalType || null),
        mealRelation:
          "mealRelation" in blockData ? blockData.mealRelation : (mealRelation || null),
        daysOfWeek:
          "daysOfWeek" in blockData
            ? blockData.daysOfWeek
            : (typeof daysOfWeek === "string" && daysOfWeek.trim() ? daysOfWeek.trim() : "ALL"),
        rulesJson: "rulesJson" in blockData ? blockData.rulesJson : cleanRulesJson,
      });
    }

    // One server-generated group id for all rows of a multi-time block. A
    // single block stays ungrouped (backward compatible); a client-supplied
    // groupId is never trusted.
    const sharedGroupId = scheduleBlocks.length > 1 ? randomUUID() : null;

    // Verify linked medication is active
    if (medicationId) {
      const linkedMed = await prisma.medication.findUnique({ where: { id: medicationId } });
      if (!linkedMed) {
        return badRequest("داروی انتخابی یافت نشد.");
      }
      if (!linkedMed.isActive) {
        return badRequest(
          "امکان ثبت یا فعال‌سازی فعالیت برای داروی غیرفعال وجود ندارد. ابتدا وضعیت دارو را به فعال تغییر دهید."
        );
      }
    }

    // Self-id guard: never discontinue the very medication this schedule links
    // to, and de-duplicate the replacement list.
    const selfMedicationId = medicationId ? String(medicationId) : null;
    const cleanDiscontinueIds = Array.isArray(discontinueMedIds)
      ? Array.from(
          new Set(
            discontinueMedIds
              .map((id: unknown) => String(id))
              .filter((id: string) => Boolean(id) && id !== selfMedicationId)
          )
        )
      : [];

    // Schedule creation + medication discontinuation are one atomic unit.
    const schedules = await prisma.$transaction(async (tx) => {
      if (selfMedicationId) {
        const currentMed = await tx.medication.findUnique({ where: { id: selfMedicationId } });
        if (!currentMed) {
          throw new MealTimingError("داروی انتخابی یافت نشد.", 400);
        }
        if (await tx.prescription.count({where:{medicationId:selfMedicationId}}))
          throw new MealTimingError("از بخش نسخه دارو استفاده کنید.",409);
        if (!currentMed.isActive) {
          throw new MealTimingError(
            "امکان ثبت یا فعال‌سازی فعالیت برای داروی غیرفعال وجود ندارد. ابتدا وضعیت دارو را به فعال تغییر دهید.",
            400
          );
        }
      }
      await resolveScheduleTimings(tx, scheduleBlocks, true);
      for (const row of scheduleBlocks) {
        if (row.intervalUnit !== "ONCE") continue;
        const [hour,minute] = row.targetTime.split(":").map(Number);
        const slot = tehranMoment(row.startDate).startOf("day").hour(hour).minute(minute);
        if (!row.startDate || slot.isBefore(tehranMoment(), "minute") ||
            !occurrencesForDay(row as Parameters<typeof occurrencesForDay>[0], row.targetTime, row.startDate).length)
          throw new MealTimingError("زمان فعالیت یک‌باره باید در روز مجاز، داخل بازه و در گذشته نباشد.");
      }
      const timings = scheduleBlocks.map(row => ({ ...row, targetTime: String(row.targetTime) }));
      if (medicationId) await assertMedicationTimings(tx, medicationId, timings);
      if (findDuplicateTimingSignature(timings) !== null)
        throw new MealTimingError("ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد.");
      const created: any[] = [];
      const isDvtSchedule =
        category === "dvt_care" ||
        itemType === "dvt_care" ||
        scheduleBlocks.some((b) => b.vitalType === "dvt_care");
      const cleanLegSide = typeof legSide === "string" && legSide.trim() ? legSide.trim() : null;
      if (isDvtSchedule && cleanLegSide && !VALID_LEG_SIDES.has(cleanLegSide)) {
        throw new MealTimingError("سمت پا باید پای راست، پای چپ یا هر دو پا باشد.");
      }
      const sharedData = {
        title: title.trim(),
        category,
        itemType: itemType || (category === "medication" ? "medication" : "routine_task"),
        legSide: isDvtSchedule ? cleanLegSide || "both" : null,
        medicationId: medicationId || null,
        isActive: true,
        groupId: sharedGroupId,
      };

      // Every block carries its own time, start/end date, interval, weekdays,
      // meal relation and rules; the whole block set commits atomically.
      for (const block of scheduleBlocks) {
        const row = await tx.schedule.create({
          data: { ...sharedData, ...block, targetTime: block.targetTime },
          include: {
            medication: true,
          },
        });
        created.push(row);
      }

      if (cleanDiscontinueIds.length > 0) {
        const reasonText =
          typeof discontinueReason === "string" && discontinueReason.trim()
            ? discontinueReason.trim()
            : `توقف و جایگزینی با تسک دارویی ${title.trim()}`;

        for (const discontinuedId of cleanDiscontinueIds) {
          const prevMed = await tx.medication.findUnique({ where: { id: discontinuedId } });
          // Already discontinued -> idempotent skip (no duplicate history rows).
          if (!prevMed || !prevMed.isActive) continue;

          await tx.medication.update({
            where: { id: discontinuedId },
            data: {
              isActive: false,
              discontinuedAt: new Date(),
              discontinuedReason: reasonText,
              discontinuedBy: user.fullName || "سرپرست پرونده",
              replacedById: selfMedicationId,
            },
          });
          const prevSchedules = await tx.schedule.findMany({
            where: { medicationId: discontinuedId, isActive: true },
            select: { id: true },
            orderBy: { targetTime: "asc" },
          });
          const stoppedScheduleIds = prevSchedules.map((s) => s.id);
          await tx.prescription.updateMany({where:{medicationId:discontinuedId,isActive:true},data:{isActive:false,endedAt:new Date(),endedReason:reasonText}});

          await tx.schedule.updateMany({
            where: { medicationId: discontinuedId, isActive: true },
            data: { isActive: false },
          });
          await tx.medicationHistory.create({
            data: {
              medicationId: discontinuedId,
              medicationName: prevMed.nameFa,
              actionType: "STOPPED",
              description: `داروی ${prevMed.nameFa} به علت ${reasonText} مصرف‌اش متوقف شد.`,
              reason: reasonText,
              doctorName: prevMed.doctorName || null,
              performedBy: user.fullName || "سرپرست پرونده",
              detailsJson: JSON.stringify({
                reason: reasonText,
                scheduleIds: stoppedScheduleIds,
                replacedById: selfMedicationId,
                source: "SCHEDULE_REPLACEMENT",
              }),
            },
          });
        }
      }

      return created;
    });

    // `schedule` is kept for older clients; `schedules` + `groupId` expose the
    // whole multi-time block.
    return NextResponse.json({
      success: true,
      schedule: schedules[0] ?? null,
      schedules,
      groupId: sharedGroupId,
    });
  } catch (error) {
    console.error("POST schedule error:", error);
    const mapped = prismaErrorResponse(error);
    if (mapped) return mapped;
    return NextResponse.json({ error: "Failed to create schedule" }, { status: 500 });
  }
}

// PATCH /api/admin/schedules
// Explicit field whitelist: never mass-assign the request body onto the row.
const PATCHABLE_FIELDS = [
  "title",
  "category",
  "itemType",
  "targetTime",
  "startDate",
  "intervalUnit",
  "intervalValue",
  "endDate",
  "requiresNote",
  "vitalType",
  "legSide",
  "mealRelation",
  "daysOfWeek",
  "medicationId",
  "rulesJson",
  "isActive",
];

async function requireCurrent(tx:Prisma.TransactionClient, id:string) {
  const row = await tx.schedule.findUniqueOrThrow({where:{id},include:{medication:{select:{
    currentPrescriptionId:true, _count:{select:{prescriptions:true}}
  }}}});
  if (row.archivedAt || (row.medication && (row.medication.currentPrescriptionId !== row.prescriptionId ||
      (!row.prescriptionId && row.medication._count.prescriptions))))
    throw new MealTimingError("نسخه بایگانی شده است.",409);
}

/** Shared helper: keep a Prescription's isActive aligned with its schedules. */
async function syncPrescriptionStatus(
  tx: Prisma.TransactionClient,
  prescriptionId: string | null | undefined,
  medicationId: string | null | undefined,
  nextScheduleIsActive: boolean
) {
  if (!prescriptionId) return;
  if (!nextScheduleIsActive) {
    const activeRemaining = await tx.schedule.count({
      where: { prescriptionId, isActive: true },
    });
    if (activeRemaining === 0) {
      await tx.prescription.updateMany({
        where: { id: prescriptionId, isActive: true },
        data: {
          isActive: false,
          endedAt: new Date(),
          endedReason: "غیرفعال‌سازی موقت از لیست فعالیت‌ها",
        },
      });
    }
    return;
  }

  const rx = await tx.prescription.findUniqueOrThrow({where: {id: prescriptionId}});
  if (rx.isActive) return;
  if (rx.endedReason !== "غیرفعال‌سازی موقت از لیست فعالیت‌ها")
    throw new MealTimingError("نسخه پایان یافته است. برای شروع مجدد مصرف نسخه جدید ثبت کنید.", 409);
  // Only reactivate this prescription if the medication has no other active prescription.
  const otherActiveRx = medicationId
    ? await tx.prescription.findFirst({
        where: { medicationId, id: { not: prescriptionId }, isActive: true },
        select: { id: true },
      })
    : null;
  if (otherActiveRx) throw new MealTimingError("نسخه دیگری فعال است.", 409);
  {
    await tx.prescription.updateMany({
      where: { id: prescriptionId, isActive: false },
      data: {
        isActive: true,
        endedAt: null,
        endedReason: null,
      },
    });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, any>;
    try {
      body = await request.json();
      if (!body || Array.isArray(body) || typeof body !== "object") return badRequest("بدنه درخواست نامعتبر است");
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

    const { id } = body;
    if (typeof id !== "string" || !id.trim()) {
      return badRequest("شناسه تسک الزامی است.");
    }

    const existingSchedule = await prisma.schedule.findUnique({ where: { id } });
    if (!existingSchedule) {
      return NextResponse.json({ error: "تسک یافت نشد." }, { status: 404 });
    }

    if (body.toggleGroup === true) {
      if (!existingSchedule.groupId || typeof body.isActive !== "boolean")
        return badRequest("گروه یا وضعیت فعالیت نامعتبر است.");
      const rows = await prisma.$transaction(async tx => {
        const groupId = existingSchedule.groupId!;
        const rows = await tx.schedule.findMany({where:{groupId}});
        if (!rows.some(row => row.id === id)) throw new MealTimingError("گروه تغییر کرده است.", 409);
        for (const row of rows) await requireCurrent(tx,row.id);
        if (body.isActive) {
          await resolveScheduleTimings(tx, rows, true);
          if (findDuplicateTimingSignature(rows) !== null) throw new MealTimingError("نوبت تکراری است.", 409);
          for (const medicationId of new Set(rows.map(r=>r.medicationId).filter(Boolean))) {
            if (!medicationId) continue;
            const med = await tx.medication.findUnique({where:{id:medicationId}});
            if (!med?.isActive) throw new MealTimingError("داروی این فعالیت غیرفعال است.", 409);
            await assertMedicationTimings(tx, medicationId, rows.filter(r=>r.medicationId===medicationId), rows.map(r=>r.id));
          }
        }
        await tx.schedule.updateMany({where:{groupId},data:{isActive:body.isActive}});
        for (const row of rows)
          await syncPrescriptionStatus(tx, row.prescriptionId, row.medicationId, body.isActive);
        return rows.length;
      });
      return NextResponse.json({success:true, count:rows});
    }

    // P4 group edits: `blocks` carries one entry per time slot, each with its
    // own full timing fields. Entries with an id are updated, entries without
    // an id are created and members missing from the list are deleted.
    const rawBlocks: unknown[] | null = Array.isArray(body.blocks) ? body.blocks : null;
    if (rawBlocks && rawBlocks.length === 0) {
      return badRequest("حداقل یک بلوک زمانی لازم است.");
    }
    let parsedBlocks: Array<{ id: string | null; data: Record<string, any> }> | null = null;
    if (rawBlocks) {
      const seenBlockIds = new Set<string>();
      parsedBlocks = [];
      for (const rawBlock of rawBlocks) {
        const block = rawBlock && typeof rawBlock === "object" ? (rawBlock as Record<string, unknown>) : {};
        const parsedBlock = parseTimingFields(block);
        if (!parsedBlock.ok) return badRequest(parsedBlock.error);
        if (!parsedBlock.data.targetTime) {
          return badRequest("ساعت انجام باید در قالب HH:MM باشد.");
        }
        const blockId = typeof block.id === "string" && block.id.trim() ? block.id.trim() : null;
        if (blockId) {
          if (seenBlockIds.has(blockId)) {
            return badRequest("بلوک زمانی تکراری در درخواست وجود دارد.");
          }
          seenBlockIds.add(blockId);
        }
        parsedBlocks.push({ id: blockId, data: parsedBlock.data });
      }
    }

    const data: Record<string, any> = {};

    if ("title" in body) {
      if (typeof body.title !== "string" || !body.title.trim()) {
        return badRequest("عنوان فعالیت الزامی است.");
      }
      if (body.title.trim().length > MAX_TITLE_LENGTH) {
        return badRequest("عنوان فعالیت بیش از حد طولانی است.");
      }
      data.title = body.title.trim();
    }

    if ("category" in body) {
      if (!SCHEDULE_CATEGORIES.includes(body.category)) {
        return badRequest("دسته‌بندی فعالیت نامعتبر است.");
      }
      data.category = body.category;
    }

    if ("itemType" in body) {
      if (!ITEM_TYPES.includes(String(body.itemType))) {
        return badRequest("نوع فعالیت نامعتبر است.");
      }
      data.itemType = body.itemType;
    }

    if ("targetTime" in body) {
      const cleanTargetTime = normalizeTargetTime(body.targetTime);
      if (!cleanTargetTime) {
        return badRequest("ساعت انجام باید در قالب HH:MM باشد.");
      }
      data.targetTime = cleanTargetTime;
    }

    if ("intervalUnit" in body) {
      if (!INTERVAL_UNITS.includes(String(body.intervalUnit))) {
        return badRequest("بازه تکرار فعالیت نامعتبر است.");
      }
      data.intervalUnit = body.intervalUnit;
    }

    if ("intervalValue" in body) {
      const parsedIntervalValue = Number(body.intervalValue);
      if (!Number.isInteger(parsedIntervalValue) || parsedIntervalValue < 1 || parsedIntervalValue > 1000) {
        return badRequest("تعداد تکرار باید عددی بین ۱ تا ۱۰۰۰ باشد.");
      }
      data.intervalValue = Math.round(parsedIntervalValue);
    }

    if ("startDate" in body) {
      const startParsed = parseOptionalDate(body.startDate, "تاریخ شروع");
      if (!startParsed.ok) return badRequest(startParsed.error);
      if (!startParsed.date) return badRequest("تاریخ شروع الزامی است.");
      data.startDate = startParsed.date;
    }

    if ("endDate" in body) {
      const endParsed = parseOptionalDate(body.endDate, "تاریخ پایان");
      if (!endParsed.ok) return badRequest(endParsed.error);
      data.endDate = endParsed.date;
    }

    // Cross-field guard on the *effective* dates (updated value or stored one).
    const effectiveStart: Date | null = data.startDate ?? existingSchedule.startDate;
    const effectiveEnd: Date | null = "endDate" in data ? data.endDate : existingSchedule.endDate;
    if (effectiveStart && effectiveEnd && effectiveEnd.getTime() <= effectiveStart.getTime()) {
      return badRequest("تاریخ پایان باید بعد از تاریخ شروع باشد.");
    }

    if ("requiresNote" in body) {
      data.requiresNote = Boolean(body.requiresNote);
    }
    if ("isActive" in body) {
      if (typeof body.isActive !== "boolean") {
        return badRequest("وضعیت فعالیت نامعتبر است.");
      }
      data.isActive = body.isActive;
    }
    if ("vitalType" in body) {
      data.vitalType = body.vitalType ? String(body.vitalType) : null;
    }
    const nextCategory = "category" in data ? data.category : existingSchedule.category;
    const nextVitalType = "vitalType" in data ? data.vitalType : existingSchedule.vitalType;
    const nextIsDvt = nextCategory === "dvt_care" || nextVitalType === "dvt_care";
    if ("legSide" in body) {
      const cleanSide = typeof body.legSide === "string" && body.legSide.trim() ? body.legSide.trim() : null;
      if (nextIsDvt && cleanSide && !VALID_LEG_SIDES.has(cleanSide)) {
        return badRequest("سمت پا باید پای راست، پای چپ یا هر دو پا باشد.");
      }
      data.legSide = nextIsDvt ? cleanSide || "both" : null;
    } else if (!nextIsDvt && ("category" in data || "vitalType" in data)) {
      data.legSide = null;
    }
    if ("mealRelation" in body) {
      data.mealRelation = body.mealRelation ? String(body.mealRelation) : null;
    }
    if ("daysOfWeek" in body) {
      data.daysOfWeek =
        typeof body.daysOfWeek === "string" && body.daysOfWeek.trim() ? body.daysOfWeek.trim() : "ALL";
    }
    if ("medicationId" in body && (body.medicationId || null) !== existingSchedule.medicationId) return badRequest("تغییر داروی فعالیت مجاز نیست.");
    if ("medicationId" in body) {
      data.medicationId = body.medicationId ? String(body.medicationId) : null;
    }
    if ("rulesJson" in body) {
      if (body.rulesJson === null || body.rulesJson === undefined || !String(body.rulesJson).trim()) {
        data.rulesJson = null;
      } else {
        const rawRules =
          typeof body.rulesJson === "string" ? body.rulesJson : JSON.stringify(body.rulesJson);
        try {
          JSON.parse(rawRules);
          data.rulesJson = rawRules;
        } catch {
          return badRequest("تنظیمات زمان‌بندی فعالیت نامعتبر است.");
        }
      }
    }

    // Per-block targetTime and rulesJson are authoritative during a group edit,
    // so a single shared value is dropped instead of being written to every
    // member: one block's timing mode can never overwrite another block's.
    if (parsedBlocks) {
      delete data.targetTime;
      delete data.rulesJson;
    }

    // No mass assignment: anything outside the whitelist is rejected outright.
    // `blocks`/`groupId` are handled explicitly above and never copied onto a row.
    const unsupportedKeys = Object.keys(body).filter(
      (key) =>
        key !== "id" &&
        key !== "blocks" &&
        key !== "groupId" &&
        !PATCHABLE_FIELDS.includes(key)
    );
    if (unsupportedKeys.length > 0) {
      return badRequest(`فیلد غیرمجاز در درخواست: ${unsupportedKeys.join("، ")}`);
    }
    if (Object.keys(data).length === 0 && !parsedBlocks) {
      return badRequest("هیچ فیلد قابل ویرایشی ارسال نشده است.");
    }

    const targetMedId =
      "medicationId" in data ? data.medicationId : existingSchedule.medicationId;
    const targetIsActive =
      "isActive" in data ? data.isActive : existingSchedule.isActive;

    if (targetMedId && targetIsActive) {
      const linkedMed = await prisma.medication.findUnique({ where: { id: targetMedId } });
      if (linkedMed && !linkedMed.isActive) {
        return badRequest(
          "فعالیت مربوط به این دارو نمی‌تواند فعال باشد زیرا خود دارو متوقف یا غیرفعال است."
        );
      }
    }

    // Group edit path: update known blocks, create new ones and remove the
    // blocks the caller dropped, all in one transaction.
    if (parsedBlocks) {
      // Existing groups keep their id. An ungrouped row that gains a second
      // block gets a fresh server-generated UUID; a single block stays null.
      // A client-supplied groupId is never trusted.
      const groupId =
        existingSchedule.groupId ||
        (parsedBlocks.length > 1 ? randomUUID() : null);
      // A brand-new group (first extra block of an ungrouped row) has no rows
      // stored yet, so membership starts from the edited row itself.
      const groupRows = existingSchedule.groupId
        ? await prisma.schedule.findMany({
            where: { groupId: existingSchedule.groupId },
            orderBy: { targetTime: "asc" },
          })
        : [existingSchedule];
      const groupRowsById = new Map(groupRows.map((row) => [row.id, row]));
      const memberIds = new Set(groupRows.map((row) => row.id));
      for (const block of parsedBlocks) {
        if (block.id && !memberIds.has(block.id)) {
          return badRequest("بلوک زمانی ارسالی متعلق به این گروه نیست.");
        }
      }
      const keptIds = new Set(
        parsedBlocks.filter((block) => block.id).map((block) => block.id as string)
      );
      const removedIds = groupRows
        .filter((row) => !keptIds.has(row.id))
        .map((row) => row.id);

      // New blocks inherit every shared field from the edited row; `data` (the
      // validated whitelist payload) overrides it where the user changed a field.
      const createBase = {
        title: existingSchedule.title,
        category: existingSchedule.category,
        itemType: existingSchedule.itemType,
        startDate: existingSchedule.startDate,
        intervalUnit: existingSchedule.intervalUnit,
        intervalValue: existingSchedule.intervalValue,
        endDate: existingSchedule.endDate,
        requiresNote: existingSchedule.requiresNote,
        vitalType: existingSchedule.vitalType,
        legSide: existingSchedule.legSide,
        mealRelation: existingSchedule.mealRelation,
        daysOfWeek: existingSchedule.daysOfWeek,
        medicationId: existingSchedule.medicationId,
        prescriptionId: existingSchedule.prescriptionId,
        rulesJson: existingSchedule.rulesJson,
        isActive: existingSchedule.isActive,
        groupId,
      };

      // Per-block date guard: each block may override the shared start/end, so
      // validate the effective pair for that row (stored row for existing
      // blocks, inherited create base for new blocks).
      for (const block of parsedBlocks) {
        const storedRow = block.id ? groupRowsById.get(block.id) : undefined;
        const effectiveStart: Date | null =
          block.data.startDate ??
          data.startDate ??
          storedRow?.startDate ??
          createBase.startDate;
        const effectiveEnd: Date | null =
          "endDate" in block.data
            ? block.data.endDate
            : ("endDate" in data
                ? data.endDate
                : (storedRow ? storedRow.endDate : createBase.endDate));
        if (invalidDateOrder(effectiveStart, effectiveEnd)) {
          return badRequest("تاریخ پایان باید بعد از تاریخ شروع باشد.");
        }
      }

      const groupSchedules = await prisma.$transaction(async (tx) => {
        await requireCurrent(tx,id);
        const currentRows = await tx.schedule.findMany({
          where: existingSchedule.groupId ? { groupId: existingSchedule.groupId } : { id },
        });
        if (currentRows.length !== groupRows.length || currentRows.some(row =>
          row.updatedAt.getTime() !== groupRowsById.get(row.id)?.updatedAt.getTime()))
          throw new MealTimingError("برنامه هم‌زمان تغییر کرده است. فهرست را به‌روز کنید.", 409);
        if (targetMedId && targetIsActive) {
          const currentMed = await tx.medication.findUnique({ where: { id: targetMedId } });
          if (currentMed && !currentMed.isActive) {
            throw new MealTimingError(
              "فعالیت مربوط به این دارو نمی‌تواند فعال باشد زیرا خود دارو متوقف یا غیرفعال است.",
              400
            );
          }
        }
        const effective = parsedBlocks.map(block => ({
          ...(block.id ? groupRowsById.get(block.id)! : createBase),
          ...data, ...block.data, targetTime: String(block.data.targetTime),
        }));
        await resolveScheduleTimings(tx, effective, true);
        if (targetMedId && targetIsActive) await assertMedicationTimings(tx, targetMedId, effective, [...memberIds]);
        if (findDuplicateTimingSignature(effective) !== null)
          throw new MealTimingError("ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد.");
        effective.forEach((row, i) => {
          parsedBlocks[i].data.daysOfWeek = row.daysOfWeek;
          parsedBlocks[i].data.targetTime = row.targetTime;
          parsedBlocks[i].data.rulesJson = row.rulesJson;
        });
        const rows: any[] = [];
        for (const block of parsedBlocks) {
          if (block.id) {
            rows.push(
              await tx.schedule.update({
                where: { id: block.id },
                data: { ...data, ...block.data, groupId },
                include: { medication: true },
              })
            );
          } else {
            rows.push(
              await tx.schedule.create({
                data: {
                  ...createBase,
                  ...data,
                  ...block.data,
                  targetTime: String(block.data.targetTime),
                  groupId,
                },
                include: { medication: true },
              })
            );
          }
        }
        if (removedIds.length > 0) {
          if (existingSchedule.medicationId) await tx.schedule.updateMany({where:{id:{in:removedIds}}, data:{archivedAt:new Date(),isActive:false,groupId:null}});
          else await tx.schedule.deleteMany({ where: { id: { in: removedIds } } });
        }
        if ("isActive" in data && existingSchedule.prescriptionId) {
          await syncPrescriptionStatus(
            tx,
            existingSchedule.prescriptionId,
            targetMedId,
            Boolean(data.isActive)
          );
        }
        return rows;
      });

      return NextResponse.json({ success: true, schedules: groupSchedules, groupId });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await requireCurrent(tx,id);
      if (targetMedId && targetIsActive) {
        const currentMed = await tx.medication.findUnique({ where: { id: targetMedId } });
        if (currentMed && !currentMed.isActive) {
          throw new MealTimingError(
            "فعالیت مربوط به این دارو نمی‌تواند فعال باشد زیرا خود دارو متوقف یا غیرفعال است.",
            400
          );
        }
      }
      if (["rulesJson", "targetTime", "daysOfWeek", "intervalUnit", "intervalValue", "startDate", "endDate", "medicationId"].some(key => key in data) || data.isActive) {
        const current = await tx.schedule.findUniqueOrThrow({ where: { id } });
        const effective = { ...current, ...data };
        await resolveScheduleTimings(tx, [effective]);
        if (targetMedId && targetIsActive) await assertMedicationTimings(tx, targetMedId, [effective], [id]);
        data.daysOfWeek = effective.daysOfWeek;
        data.targetTime = effective.targetTime;
        data.rulesJson = effective.rulesJson;
        if (current.groupId) {
          const peers = await tx.schedule.findMany({ where: { groupId: current.groupId, id: { not: id } } });
          const isMeal = (row: {rulesJson: string | null}) => !!readMealTimingRules(row.rulesJson);
          if (peers.some(row => isMeal(row) !== isMeal(effective)))
            throw new MealTimingError("نوع زمان‌بندی را برای کل فعالیت تغییر دهید.");
          if (findDuplicateTimingSignature([...peers, effective]) !== null)
            throw new MealTimingError("ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد.");
        }
      }
      const row = await tx.schedule.update({
        where: { id },
        data,
        include: { medication: true },
      });
      if ("isActive" in data && existingSchedule.prescriptionId) {
        await syncPrescriptionStatus(
          tx,
          existingSchedule.prescriptionId,
          row.medicationId,
          Boolean(data.isActive)
        );
      }
      return row;
    });

    return NextResponse.json({ success: true, schedule: updated });
  } catch (error) {
    console.error("PATCH schedule error:", error);
    const mapped = prismaErrorResponse(error);
    if (mapped) return mapped;
    return NextResponse.json({ error: "Failed to update schedule" }, { status: 500 });
  }
}

// DELETE /api/admin/schedules
export async function DELETE(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const groupId = searchParams.get("groupId");

    if (!id && !groupId) {
      return NextResponse.json({ error: "شناسه تسک یا گروه الزامی است." }, { status: 400 });
    }

    const deletedCount = await prisma.$transaction(async tx => {
      const rows = await tx.schedule.findMany({where:{...(groupId ? {groupId} : {id:id!}),archivedAt:null}});
      for (const row of rows) {
        if (!row.medicationId) {
          await tx.schedule.delete({where:{id:row.id}});
          continue;
        }
        await requireCurrent(tx,row.id);
        await tx.schedule.update({where:{id:row.id},data:{archivedAt:new Date(),isActive:false,groupId:null}});
        const rx = row.prescriptionId;
        if (!rx) continue;
        const remaining = await tx.schedule.count({where:{prescriptionId:rx,archivedAt:null}});
        if (!remaining) {
          await tx.medication.updateMany({where:{id:row.medicationId,currentPrescriptionId:rx},data:{currentPrescriptionId:null}});
          await tx.prescription.updateMany({where:{id:rx,isActive:true},data:{
            isActive:false,endedAt:new Date(),endedReason:"حذف فعالیت از لیست برنامه‌ها"
          }});
        } else await syncPrescriptionStatus(tx,rx,row.medicationId,false);
      }
      return rows.length;
    });
    if (!deletedCount) return NextResponse.json({error:"فعالیت یافت نشد."},{status:404});

    if (groupId) {
      return NextResponse.json({ success: true, deleted: deletedCount, groupId });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof MealTimingError) return NextResponse.json({error:error.message},{status:error.status});
    console.error("DELETE schedule error:", error);
    return NextResponse.json({ error: "Failed to delete schedule" }, { status: 500 });
  }
}
