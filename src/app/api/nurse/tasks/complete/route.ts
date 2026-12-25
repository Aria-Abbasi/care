import { isDrugSource, measurementType } from "@/lib/clinicalSource";
import { claimScheduledOccurrence, OccurrenceConflict } from "@/lib/occurrences";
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
  const mealRetry: {
    occurrenceKey: string | null;
    payload: { notes: string | null; status: string; taskTitle: string } | null;
  } = { occurrenceKey: null, payload: null };
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه ثبت انجام فعالیت ندارد" }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Conflict("بدنه درخواست نامعتبر است", 400);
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
    } = body;
    if ([taskTitle, adhocTitle, category, notes, scheduleId, templateId, medicationId]
          .some(v => v != null && (typeof v !== "string" || v.length > 5000)))
      throw new Conflict("اطلاعات فعالیت نامعتبر است", 400);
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
        const schedule = cleanScheduleId ? await tx.schedule.findUnique({
          where: {id: cleanScheduleId}, include: {prescription:true}
        }) : null;
        if (cleanScheduleId && (!schedule?.isActive || schedule.archivedAt || (schedule.prescription && (!schedule.prescription.isActive || schedule.prescription.medicationId !== schedule.medicationId))))
          throw new Conflict("این برنامه یا نسخه دیگر فعال نیست. فهرست را به‌روز کنید.");
        if (cleanScheduleId && cleanTemplateId)
          throw new Conflict("برنامه و قالب را هم‌زمان ارسال نکنید.");
        const template = cleanTemplateId ? await tx.adhocSuggestion.findUnique({where: {id: cleanTemplateId}}) : null;
        if (cleanTemplateId && !template?.isActive)
          throw new Conflict("فعالیت پرتکرار تغییر کرده است. فهرست را به‌روز کنید.");
        const source = schedule ?? template;
        if (status === "DONE" && source && measurementType(source))
          throw new Conflict("این فعالیت باید از فرم اختصاصی ثبت شود.");
        if (explicit && source && source.medicationId !== explicit)
          throw new Conflict("دارو با نوبت انتخابی مطابقت ندارد.");
        const targetMedicationId = source?.medicationId ?? explicit;
        if (!targetMedicationId && ((source && isDrugSource(source)) || category === "medication"))
          throw new Conflict("داروی این نوبت پیدا نشد.");
        // Do not silently choose a drug for a stale or incomplete template submission.
        if (template?.medicationId && !explicit)
          throw new Conflict("داروی قالب را تأیید کنید و دوباره ثبت کنید.");
        let cleanOccurrenceTime = rawOccurrenceTime || null;
        let occurrenceKey: string | null = null;
        // Retry of one open meal form is distinct from a new intentional entry.
        if (template?.category === "meal" && body.mealRequest != null) {
          if (typeof body.mealRequest !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.mealRequest))
            throw new Conflict("شناسه ثبت غذا معتبر نیست.", 400);
          occurrenceKey = JSON.stringify(["meal",user.id,template.id,body.mealRequest.toLowerCase()]);
          mealRetry.occurrenceKey = occurrenceKey;
          mealRetry.payload = { notes: notes || null, status, taskTitle: finalTitle };
          const previous = await tx.taskLog.findUnique({where:{occurrenceKey}});
          if (previous) {
            if (previous.notes !== mealRetry.payload.notes || previous.status !== status || previous.taskTitle !== finalTitle)
              throw new Conflict("این گزارش قبلاً ثبت شده است. برای تغییر از ویرایش استفاده کنید.");
            return previous;
          }
        }
        if (schedule) {
          const occurrence = await claimScheduledOccurrence(tx, schedule, cleanOccurrenceTime, completedAt);
          cleanOccurrenceTime = occurrence.time;
          occurrenceKey = occurrence.key;
        }
        const stockDeducted = Boolean(targetMedicationId && status === "DONE");
        if (targetMedicationId) {
          const med = await tx.medication.findUnique({where:{id:targetMedicationId}});
          if (!med?.isActive) throw new Conflict("دارو متوقف شده یا موجود نیست.", schedule ? 409 : 400);
          if (schedule && (med.currentPrescriptionId !== schedule.prescriptionId ||
              (!schedule.prescriptionId && await tx.prescription.count({where:{medicationId:med.id}}))))
            throw new Conflict("نسخه جاری تغییر کرده است.");
          if (stockDeducted) {
            const change = await tx.medication.updateMany({
              where:{id:med.id,isActive:true,stockCount:{gt:0}},data:{stockCount:{decrement:1}}
            });
            if (!change.count) throw new Conflict(OUT_OF_STOCK_MESSAGE);
          }
        }
        const diff = status === "DONE" && schedule && cleanOccurrenceTime ? computeOffScheduleMinutes(cleanOccurrenceTime, completedAt) : null;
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
    if (error instanceof Conflict || error instanceof OccurrenceConflict) return NextResponse.json({error:error.message},{status:error.status});
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && mealRetry.occurrenceKey && mealRetry.payload) {
      const previous = await prisma.taskLog.findUnique({ where: { occurrenceKey: mealRetry.occurrenceKey } });
      if (previous) {
        if (previous.notes !== mealRetry.payload.notes || previous.status !== mealRetry.payload.status || previous.taskTitle !== mealRetry.payload.taskTitle)
          return NextResponse.json({ error: "این گزارش قبلاً ثبت شده است. برای تغییر از ویرایش استفاده کنید." }, { status: 409 });
        return NextResponse.json({ success: true, log: previous });
      }
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2034"].includes(error.code))
      return NextResponse.json({error:"ثبت هم‌زمان انجام شد. فهرست را به‌روز کنید."},{status:409});
    console.error("Task completion failed");
    return NextResponse.json({ error: "Failed to complete task" }, { status: 500 });
  }
}
