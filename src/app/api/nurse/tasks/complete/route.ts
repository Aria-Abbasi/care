import { occurrencesForDay } from "@/lib/occurrences";
import { displayMeal } from "@/lib/mealEngine";
import { tehranMoment } from "@/lib/jalali";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import {
  OFF_SCHEDULE_THRESHOLD_MINUTES,
  computeOffScheduleMinutes,
} from "@/lib/scheduleForm";

const OUT_OF_STOCK_MESSAGE = "موجودی این دارو صفر است — اول خرید ثبت کن";

class Conflict extends Error { constructor(message: string, readonly status = 409) { super(message); } }

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه ثبت انجام فعالیت ندارد" }, { status: 403 });
    }

    const {
      scheduleId,
      taskTitle,
      adhocTitle,
      status = "DONE",
      notes,
      isAdHoc,
      category,
      medicationId,
      templateId,
      occurrenceTime,
    } = await request.json();
    const rawTitle = (taskTitle || adhocTitle || "").trim();

    if (!rawTitle) {
      return NextResponse.json({ error: "عنوان اقدام الزامی است" }, { status: 400 });
    }

    // Optional "HH:mm" of the occurrence the nurse actually tapped. Validated up
    // front so a malformed value never reaches the database.
    const rawOccurrenceTime =
      typeof occurrenceTime === "string" ? occurrenceTime.trim() : "";
    if (rawOccurrenceTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawOccurrenceTime)) {
      return NextResponse.json(
        { error: "ساعت خونه انتخاب‌شده نامعتبر است — قالب درست HH:mm است" },
        { status: 400 }
      );
    }

    const finalTitle = isAdHoc ? `[موردی] ${rawTitle}` : rawTitle;
    const cleanScheduleId = scheduleId ? String(scheduleId).split("_")[0] : null;

    if (!["DONE", "SKIPPED", "REFUSED"].includes(status))
      return NextResponse.json({error: "وضعیت ثبت نامعتبر است"}, {status: 400});
    const explicit = typeof medicationId === "string" ? medicationId.trim() || null : null;
    const cleanTemplateId = typeof templateId === "string" ? templateId.trim() || null : null;
    const log = await prisma.$transaction(async tx => {
        const completedAt = new Date();
        const day = tehranMoment(completedAt).startOf("day");
        const schedule = cleanScheduleId ? await tx.schedule.findUnique({
          where: {id: cleanScheduleId}, include: {prescription:true}
        }) : null;
        if (cleanScheduleId && (!schedule?.isActive || (schedule.prescription && (!schedule.prescription.isActive || schedule.prescription.medicationId !== schedule.medicationId))))
          throw new Conflict("این برنامه یا نسخه دیگر فعال نیست. فهرست را به‌روز کنید.");
        if (explicit && schedule && schedule.medicationId !== explicit)
          throw new Conflict("دارو با نوبت انتخابی مطابقت ندارد.");
        const targetMedicationId = schedule?.medicationId ?? explicit;
        if (!targetMedicationId && (schedule?.category === "medication" || schedule?.itemType === "medication"))
          throw new Conflict("داروی این نوبت پیدا نشد.");
        let cleanOccurrenceTime = rawOccurrenceTime || null;
        let occurrenceKey: string | null = null;
        if (schedule && targetMedicationId) {
          const meal = schedule.rulesJson ? displayMeal(schedule, await tx.mealTimeSlot.findMany()) : null;
          const slots = occurrencesForDay(schedule, meal?.targetTime ?? schedule.targetTime, completedAt);
          if (!cleanOccurrenceTime && slots.length === 1) cleanOccurrenceTime = slots[0];
          if (!cleanOccurrenceTime || !slots.includes(cleanOccurrenceTime))
            throw new Conflict("نوبت تغییر کرده یا برای امروز معتبر نیست. فهرست را به‌روز کنید.");
          const hourly = schedule.intervalUnit === "HOURS";
          occurrenceKey = JSON.stringify([schedule.id,day.valueOf(),hourly ? cleanOccurrenceTime : "daily"]);
          // Check pre-migration logs too. A moved daily meal is still the same dose.
          const previous = await tx.taskLog.findFirst({where:{
            scheduleId:schedule.id, completedAt:{gte:day.toDate(),lt:day.clone().add(1,"day").toDate()},
            ...(hourly ? {OR:[{occurrenceTime:cleanOccurrenceTime},{occurrenceTime:null}]} : {})
          }});
          if (previous) throw new Conflict("این نوبت قبلاً ثبت شده است.");
        }
        const stockDeducted = Boolean(targetMedicationId && status === "DONE");
        if (targetMedicationId) {
          const med = await tx.medication.findUnique({where:{id:targetMedicationId}});
          if (!med?.isActive) throw new Conflict("دارو متوقف شده یا موجود نیست.", schedule ? 409 : 400);
          if (stockDeducted) {
            const change = await tx.medication.updateMany({
              where:{id:med.id,isActive:true,stockCount:{gt:0}},data:{stockCount:{decrement:1}}
            });
            if (!change.count) throw new Conflict(OUT_OF_STOCK_MESSAGE);
          }
        }
        const diff = stockDeducted && cleanOccurrenceTime ? computeOffScheduleMinutes(cleanOccurrenceTime,completedAt) : null;
        const isOffSchedule = diff !== null && Math.abs(diff) > OFF_SCHEDULE_THRESHOLD_MINUTES;
        const offScheduleMinutes = isOffSchedule ? diff : null;
        const created = await tx.taskLog.create({
          data: {
            scheduleId: cleanScheduleId, stockDeducted, occurrenceKey,
            taskTitle: finalTitle,
            nurseId: user.id,
            status,
            notes: notes || null,
            completedAt,
            medicationId: targetMedicationId,
            templateId: cleanTemplateId,
            occurrenceTime: cleanOccurrenceTime,
            isOffSchedule,
            offScheduleMinutes,
          },
        });
        // If notes provided, also log to ClinicalNote for comprehensive history
        if (notes) {
          await tx.clinicalNote.create({
            data: {
              taskLogId: created.id,
              nurseId: user.id,
              category: category || (isAdHoc ? "general" : "task_report"),
              noteText: isAdHoc
                ? `اقدام موردی: ${rawTitle} - توضیحات: ${notes}`
                : `گزارش تسک: ${rawTitle} - توضیحات: ${notes}`,
              createdAt: new Date(),
            },
          });
        }

        return created;
      });
    return NextResponse.json({ success: true, log });
  } catch (error) {
    if (error instanceof Conflict) return NextResponse.json({error:error.message},{status:error.status});
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2034"].includes(error.code))
      return NextResponse.json({error:"ثبت هم‌زمان انجام شد. فهرست را به‌روز کنید."},{status:409});
    console.error("Task completion failed");
    return NextResponse.json({ error: "Failed to complete task" }, { status: 500 });
  }
}
