import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { tehranMoment } from "@/lib/jalali";
import { formatDurationFa } from "@/lib/duration";

export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه ویرایش ثبت ندارد" }, { status: 403 });
    }

    const { taskLogId, scheduleId, occurrenceTime, legSide, notes, valueNum, systolic, diastolic, valueText } = await request.json();

    if (!taskLogId && !scheduleId) {
      return NextResponse.json({ error: "شناسه لاگ یا تسک الزامی است" }, { status: 400 });
    }

    const isAdmin = user.role === "ADMIN";
    // Tehran "today" window for fallback lookups (not the server's UTC day).
    const todayStart = tehranMoment().startOf("day").toDate();
    const todayEnd = tehranMoment().endOf("day").toDate();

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

    // Ownership: starter or finisher nurse may edit their completion; admins may edit any.
    if (taskLog.nurseId !== user.id && taskLog.startedById !== user.id && !isAdmin) {
      return NextResponse.json(
        { error: "شما اجازه ویرایش این ثبت را ندارید" },
        { status: 403 }
      );
    }

    // Helper: clean out any automated system prefixes from user's manual note
    function cleanUserNote(rawNote: string | null | undefined): string {
      if (!rawNote) return "";
      let cleaned = rawNote.trim();
      const prefixRegex = /^(?:مصرف مایعات|تخلیه ادرار|قند خون|فشار خون|مراقبت DVT|کارکرد روده|مصرف ملین)[^:]*:\s*[^-]+(?:-\s*)?/i;
      while (prefixRegex.test(cleaned)) {
        cleaned = cleaned.replace(prefixRegex, "").trim();
      }
      return cleaned;
    }

    // Determine vital type if applicable
    let detectedVitalType: string | null = taskLog.schedule?.vitalType || null;
    const taskTitle = taskLog.taskTitle || "";
    if (!detectedVitalType) {
      if (taskTitle.includes("قند خون") || taskTitle.includes("blood_sugar")) detectedVitalType = "blood_sugar";
      else if (taskTitle.includes("فشار خون") || taskTitle.includes("blood_pressure")) detectedVitalType = "blood_pressure";
      else if (taskTitle.includes("مصرف مایعات") || taskTitle.includes("آب") || taskTitle.includes("water_intake")) detectedVitalType = "water_intake";
      else if (taskTitle.includes("تخلیه ادرار") || taskTitle.includes("ادرار") || taskTitle.includes("urine_output")) detectedVitalType = "urine_output";
      else if (taskTitle.includes("DVT") || taskTitle.includes("بالا بردن پا") || taskTitle.includes("dvt_timer")) detectedVitalType = "dvt_timer";
      else if (taskTitle.includes("کارکرد روده") || taskTitle.includes("اجابت مزاج")) detectedVitalType = "bowel_movement";
      else if (taskTitle.includes("ملین")) detectedVitalType = "laxative";
    }

    // 1. Locate the exact related VitalLog
    let relatedVital: any = null;

    // A) Search by exact taskLogId stored in extraData (same nurse only)
    relatedVital = await prisma.vitalLog.findFirst({
      where: {
        nurseId: taskLog.nurseId,
        extraData: { contains: taskLog.id },
      },
    });

    // B) Fallback: match by detectedVitalType within 15 minutes
    if (!relatedVital && !taskLog.timerId && detectedVitalType) {
      const logTime = new Date(taskLog.completedAt).getTime();
      const minTime = new Date(logTime - 15 * 60 * 1000);
      const maxTime = new Date(logTime + 15 * 60 * 1000);

      relatedVital = await prisma.vitalLog.findFirst({
        where: {
          nurseId: taskLog.nurseId,
          type: detectedVitalType,
          extraData: null,
          recordedAt: { gte: minTime, lte: maxTime },
        },
        orderBy: { recordedAt: "desc" },
      });
    }

    // C) Fallback: same Tehran calendar day and same nurse, closest in time.
    //    Never borrows another nurse's vital or crosses the Tehran day boundary.
    if (!relatedVital && !taskLog.timerId && detectedVitalType) {
      const startOfDay = tehranMoment(taskLog.completedAt).startOf("day").toDate();
      const endOfDay = tehranMoment(taskLog.completedAt).endOf("day").toDate();

      const candidateVitals = await prisma.vitalLog.findMany({
        where: {
          nurseId: taskLog.nurseId,
          type: detectedVitalType,
          extraData: null,
          recordedAt: { gte: startOfDay, lte: endOfDay },
        },
      });

      if (candidateVitals.length > 0) {
        const logTime = new Date(taskLog.completedAt).getTime();
        candidateVitals.sort(
          (a, b) => Math.abs(a.recordedAt.getTime() - logTime) - Math.abs(b.recordedAt.getTime() - logTime)
        );
        relatedVital = candidateVitals[0];
      }
    }

    if (taskLog.timerId && (!relatedVital || (valueNum != null &&
        (!Number.isInteger(Number(valueNum)) || Number(valueNum) < 1 || Number(valueNum) > 14400)))) {
      return NextResponse.json({ error: "مدت یا ارتباط تایمر نامعتبر است." }, { status: 400 });
    }
    const updatedLog = await prisma.$transaction(async tx => {
      const userCleanNote = cleanUserNote(notes);
      let updatedSummary = userCleanNote || notes || null;

      if (relatedVital) {
        const updateData: any = {};
        if (valueNum !== undefined && valueNum !== null && !isNaN(Number(valueNum))) {
          updateData.valueNum = Number(valueNum);
        }
        if (valueText !== undefined) updateData.valueText = valueText;
        if (systolic !== undefined && systolic !== null && !isNaN(Number(systolic))) {
          updateData.systolic = Number(systolic);
        }
        if (diastolic !== undefined && diastolic !== null && !isNaN(Number(diastolic))) {
          updateData.diastolic = Number(diastolic);
        }

        if (taskLog.timerId) {
          const duration = Number(valueNum ?? taskLog.durationSeconds);
          updateData.valueNum = duration;
          updateData.valueText = formatDurationFa(duration);
        }
        await tx.vitalLog.update({
          where: { id: relatedVital.id },
          data: updateData,
        });

        // Update formatted note summary for task card display
        const finalNum = updateData.valueNum ?? relatedVital.valueNum;
        const finalSys = updateData.systolic ?? relatedVital.systolic;
        const finalDia = updateData.diastolic ?? relatedVital.diastolic;

        const noteSuffix = userCleanNote ? ` - ${userCleanNote}` : "";
        if (relatedVital.type === "blood_sugar") {
          updatedSummary = `قند خون: ${finalNum} mg/dL${noteSuffix}`;
        } else if (relatedVital.type === "blood_pressure") {
          updatedSummary = `فشار خون: ${finalSys}/${finalDia} mmHg${noteSuffix}`;
        } else if (relatedVital.type === "water_intake") {
          updatedSummary = `مصرف مایعات: ${finalNum} cc${noteSuffix}`;
        } else if (relatedVital.type === "urine_output") {
          updatedSummary = `تخلیه ادرار: ${finalNum} cc${noteSuffix}`;
        } else if (relatedVital.type === "dvt_timer") {
          const totalSec = Math.max(0, Math.min(Math.round(Number(finalNum) || 0), 4 * 60 * 60));
          const durStr = formatDurationFa(totalSec);
          updatedSummary = `مراقبت DVT: ${durStr} بالا بردن پا${taskLog.legSide === "left" ? "ی چپ" : taskLog.legSide === "right" ? "ی راست" : ""}${noteSuffix}`;
        }
      } else if (detectedVitalType && (valueNum !== undefined || systolic !== undefined)) {
        // Vital log didn't exist yet, create it linked to this taskLog so future edits and aggregations are 100% accurate
        const finalNum = valueNum !== undefined && valueNum !== null && !isNaN(Number(valueNum)) ? Number(valueNum) : null;
        const finalSys = systolic !== undefined && systolic !== null && !isNaN(Number(systolic)) ? Number(systolic) : null;
        const finalDia = diastolic !== undefined && diastolic !== null && !isNaN(Number(diastolic)) ? Number(diastolic) : null;

        await tx.vitalLog.create({
          data: {
            nurseId: taskLog.nurseId,
            recordedAt: taskLog.completedAt,
            type: detectedVitalType,
            valueNum: finalNum,
            valueText: valueText || null,
            systolic: finalSys,
            diastolic: finalDia,
            extraData: JSON.stringify({ taskLogId: taskLog.id }),
          },
        });

        const noteSuffix = userCleanNote ? ` - ${userCleanNote}` : "";
        if (detectedVitalType === "blood_sugar") {
          updatedSummary = `قند خون: ${finalNum} mg/dL${noteSuffix}`;
        } else if (detectedVitalType === "blood_pressure") {
          updatedSummary = `فشار خون: ${finalSys}/${finalDia} mmHg${noteSuffix}`;
        } else if (detectedVitalType === "water_intake") {
          updatedSummary = `مصرف مایعات: ${finalNum} cc${noteSuffix}`;
        } else if (detectedVitalType === "urine_output") {
          updatedSummary = `تخلیه ادرار: ${finalNum} cc${noteSuffix}`;
        }
      }

      // 2. Update taskLog notes
      const updatedLog = await tx.taskLog.update({
        where: { id: taskLog.id },
        data: {
          ...(taskLog.timerId && valueNum != null ? { durationSeconds: Number(valueNum) } : {}),
          notes: updatedSummary !== undefined ? updatedSummary : taskLog.notes,
        },
      });

      // 2b. Sync canonical DvtSession if this taskLog is linked to a DVT session
      if (taskLog.timerId || detectedVitalType === "dvt_timer") {
        const linkedSession = await tx.dvtSession.findFirst({
          where: {
            OR: [
              ...(taskLog.timerId ? [{ timerId: taskLog.timerId }] : []),
              { taskLogId: taskLog.id },
            ],
          },
        });
        if (linkedSession) {
          let existingHistory: Array<Record<string, unknown>> = [];
          if (linkedSession.editHistoryJson) {
            try {
              const parsed = JSON.parse(linkedSession.editHistoryJson);
              if (Array.isArray(parsed)) existingHistory = parsed;
            } catch {
              existingHistory = [];
            }
          }
          const newDuration =
            valueNum != null && !isNaN(Number(valueNum))
              ? Number(valueNum)
              : linkedSession.durationSeconds;
          const newNotes = updatedSummary !== undefined ? updatedSummary : taskLog.notes;
          const editedAt = new Date();
          existingHistory.push({
            editedAt: editedAt.toISOString(),
            editedById: user.id,
            editedByName: user.fullName,
            previousDurationSeconds: linkedSession.durationSeconds,
            newDurationSeconds: newDuration,
            previousNotes: linkedSession.notes,
            newNotes,
          });
          await tx.dvtSession.update({
            where: { id: linkedSession.id },
            data: {
              durationSeconds: newDuration,
              originalDurationSeconds:
                linkedSession.originalDurationSeconds ??
                linkedSession.durationSeconds ??
                taskLog.durationSeconds ??
                newDuration,
              notes: newNotes,
              editedAt,
              editedById: user.id,
              editHistoryJson: JSON.stringify(existingHistory),
            },
          });
        }
      }

      // 3. Update only the clinical note generated for this exact completion
      //    (exact generated prefix, same nurse, same 15-min window) so unrelated
      //    notes are never rewritten.
      if (userCleanNote) {
        const logTime = new Date(taskLog.completedAt).getTime();
        const isAdhocNote = taskLog.taskTitle.startsWith("[موردی]");
        const rawTitle = isAdhocNote
          ? taskLog.taskTitle.replace(/^\[موردی\]\s*/, "").trim()
          : taskLog.taskTitle;
        const notePrefixes = isAdhocNote
          ? [`اقدام موردی: ${rawTitle} -`, `گزارش تسک: ${taskLog.taskTitle} -`, `گزارش تسک: ${rawTitle} -`]
          : [`گزارش تسک: ${rawTitle} -`];
        const noteLabel = isAdhocNote ? "اقدام موردی" : "گزارش تسک";

        await tx.clinicalNote.updateMany({
          where: {
            nurseId: taskLog.nurseId,
            deletedAt: null, photoUrl: null, timerId: null,
            OR: [{ taskLogId: taskLog.id }, { taskLogId: null, createdAt: {
              gte: new Date(logTime - 15 * 60 * 1000),
              lte: new Date(logTime + 15 * 60 * 1000),
            },
            OR: notePrefixes.map((prefix) => ({ noteText: { startsWith: prefix } })), }],
          },
          data: {
            noteText: `${noteLabel}: ${rawTitle} - توضیحات: ${userCleanNote}`,
          },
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
    console.error("Task edit error:", error);
    return NextResponse.json({ error: "Failed to edit task log" }, { status: 500 });
  }
}
