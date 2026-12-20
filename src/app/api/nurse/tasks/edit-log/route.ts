import { timerNote, vitalSummary } from "@/lib/vitalNotes";
import { digestiveText, isDigestive } from "@/lib/digestiveNotes";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { resolveTaskLinks, TaskLinkError } from "@/lib/taskLinks";
import { REVIEW_SECONDS } from "@/lib/timers";
import { formatDurationFa } from "@/lib/duration";

class StartConfirmation extends Error {
  constructor(readonly proposal: {start:string; previous:string; end:string; previousDuration:number|null}) {
    super("مدت واردشده بیشتر از زمان ثبت‌شده است. تغییر زمان شروع را تأیید کنید.");
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه ویرایش ثبت ندارد" }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body.taskLogId !== "string" || !body.taskLogId.trim()) {
      return NextResponse.json({ error: "شناسه دقیق ثبت الزامی است" }, { status: 400 });
    }

    const { notes, valueNum, systolic, diastolic, valueText } = body;
    const numeric = [valueNum, systolic, diastolic].filter(v => v != null);
    if (numeric.some(v => !Number.isFinite(v)) ||
        [systolic, diastolic].some(v => v != null && !Number.isSafeInteger(v)) ||
        [notes, valueText].some(v => v != null && (typeof v !== "string" || v.length > 5000))) {
      return NextResponse.json({ error: "مقدار یا توضیحات نامعتبر است." }, { status: 400 });
    }
    const updatedLog = await prisma.$transaction(async tx => {
      const { taskLog, session, vital } = await resolveTaskLinks(tx, body.taskLogId, user);
      const isDvt = Boolean(session || taskLog.timerId || vital?.type === "dvt_timer");
      if (!vital && (isDvt || numeric.length || valueText != null)) {
        throw new TaskLinkError("سنجش مرتبط با این ثبت یافت نشد.");
      }
      const duration = isDvt ? valueNum ?? session?.durationSeconds ?? taskLog.durationSeconds ?? vital?.valueNum : undefined;
      if (isDvt && (!Number.isInteger(duration) || duration < 1 || duration > REVIEW_SECONDS)) {
        throw new TaskLinkError("مدت مراقبت باید بین یک ثانیه و چهار ساعت باشد.", 400);
      }
      // A manual session's end is computed from start + duration. Real timer
      // stop timestamps remain historical events when the duration is corrected.
      const end = session?.isManual && valueNum != null
        ? new Date(session.startedAt.getTime() + duration * 1000) : undefined;
      if (end && end.getTime() > Date.now()) throw new TaskLinkError("زمان پایان جلسه نمی‌تواند در آینده باشد", 400);
      let correctedStart: Date | undefined;
      if (isDvt && !session?.isManual && valueNum != null && duration !== session?.durationSeconds) {
        if (!session?.endedAt) throw new TaskLinkError("زمان پایان جلسه قابل تأیید نیست.");
        const proposed = new Date(session.endedAt.getTime() - duration * 1000);
        if (proposed < session.startedAt) {
          const proposal = {start:proposed.toISOString(),previous:session.startedAt.toISOString(),
            end:session.endedAt.toISOString(),previousDuration:session.durationSeconds};
          const confirmed = body.confirmStart;
          if (!confirmed || confirmed.start!==proposal.start || confirmed.previous!==proposal.previous ||
              confirmed.end!==proposal.end || confirmed.previousDuration!==proposal.previousDuration)
            throw new StartConfirmation(proposal);
          correctedStart = proposed;
        } else if (body.confirmStart) throw new TaskLinkError("ثبت تغییر کرده است. دوباره بررسی کنید.");
      }
      const userCleanNote = notes === undefined ? timerNote(taskLog.notes) : notes?.trim() || "";
      let updatedSummary = notes === undefined ? taskLog.notes : notes?.trim() || null;
      if (vital) {
        const finalNum = duration ?? valueNum ?? vital.valueNum;
        const finalSys = systolic ?? vital.systolic;
        const finalDia = diastolic ?? vital.diastolic;
        if (vital.type === "blood_pressure" && (systolic != null || diastolic != null)) {
          if (finalSys == null || finalDia == null || finalSys < 50 || finalSys > 300 ||
              finalDia < 20 || finalDia > 200 || finalSys <= finalDia) {
            throw new TaskLinkError("مقدار فشار خون نامعتبر است (سیستول باید بزرگ‌تر از دیاستول باشد).", 400);
          }
        }
        if (valueNum != null && !isDvt) {
          if ((vital.type === "water_intake" || vital.type === "urine_output") && (valueNum < 0 || valueNum > 10000)) {
            throw new TaskLinkError("مقدار مایعات باید بین ۰ تا ۱۰۰۰۰ سی‌سی باشد.", 400);
          }
          if (vital.type === "blood_sugar" && (valueNum < 20 || valueNum > 800)) {
            throw new TaskLinkError("مقدار قند خون باید بین ۲۰ تا ۸۰۰ باشد.", 400);
          }
          if (vital.type === "weight" && (valueNum < 0.5 || valueNum > 400)) {
            throw new TaskLinkError("وزن باید بین ۰.۵ تا ۴۰۰ کیلوگرم باشد.", 400);
          }
        }
        const digestive = isDigestive(vital.type) ? digestiveText(vital, notes, taskLog.notes) : null;
        const description = !digestive && !isDvt ? vitalSummary({ ...vital, valueNum: finalNum, systolic: finalSys, diastolic: finalDia }, undefined, notes === undefined ? vitalSummary(vital, taskLog.notes).note : notes) : null;
        await tx.vitalLog.update({
          where: { id: vital.id },
          data: {
            valueNum: finalNum, systolic: finalSys, diastolic: finalDia,
            valueText: isDvt ? formatDurationFa(duration) : digestive?.summary ?? valueText,
            extraData: digestive ? JSON.stringify(digestive.metadata) : description ? JSON.stringify(description.metadata) : undefined,
            recordedAt: end,
          },
        });

        const noteSuffix = userCleanNote ? ` - ${userCleanNote}` : "";
        if (digestive) {
          updatedSummary = digestive.summary;
        } else if (description) {
          updatedSummary = description.summary;
        } else if (vital.type === "dvt_timer") {
          const totalSec = Math.max(0, Math.min(Math.round(Number(finalNum) || 0), 4 * 60 * 60));
          const durStr = formatDurationFa(totalSec);
          updatedSummary = `مراقبت DVT: ${durStr} بالا بردن پا${taskLog.legSide === "left" ? "ی چپ" : taskLog.legSide === "right" ? "ی راست" : ""}${noteSuffix}`;
        }
      }

      const updatedLog = await tx.taskLog.update({
        where: { id: taskLog.id },
        data: { startedAt: correctedStart, durationSeconds: duration, notes: updatedSummary, completedAt: end },
      });

      if (session) {
        let history: unknown;
        try { history = session.editHistoryJson ? JSON.parse(session.editHistoryJson) : []; }
        catch { throw new TaskLinkError("تاریخچه ویرایش قابل خواندن نیست."); }
        if (!Array.isArray(history)) throw new TaskLinkError("تاریخچه ویرایش قابل خواندن نیست.");
        const editedAt = new Date();
        history.push({
          editedAt: editedAt.toISOString(), editedById: user.id, editedByName: user.fullName,
          previousStartedAt: session.startedAt, newStartedAt: correctedStart ?? session.startedAt,
          previousEndedAt: session.endedAt, newEndedAt: end ?? session.endedAt,
          previousDurationSeconds: session.durationSeconds, newDurationSeconds: duration,
          previousNotes: session.notes, newNotes: updatedSummary,
        });
        await tx.dvtSession.update({
          where: { id: session.id },
          data: {
            startedAt: correctedStart, durationSeconds: duration, endedAt: end, notes: updatedSummary,
            originalDurationSeconds: session.originalDurationSeconds ?? session.durationSeconds ?? taskLog.durationSeconds ?? duration,
            editedAt, editedById: user.id, editHistoryJson: JSON.stringify(history),
          },
        });
      }

      if (notes !== undefined) {
        const isAdhocNote = taskLog.taskTitle.startsWith("[موردی]");
        const rawTitle = isAdhocNote
          ? taskLog.taskTitle.replace(/^\[موردی\]\s*/, "").trim()
          : taskLog.taskTitle;
        const noteLabel = isAdhocNote ? "اقدام موردی" : "گزارش تسک";

        await tx.clinicalNote.updateMany({
          where: {
            nurseId: taskLog.nurseId,
            deletedAt: null, photoUrl: null, timerId: null,
            taskLogId: taskLog.id,
          },
          data: {
            noteText: userCleanNote ? `${noteLabel}: ${rawTitle} - توضیحات: ${userCleanNote}` : `${noteLabel}: ${rawTitle}`,
          },
        });
        // Only update the associated photo caption if it still mirrors this
        // task. Preserve independent captions and timer-start photographs.
        if (!isDvt) await tx.clinicalNote.updateMany({
          where: {
            nurseId: taskLog.nurseId, taskLogId: taskLog.id, deletedAt: null,
            timerId: null, photoUrl: {not: null},
            noteText: taskLog.notes === "ثبت تصویر بالینی" || !taskLog.notes ? "ثبت تصویر" : taskLog.notes,
          },
          data: {noteText: userCleanNote || "ثبت تصویر"},
        });
      }

      return updatedLog;
    });
    return NextResponse.json({
      success: true,
      message: "گزارش تسک با موفقیت به‌روزرسانی شد",
      log: updatedLog,
    });
  } catch (error) {
    if (error instanceof StartConfirmation) return NextResponse.json({
      error:error.message, confirmStart:error.proposal,
    },{status:409});
    if (error instanceof TaskLinkError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034", "P2025"].includes(error.code)) {
      return NextResponse.json({ error: "این ثبت هم‌زمان تغییر کرده است. فهرست را به‌روز کنید." }, { status: 409 });
    }
    console.error("Task edit error:", error);
    return NextResponse.json({ error: "Failed to edit task log" }, { status: 500 });
  }
}
