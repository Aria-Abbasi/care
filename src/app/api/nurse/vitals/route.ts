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
const DVT_TIMER_TYPES = ["dvt_care", "dvt_timer"];
const MAX_DVT_SECONDS = 4 * 60 * 60;

function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0 && seconds > 0) return `${minutes} دقیقه و ${seconds} ثانیه`;
  if (minutes > 0) return `${minutes} دقیقه`;
  return `${seconds} ثانیه`;
}

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function toFiniteNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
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

    let body: Record<string, any>;
    try {
      body = await request.json();
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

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
    const cleanOccurrenceTime = rawOccurrenceTime || null;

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

    const vital = await prisma.vitalLog.create({
      data: {
        nurseId: user.id,
        recordedAt: new Date(),
        type,
        valueNum: num,
        valueText: typeof valueText === "string" && valueText.trim() ? valueText.trim() : null,
        systolic: sys,
        diastolic: dia,
        mealTag: mealTag || null,
        bowelGrade: finalBowelGrade,
        laxativeGiven: typeof laxativeGiven === "string" && laxativeGiven.trim() ? laxativeGiven.trim() : null,
        extraData: extraData ? JSON.stringify(extraData) : null,
      },
    });

    const cleanScheduleId =
      scheduleId !== undefined && scheduleId !== null && String(scheduleId).trim()
        ? String(scheduleId).split("_")[0]
        : null;
    let valueSummary = "";
    if (type === "blood_sugar") valueSummary = `قند خون: ${num} mg/dL${mealTag ? ` (${mealTag})` : ""}`;
    else if (type === "blood_pressure") valueSummary = `فشار خون: ${sys}/${dia} mmHg`;
    else if (type === "water_intake") valueSummary = `مصرف مایعات: ${num} cc`;
    else if (type === "dvt_timer") valueSummary = `مراقبت DVT: ${formatDuration(num as number)} بالا بردن پا`;
    else if (type === "urine_output") valueSummary = `تخلیه ادرار: ${num} cc${valueText ? ` (${valueText})` : ""}`;
    else if (type === "bowel_movement")
      valueSummary = `کارکرد روده: ${finalBowelGrade || "طبیعی"}${laxativeGiven ? ` (ملین: ${laxativeGiven})` : ""}`;
    else if (type === "laxative") valueSummary = `مصرف ملین: ${laxativeGiven || "داروی ملین"}`;
    else if (type === "weight") valueSummary = `وزن: ${num} kg`;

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

    const taskLog = await prisma.taskLog.create({
      data: {
        scheduleId: cleanScheduleId,
        taskTitle: finalTaskTitle,
        nurseId: user.id,
        status: "DONE",
        notes: valueSummary || valueText || null,
        completedAt: new Date(),
        occurrenceTime: cleanOccurrenceTime,
        templateId:
          templateId !== undefined && templateId !== null && String(templateId).trim()
            ? String(templateId).trim()
            : null,
      },
    });

    // Unambiguously link taskLogId inside VitalLog extraData
    try {
      let extraObj: Record<string, any> = {};
      if (extraData) {
        extraObj = typeof extraData === "object" ? { ...extraData } : JSON.parse(extraData);
      }
      extraObj.taskLogId = taskLog.id;
      if (cleanScheduleId) extraObj.scheduleId = cleanScheduleId;
      if (templateId) extraObj.adhocTemplateId = String(templateId);
      if (category) extraObj.adhocCategory = String(category);

      await prisma.vitalLog.update({
        where: { id: vital.id },
        data: { extraData: JSON.stringify(extraObj) },
      });
    } catch {
      // Ignore serialization error if any
    }

    // A terminal DVT vital log means the nurse's own DVT timer is finished;
    // only that nurse's timer is cleared (never another nurse's running timer).
    if (type === "dvt_timer") {
      await prisma.activeTimer.deleteMany({
        where: { nurseId: user.id, timerType: { in: DVT_TIMER_TYPES } },
      });
    }

    return NextResponse.json({ success: true, vital, taskLog });
  } catch (error) {
    console.error("Vital log error:", error);
    return NextResponse.json({ error: "Failed to log vitals" }, { status: 500 });
  }
}
