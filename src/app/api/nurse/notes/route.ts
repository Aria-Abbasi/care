import { claimScheduledOccurrence, OccurrenceConflict } from "@/lib/occurrences";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { MAX_UPLOAD_BYTES, saveImage } from "@/lib/clinicalImages";

const ALLOWED_CATEGORIES = [
  "dvt_leg",
  "nails",
  "skin_wound",
  "incident",
  "pain",
  "general",
  "task_report",
];
const MAX_NOTE_LENGTH = 5000;

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

class NoteGuardError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES + 65536) {
      return NextResponse.json({ error: "حجم درخواست بیش از حد مجاز است" }, { status: 413 });
    }
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
    }

    for (const [key, value] of formData.entries()) {
      if ((key === "photo") === (typeof value === "string")) return badRequest("نوع داده نامعتبر است");
    }
    const rawCategory = (formData.get("category") as string) || "general";
    const category = ALLOWED_CATEGORIES.includes(rawCategory) ? rawCategory : "general";
    const noteText = ((formData.get("noteText") as string) || "").trim();
    const photo = formData.get("photo") as File | null;
    const scheduleId = formData.get("scheduleId") as string | null;
    const taskTitle = formData.get("taskTitle") as string | null;
    const templateId = formData.get("templateId") as string | null;
    const occurrenceTimeRaw = formData.get("occurrenceTime") as string | null;
    const markDoneRaw = formData.get("markDone");
    // Clinical notes never complete a task implicitly: a TaskLog is only
    // written when the caller explicitly asks to mark the task DONE.
    const markDone =
      markDoneRaw === "1" || markDoneRaw === "true" || markDoneRaw === "on";

    if (user.role === "VIEWER" && (category !== "dvt_leg" || markDone || !photo?.size)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const side = String(formData.get("legSide") || "").toLowerCase();
    if (side && !["left", "right", "both"].includes(side)) return badRequest("سمت پا نامعتبر است");
    const legSide = category === "dvt_leg" && side ? side : null;

    const rawOccurrenceTime =
      typeof occurrenceTimeRaw === "string" ? occurrenceTimeRaw.trim() : "";
    if (rawOccurrenceTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawOccurrenceTime)) {
      return badRequest("ساعت نوبت انتخاب‌شده نامعتبر است — قالب درست HH:mm است");
    }

    if (noteText.length > MAX_NOTE_LENGTH) {
      return badRequest("متن یادداشت بیش از حد طولانی است");
    }
    if (!noteText && (!photo || photo.size === 0)) {
      return badRequest("متن یادداشت یا تصویر الزامی است");
    }

    const cleanScheduleId =
      scheduleId && String(scheduleId).trim() ? String(scheduleId).split("_")[0] : null;
    const cleanTemplateId =
      templateId && String(templateId).trim() ? String(templateId).trim() : null;
    const cleanTaskTitle =
      taskTitle && String(taskTitle).trim() ? String(taskTitle).trim() : null;
    const rawMedicationId = formData.get("medicationId");
    const hasExplicitMedicationId =
      typeof rawMedicationId === "string" && rawMedicationId.trim().length > 0;

    if (markDone && hasExplicitMedicationId) {
      return NextResponse.json(
        { error: "تکمیل فعالیت دارویی فقط از مسیر ثبت دارو انجام می‌شود." },
        { status: 409 }
      );
    }

    const saved = photo?.size ? await saveImage(photo) : null;
    if (photo?.size && !saved) return badRequest("تصویر معتبر JPG، PNG یا WEBP تا سقف ۵ مگابایت ارسال کنید");
    const photoUrl = saved?.url ?? null;

    const result = await prisma.$transaction(async (tx) => {
      const completedAt = new Date();
      let cleanOccurrenceTime = rawOccurrenceTime || null;
      let occurrenceKey: string | null = null;
      let taskLog = null;
      if (markDone && (cleanScheduleId || cleanTemplateId || cleanTaskTitle)) {
        if (cleanScheduleId) {
          const schedule = await tx.schedule.findUnique({
            where: { id: cleanScheduleId },
          });
          if (!schedule) {
            throw new NoteGuardError("برنامه مورد نظر یافت نشد", 404);
          }
          if (
            schedule.category === "medication" ||
            schedule.itemType === "medication" ||
            Boolean(schedule.medicationId)
          ) {
            throw new NoteGuardError(
              "تکمیل فعالیت دارویی فقط از مسیر ثبت دارو انجام می‌شود و از طریق یادداشت بالینی مجاز نیست.",
              409
            );
          }
          if (
            schedule.category === "dvt_care" ||
            schedule.itemType === "dvt_care" ||
            schedule.vitalType === "dvt_care"
          ) {
            throw new NoteGuardError(
              "تکمیل فعالیت مراقبت DVT فقط از مسیر تایمر و جلسه DVT انجام می‌شود.",
              409
            );
          }
          const occurrence = await claimScheduledOccurrence(tx, schedule, cleanOccurrenceTime, completedAt);
          cleanOccurrenceTime = occurrence.time;
          occurrenceKey = occurrence.key;
        }

        if (cleanTemplateId) {
          const template = await tx.adhocSuggestion.findUnique({
            where: { id: cleanTemplateId },
            select: {
              id: true,
              category: true,
              vitalType: true,
              medicationId: true,
            },
          });
          if (
            template &&
            (Boolean(template.medicationId) || template.category === "medication")
          ) {
            throw new NoteGuardError(
              "تکمیل فعالیت دارویی فقط از مسیر ثبت دارو انجام می‌شود و از طریق یادداشت بالینی مجاز نیست.",
              409
            );
          }
          if (
            template &&
            (template.category === "dvt_care" || template.vitalType === "dvt_care")
          ) {
            throw new NoteGuardError(
              "تکمیل فعالیت مراقبت DVT فقط از مسیر تایمر و جلسه DVT انجام می‌شود.",
              409
            );
          }
        }

        taskLog = await tx.taskLog.create({
          data: {
            scheduleId: cleanScheduleId,
            taskTitle: cleanTaskTitle || (photoUrl ? "ثبت تصویر بالینی" : "یادداشت بالینی"),
            nurseId: user.id,
            status: "DONE",
            notes: noteText || (photoUrl ? "ثبت تصویر بالینی" : "یادداشت بالینی"),
            completedAt,
            occurrenceTime: cleanOccurrenceTime,
            occurrenceKey,
            templateId: cleanTemplateId,
          },
        });
      }

      const note = await tx.clinicalNote.create({
        data: {
          nurseId: user.id,
          category,
          legSide,
          taskLogId: taskLog?.id ?? null,
          noteText: noteText || (photoUrl ? "ثبت تصویر" : ""),
          photoUrl,
          createdAt: new Date(),
        },
      });

      return { note, taskLog };
    }).catch(async (error) => {
      await saved?.discard().catch(() => console.error("Failed to clean up orphan upload"));
      throw error;
    });

    return NextResponse.json({
      success: true,
      note: result.note,
      taskLog: result.taskLog,
    });
  } catch (error) {
    if (error instanceof NoteGuardError || error instanceof OccurrenceConflict) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2034"].includes(error.code))
      return NextResponse.json({ error: "ثبت هم‌زمان انجام شد. فهرست را به‌روز کنید." }, { status: 409 });
    console.error("Clinical note error:", error);
    return NextResponse.json({ error: "Failed to save note" }, { status: 500 });
  }
}
