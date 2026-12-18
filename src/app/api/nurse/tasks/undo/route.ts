import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { tehranMoment } from "@/lib/jalali";

// Prefixes written by tasks/complete and tasks/edit-log. Matching these exact
// prefixes (instead of a fuzzy "contains title") prevents unrelated clinical
// notes from being deleted on undo.
function clinicalNotePrefixes(taskTitle: string): string[] {
  if (taskTitle.startsWith("[موردی]")) {
    const rawTitle = taskTitle.replace(/^\[موردی\]\s*/, "").trim();
    return [
      `اقدام موردی: ${rawTitle} -`,
      // edit-log rewrites the text with the stored title (prefix included).
      `گزارش تسک: ${taskTitle} -`,
      `گزارش تسک: ${rawTitle} -`,
    ];
  }
  return [`گزارش تسک: ${taskTitle} -`];
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه لغو ثبت ندارد" }, { status: 403 });
    }

    let body: Record<string, any>;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const { taskLogId, scheduleId, occurrenceTime, legSide } = body;

    if (!taskLogId && !scheduleId) {
      return NextResponse.json({ error: "شناسه لاگ یا تسک الزامی است" }, { status: 400 });
    }
    if (taskLogId !== undefined && taskLogId !== null && typeof taskLogId !== "string") {
      return NextResponse.json({ error: "شناسه لاگ نامعتبر است" }, { status: 400 });
    }
    if (scheduleId !== undefined && scheduleId !== null && typeof scheduleId !== "string" && typeof scheduleId !== "number") {
      return NextResponse.json({ error: "شناسه تسک نامعتبر است" }, { status: 400 });
    }

    const isAdmin = user.role === "ADMIN";
    // Tehran "today" window for fallback lookups (not the server's UTC day).
    const todayStart = tehranMoment().startOf("day").toDate();
    const todayEnd = tehranMoment().endOf("day").toDate();

    // Find the task log to undo
    let taskLog: any = null;
    if (taskLogId) {
      taskLog = await prisma.taskLog.findUnique({
        where: { id: taskLogId },
        include: { schedule: true },
      });
    } else if (scheduleId) {
      const cleanScheduleId = String(scheduleId).split("_")[0];
      taskLog = await prisma.taskLog.findFirst({
        where: {
          scheduleId: cleanScheduleId,
          completedAt: { gte: todayStart, lte: todayEnd },
          ...(typeof occurrenceTime === "string" && occurrenceTime ? { occurrenceTime } : {}),
          ...(legSide === "left" || legSide === "right" ? { legSide } : {}),
          // Fallback lookups never touch another nurse's completion.
          ...(isAdmin ? {} : { OR: [{ nurseId: user.id }, { startedById: user.id }] }),
        },
        orderBy: { completedAt: "desc" },
        include: { schedule: true },
      });
    }

    if (!taskLog) {
      return NextResponse.json({ error: "لاگ مورد نظر یافت نشد" }, { status: 404 });
    }

    // Ownership: starter or finisher nurse may undo their DVT/task completion; admins may undo any.
    if (taskLog.nurseId !== user.id && taskLog.startedById !== user.id && !isAdmin) {
      return NextResponse.json(
        { error: "شما اجازه لغو این ثبت را ندارید" },
        { status: 403 }
      );
    }

    const logTime = new Date(taskLog.completedAt).getTime();
    const minTime = new Date(logTime - 15 * 60 * 1000);
    const maxTime = new Date(logTime + 15 * 60 * 1000);
    const taskTitle: string = taskLog.taskTitle || "";
    const notePrefixes = clinicalNotePrefixes(taskTitle);

    // 1. Restore one unit only when this completion actually deducted stock.
    //    New logs carry medicationId; legacy logs fall back to the schedule link.
    const restoreMedicationId = taskLog.medicationId || taskLog.schedule?.medicationId || null;

    // 2. Locate the exact related VitalLog (exact taskLogId link first).
    let detectedVitalType: string | null = taskLog.schedule?.vitalType || null;
    if (!detectedVitalType) {
      if (taskTitle.includes("قند خون") || taskTitle.includes("blood_sugar")) detectedVitalType = "blood_sugar";
      else if (taskTitle.includes("فشار خون") || taskTitle.includes("blood_pressure")) detectedVitalType = "blood_pressure";
      else if (taskTitle.includes("مصرف مایعات") || taskTitle.includes("آب") || taskTitle.includes("water_intake")) detectedVitalType = "water_intake";
      else if (taskTitle.includes("تخلیه ادرار") || taskTitle.includes("ادرار") || taskTitle.includes("urine_output")) detectedVitalType = "urine_output";
      else if (taskTitle.includes("DVT") || taskTitle.includes("بالا بردن پا") || taskTitle.includes("dvt_timer")) detectedVitalType = "dvt_timer";
    }

    // Atomic + idempotent: the taskLog delete decides whether the stock restore
    // and linked-record cleanup run, so a double-tap can never restore stock twice.
    const result = await prisma.$transaction(async (tx) => {
      const deleted = await tx.taskLog.deleteMany({ where: { id: taskLog.id } });
      if (deleted.count === 0) {
        return { alreadyUndone: true, removedVital: false };
      }

      if (taskLog.status === "DONE" && restoreMedicationId) {
        // updateMany is a no-op when the medication was deleted, so undo never 500s.
        await tx.medication.updateMany({
          where: { id: restoreMedicationId },
          data: { stockCount: { increment: 1 } },
        });
      }

      let relatedVital = await tx.vitalLog.findFirst({
        where: { nurseId: taskLog.nurseId, extraData: { contains: taskLog.id } },
      });

      if (!relatedVital && !taskLog.timerId && detectedVitalType) {
        relatedVital = await tx.vitalLog.findFirst({
          where: {
            nurseId: taskLog.nurseId,
            type: detectedVitalType,
            extraData: null,
            recordedAt: { gte: minTime, lte: maxTime },
          },
          orderBy: { recordedAt: "desc" },
        });
      }

      if (relatedVital) {
        await tx.vitalLog.deleteMany({ where: { id: relatedVital.id } });
      }

      if (taskLog.timerId) {
        await tx.timerEvent.create({ data: {
          timerId: taskLog.timerId, action: "UNDO", actorId: user.id, starterId: taskLog.startedById,
          startedAt: taskLog.startedAt ?? taskLog.completedAt, taskLogId: taskLog.id,
          taskTitle, legSide: taskLog.legSide, durationSeconds: taskLog.durationSeconds,
          scheduleId: taskLog.scheduleId, templateId: taskLog.templateId, occurrenceTime: taskLog.occurrenceTime,
        } });
      }

      if (taskLog.timerId || detectedVitalType === "dvt_timer") {
        await tx.dvtSession.updateMany({
          where: {
            OR: [
              ...(taskLog.timerId ? [{ timerId: taskLog.timerId }] : []),
              { taskLogId: taskLog.id },
            ],
          },
          data: {
            status: "UNDONE",
            taskLogId: null,
            vitalLogId: null,
            editedAt: new Date(),
            editedById: user.id,
          },
        });
      }

      // Only the clinical note created for this exact completion is removed
      // (same nurse, same 15-min window, exact generated title prefix).
      await tx.clinicalNote.deleteMany({
        where: {
          nurseId: taskLog.nurseId,
          photoUrl: null, deletedAt: null, timerId: null,
          OR: [
            { taskLogId: taskLog.id },
            { taskLogId: null, createdAt: { gte: minTime, lte: maxTime },
              OR: notePrefixes.map(prefix => ({ noteText: { startsWith: prefix } })) },
          ],
        },
      });

      return { alreadyUndone: false, removedVital: Boolean(relatedVital) };
    });

    if (result.alreadyUndone) {
      return NextResponse.json({
        success: true,
        alreadyUndone: true,
        message: "این ثبت قبلاً لغو شده بود",
      });
    }

    return NextResponse.json({
      success: true,
      removedVital: result.removedVital,
      message: "تسک با موفقیت لغو شد و به وضعیت در انتظار بازگشت",
    });
  } catch (error) {
    console.error("Task undo error:", error);
    return NextResponse.json({ error: "Failed to undo task" }, { status: 500 });
  }
}
