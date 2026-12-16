import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { writeFile, mkdir } from "fs/promises";
import path from "path";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];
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

// Magic-byte detection: the stored file is an image only if its bytes really
// are JPEG/PNG/WEBP, regardless of the client-provided name or MIME type.
function detectImage(buffer: Buffer): { ext: string; mime: string } | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { ext: ".png", mime: "image/png" };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: ".webp", mime: "image/webp" };
  }
  return null;
}

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return badRequest("بدنه درخواست نامعتبر است");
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

    let photoUrl: string | null = null;

    if (photo && photo.size > 0) {
      if (photo.size > MAX_UPLOAD_BYTES) {
        return badRequest("حجم تصویر نباید بیشتر از ۵ مگابایت باشد");
      }

      const originalExt = path.extname(photo.name || "").toLowerCase();
      if (originalExt && !ALLOWED_EXTENSIONS.includes(originalExt)) {
        return badRequest("فرمت تصویر مجاز نیست؛ تنها JPG، PNG یا WEBP پذیرفته می‌شود");
      }

      const bytes = await photo.arrayBuffer();
      const buffer = Buffer.from(bytes);
      const detected = detectImage(buffer);
      if (!detected) {
        return badRequest("محتوای فایل با فرمت تصویر همخوانی ندارد");
      }

      const declaredMime = (photo.type || "").toLowerCase();
      const normalizedMime =
        declaredMime === "image/jpg" || declaredMime === "image/pjpeg"
          ? "image/jpeg"
          : declaredMime;
      if (
        normalizedMime &&
        normalizedMime !== "application/octet-stream" &&
        normalizedMime !== detected.mime
      ) {
        return badRequest("فرمت تصویر مجاز نیست؛ تنها JPG، PNG یا WEBP پذیرفته می‌شود");
      }

      // Extension and name are taken from the detected bytes (no client path).
      const filename = `care_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${detected.ext}`;
      const uploadDir = path.join(process.cwd(), "public", "uploads");

      await mkdir(uploadDir, { recursive: true });
      const filePath = path.join(uploadDir, filename);
      await writeFile(filePath, buffer);

      photoUrl = `/uploads/${filename}`;
    }

    const result = await prisma.$transaction(async (tx) => {
      const note = await tx.clinicalNote.create({
        data: {
          nurseId: user.id,
          category,
          noteText: noteText || (photoUrl ? "ثبت تصویر" : ""),
          photoUrl,
          createdAt: new Date(),
        },
      });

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

      return { note, taskLog };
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
