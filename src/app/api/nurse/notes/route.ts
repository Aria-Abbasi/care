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
    const cleanOccurrenceTime = rawOccurrenceTime || null;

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

    const saved = photo?.size ? await saveImage(photo) : null;
    if (photo?.size && !saved) return badRequest("تصویر معتبر JPG، PNG یا WEBP تا سقف ۵ مگابایت ارسال کنید");
    const photoUrl = saved?.url ?? null;

    const result = await prisma.$transaction(async (tx) => {
      let taskLog = null;
      if (markDone && (cleanScheduleId || cleanTemplateId || cleanTaskTitle)) {
        taskLog = await tx.taskLog.create({
          data: {
            scheduleId: cleanScheduleId,
            taskTitle: cleanTaskTitle || (photoUrl ? "ثبت تصویر بالینی" : "یادداشت بالینی"),
            nurseId: user.id,
            status: "DONE",
            notes: noteText || (photoUrl ? "ثبت تصویر بالینی" : "یادداشت بالینی"),
            completedAt: new Date(),
            occurrenceTime: cleanOccurrenceTime,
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
    console.error("Clinical note error:", error);
    return NextResponse.json({ error: "Failed to save note" }, { status: 500 });
  }
}
