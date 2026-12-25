import { isDrugSource, measurementType } from "@/lib/clinicalSource";
import { vitalSummary } from "@/lib/vitalNotes";
import { digestiveText, isDigestive } from "@/lib/digestiveNotes";
import { claimScheduledOccurrence, OccurrenceConflict } from "@/lib/occurrences";
import { OFF_SCHEDULE_THRESHOLD_MINUTES, computeOffScheduleMinutes } from "@/lib/scheduleForm";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

// Canonical VitalLog types (see prisma/schema.prisma comment). "dvt_care" is
// the ad-hoc/UI alias of the "dvt_timer" VitalLog type (src/lib/adhoc-meta.ts).
const VITAL_TYPE_ALIASES: Record<string, string> = { dvt_care: "dvt_timer" };
const ALLOWED_VITAL_TYPES = [
  "blood_sugar",
  "blood_pressure",
  "water_intake",
  "urine_output",
  "bowel_movement",
  "laxative",
  "dvt_timer",
  "dvt_measurement",
  "weight",
  "mobility",
  "food_log",
];
const MEAL_TAGS = [
  "fasting",
  "2h_breakfast",
  "before_lunch",
  "2h_lunch",
  "before_dinner",
  "2h_dinner",
  "random",
];
const BOWEL_GRADES = ["partial", "1_plus", "2_plus", "3_plus", "normal"];

const MAX_DVT_SECONDS = 4 * 60 * 60;

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function inRange(value: number | null, min: number, max: number): boolean {
  return value !== null && value >= min && value <= max;
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه ثبت علائم حیاتی ندارد" }, { status: 403 });
    }

    let body: Record<string, any>;
    try {
      body = await request.json();
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

    if (!body || typeof body !== "object" || Array.isArray(body))
      return badRequest("بدنه درخواست نامعتبر است");
    const {
      type: rawType,
      valueNum,
      valueText,
      systolic,
      diastolic,
      mealTag,
      bowelGrade,
      laxativeGiven,
      extraData,
      category,
      templateId,
      scheduleId,
      taskTitle,
      occurrenceTime,
    } = body;

    const rawOccurrenceTime =
      typeof occurrenceTime === "string" ? occurrenceTime.trim() : "";
    if (rawOccurrenceTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawOccurrenceTime)) {
      return badRequest("ساعت نوبت انتخاب‌شده نامعتبر است — قالب درست HH:mm است");
    }

    const type =
      typeof rawType === "string" ? VITAL_TYPE_ALIASES[rawType.trim()] || rawType.trim() : "";

    if (!type) {
      return badRequest("نوع ثبت الزامی است");
    }
    if (!ALLOWED_VITAL_TYPES.includes(type)) {
      return badRequest("نوع ثبت بالینی نامعتبر است");
    }
    if (
      scheduleId !== undefined &&
      scheduleId !== null &&
      typeof scheduleId !== "string" &&
      typeof scheduleId !== "number"
    ) {
      return badRequest("شناسه تسک نامعتبر است");
    }
    if (
      templateId !== undefined &&
      templateId !== null &&
      typeof templateId !== "string" &&
      typeof templateId !== "number"
    ) {
      return badRequest("شناسه فعالیت پرتکرار نامعتبر است");
    }
    if (mealTag !== undefined && mealTag !== null && mealTag !== "" && !MEAL_TAGS.includes(mealTag)) {
      return badRequest("نوبت سنجش قند نامعتبر است");
    }

    if (valueNum != null && toFiniteNumber(valueNum) === null)
      return badRequest("مقدار عددی نامعتبر است");
    // Per-type validation: whitelist + finite numbers + physiologic ranges.
    let num: number | null = null;
    let sys: number | null = null;
    let dia: number | null = null;
    let finalBowelGrade: string | null = bowelGrade || null;

    if (type === "blood_sugar") {
      num = toFiniteNumber(valueNum);
      if (!inRange(num, 20, 800)) return badRequest("مقدار قند خون باید بین ۲۰ تا ۸۰۰ باشد");
    } else if (type === "blood_pressure") {
      sys = toFiniteNumber(systolic);
      dia = toFiniteNumber(diastolic);
      if (!inRange(sys, 50, 300)) return badRequest("مقدار سیستول باید بین ۵۰ تا ۳۰۰ باشد");
      if (!inRange(dia, 20, 200)) return badRequest("مقدار دیاستول باید بین ۲۰ تا ۲۰۰ باشد");
      if (!Number.isInteger(sys) || !Number.isInteger(dia)) return badRequest("فشار خون باید عدد صحیح باشد");
      if ((sys as number) <= (dia as number)) {
        return badRequest("سیستول باید بزرگ‌تر از دیاستول باشد");
      }
    } else if (type === "water_intake" || type === "urine_output") {
      num = toFiniteNumber(valueNum);
      if (!inRange(num, 0, 10000)) return badRequest("مقدار مایعات باید بین ۰ تا ۱۰۰۰۰ سی‌سی باشد");
    } else if (type === "bowel_movement") {
      num = toFiniteNumber(valueNum);
      if (finalBowelGrade && !BOWEL_GRADES.includes(finalBowelGrade)) {
        return badRequest("درجه کارکرد روده نامعتبر است");
      }
    } else if (type === "dvt_timer") {
      num = toFiniteNumber(valueNum);
      if (!inRange(num, 1, MAX_DVT_SECONDS)) {
        return badRequest("مدت تایمر DVT باید بین ۱ ثانیه تا ۴ ساعت باشد");
      }
      num = Math.round(num as number);
    } else if (type === "weight") {
      num = toFiniteNumber(valueNum);
      if (!inRange(num, 0.5, 400)) return badRequest("وزن باید بین ۰.۵ تا ۴۰۰ کیلوگرم باشد");
    } else if (type === "laxative") {
      num = toFiniteNumber(valueNum);
      if (laxativeGiven && typeof laxativeGiven !== "string") {
        return badRequest("نام داروی ملین نامعتبر است");
      }
    } else if (type === "mobility" || type === "food_log") {
      num = toFiniteNumber(valueNum);
    }

    const result = await prisma.$transaction(async tx => {
      const recordedAt = new Date();
      const cleanScheduleId =
        scheduleId !== undefined && scheduleId !== null && String(scheduleId).trim()
          ? String(scheduleId).split("_")[0]
          : null;
      let cleanOccurrenceTime = rawOccurrenceTime || null;
      let occurrenceKey: string | null = null;
      const cleanTemplateId = templateId == null ? "" : String(templateId).trim();
      if (cleanTemplateId) {
        if (cleanScheduleId) throw new OccurrenceConflict("برنامه و قالب هم‌زمان مجاز نیستند.");
        const template = await tx.adhocSuggestion.findUnique({where: {id: cleanTemplateId}});
        if (!template?.isActive || isDrugSource(template) || measurementType(template) !== type || type === "dvt_timer")
          throw new OccurrenceConflict("نوع ثبت با قالب فعالیت مطابقت ندارد.");
      }
      if (cleanScheduleId) {
        const schedule = await tx.schedule.findUnique({ where: { id: cleanScheduleId } });
        if (!schedule || isDrugSource(schedule) || measurementType(schedule) !== type || type === "dvt_timer")
          throw new OccurrenceConflict("نوع ثبت با برنامه فعالیت مطابقت ندارد.");
        const occurrence = await claimScheduledOccurrence(tx, schedule, cleanOccurrenceTime, recordedAt);
        cleanOccurrenceTime = occurrence.time;
        occurrenceKey = occurrence.key;
      }
      let metadata = extraData;
      if (typeof metadata === "string") {
        try { metadata = JSON.parse(metadata); } catch { metadata = { text: metadata }; }
      }
      const vital = await tx.vitalLog.create({
        data: {
          nurseId: user.id,
          recordedAt,
          type,
          valueNum: num,
          valueText: typeof valueText === "string" && valueText.trim() ? valueText.trim() : null,
          systolic: sys,
          diastolic: dia,
          mealTag: mealTag || null,
          bowelGrade: finalBowelGrade,
          laxativeGiven: typeof laxativeGiven === "string" && laxativeGiven.trim() ? laxativeGiven.trim() : null,
          extraData: metadata ? JSON.stringify(metadata) : null,
        },
      });

      const description = isDigestive(type) ? digestiveText(vital, undefined) : vitalSummary(vital);
      const valueSummary = description.summary;

      const defaultTitles: Record<string, string> = {
        blood_sugar: "ثبت قند خون",
        blood_pressure: "ثبت فشار خون",
        water_intake: "مصرف آب و مایعات",
        urine_output: "تخلیه ادرار",
        dvt_timer: "مراقبت DVT و بالا بردن پا",
        bowel_movement: "کنترل اجابت مزاج (کارکرد روده)",
        laxative: "مصرف داروی ملین",
        weight: "ثبت وزن",
        mobility: "ثبت تحرک",
        food_log: "ثبت دریافت غذا",
      };
      const finalTaskTitle =
        typeof taskTitle === "string" && taskTitle.trim()
          ? taskTitle.trim()
          : defaultTitles[type] || "ثبت بالینی پای تخت";

      const offDiff = cleanScheduleId && cleanOccurrenceTime
        ? computeOffScheduleMinutes(cleanOccurrenceTime, recordedAt)
        : null;
      const isOffSchedule = offDiff !== null && Math.abs(offDiff) > OFF_SCHEDULE_THRESHOLD_MINUTES;
      const offScheduleMinutes = isOffSchedule ? offDiff : null;

      const taskLog = await tx.taskLog.create({
        data: {
          scheduleId: cleanScheduleId,
          taskTitle: finalTaskTitle,
          nurseId: user.id,
          status: "DONE",
          notes: valueSummary || valueText || null,
          completedAt: recordedAt,
          occurrenceTime: cleanOccurrenceTime,
          occurrenceKey,
          isOffSchedule,
          offScheduleMinutes,
          templateId:
            templateId !== undefined && templateId !== null && String(templateId).trim()
              ? String(templateId).trim()
              : null,
        },
      });

      const linked = await tx.vitalLog.update({
        where: { id: vital.id },
        data: { valueText: isDigestive(type) ? valueSummary : undefined, extraData: JSON.stringify({
          ...description.metadata,
          taskLogId: taskLog.id, scheduleId: cleanScheduleId || undefined,
          adhocTemplateId: templateId || undefined, adhocCategory: category || undefined,
        }) },
      });
      return { vital: linked, taskLog };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof OccurrenceConflict)
      return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2034"].includes(error.code))
      return NextResponse.json({ error: "ثبت هم‌زمان انجام شد. فهرست را به‌روز کنید." }, { status: 409 });
    console.error("Vital log error:", error);
    return NextResponse.json({ error: "Failed to log vitals" }, { status: 500 });
  }
}
