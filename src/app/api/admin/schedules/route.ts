import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { getTehranTodayStart, getTehranTodayEnd, formatRecurrenceText, tehranMoment } from "@/lib/jalali";

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHEDULE_CATEGORIES = ["medication", "meal", "vital", "dvt_care", "routine"];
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

function prismaErrorResponse(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      return NextResponse.json({ error: "رکورد مورد نظر یافت نشد." }, { status: 404 });
    }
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
      include: {
        medication: {
          select: {
            id: true,
            nameFa: true,
            nameEn: true,
            boxNumber: true,
            dosage: true,
            stockCount: true,
          },
        },
        taskLogs: {
          // Only real completions count as "completed today"; SKIPPED/REFUSED
          // logs are deliberately excluded.
          where: {
            status: "DONE",
            completedAt: {
              gte: todayStart,
              lte: todayEnd,
            },
          },
          select: {
            id: true,
            status: true,
            completedAt: true,
          },
        },
      },
      orderBy: [{ isActive: "desc" }, { targetTime: "asc" }],
    });

    const enriched = schedules.map((s) => {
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

      return {
        id: s.id,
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
        daysOfWeek: s.daysOfWeek || "ALL",
        rulesJson: s.rulesJson || null,
        isActive: s.isActive,
        status,
        recurrenceText,
        medication: s.medication,
        completedTodayCount: s.taskLogs.length,
        isCompletedToday: s.taskLogs.some((l) => l.status === "DONE"),
        createdAt: s.createdAt,
      };
    });

    const stats = {
      total: enriched.length,
      active: enriched.filter((s) => s.status === "ACTIVE").length,
      inactive: enriched.filter((s) => s.status === "INACTIVE").length,
      expired: enriched.filter((s) => s.status === "EXPIRED").length,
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
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

    const {
      title,
      category,
      itemType,
      targetTime,
      startDate,
      intervalUnit = "DAYS",
      intervalValue = 1,
      endDate,
      requiresNote = false,
      vitalType,
      mealRelation,
      daysOfWeek = "ALL",
      medicationId,
      rulesJson,
      discontinueMedIds,
      discontinueReason,
    } = body;

    if (!title || !targetTime || !category) {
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
    const cleanTargetTime = normalizeTargetTime(targetTime);
    if (!cleanTargetTime) {
      return badRequest("ساعت انجام باید در قالب HH:MM باشد.");
    }
    if (!INTERVAL_UNITS.includes(String(intervalUnit))) {
      return badRequest("بازه تکرار فعالیت نامعتبر است.");
    }
    const parsedIntervalValue = Number(intervalValue);
    if (!Number.isFinite(parsedIntervalValue) || parsedIntervalValue < 1 || parsedIntervalValue > 1000) {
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
    const schedule = await prisma.$transaction(async (tx) => {
      const created = await tx.schedule.create({
        data: {
          title: title.trim(),
          category,
          itemType: itemType || (category === "medication" ? "medication" : "routine_task"),
          targetTime: cleanTargetTime,
          startDate: parsedStartDate,
          intervalUnit,
          intervalValue: Math.round(parsedIntervalValue),
          endDate: parsedEndDate,
          requiresNote: Boolean(requiresNote),
          vitalType: vitalType || null,
          mealRelation: mealRelation || null,
          daysOfWeek: typeof daysOfWeek === "string" && daysOfWeek.trim() ? daysOfWeek.trim() : "ALL",
          medicationId: medicationId || null,
          rulesJson: cleanRulesJson,
          isActive: true,
        },
        include: {
          medication: true,
        },
      });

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

    return NextResponse.json({ success: true, schedule });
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
  "mealRelation",
  "daysOfWeek",
  "medicationId",
  "rulesJson",
  "isActive",
];

export async function PATCH(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, any>;
    try {
      body = await request.json();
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
      if (!Number.isFinite(parsedIntervalValue) || parsedIntervalValue < 1 || parsedIntervalValue > 1000) {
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
    if ("mealRelation" in body) {
      data.mealRelation = body.mealRelation ? String(body.mealRelation) : null;
    }
    if ("daysOfWeek" in body) {
      data.daysOfWeek =
        typeof body.daysOfWeek === "string" && body.daysOfWeek.trim() ? body.daysOfWeek.trim() : "ALL";
    }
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

    // No mass assignment: anything outside the whitelist is rejected outright.
    const unsupportedKeys = Object.keys(body).filter(
      (key) => key !== "id" && !PATCHABLE_FIELDS.includes(key)
    );
    if (unsupportedKeys.length > 0) {
      return badRequest(`فیلد غیرمجاز در درخواست: ${unsupportedKeys.join("، ")}`);
    }
    if (Object.keys(data).length === 0) {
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

    const updated = await prisma.schedule.update({
      where: { id },
      data,
      include: { medication: true },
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

    if (!id) {
      return NextResponse.json({ error: "شناسه تسک الزامی است." }, { status: 400 });
    }

    await prisma.schedule.delete({
      where: { id },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE schedule error:", error);
    return NextResponse.json({ error: "Failed to delete schedule" }, { status: 500 });
  }
}
