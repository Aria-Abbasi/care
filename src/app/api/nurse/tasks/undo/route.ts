import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { resolveTaskLinks, TaskLinkError } from "@/lib/taskLinks";

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role === "VIEWER") {
      return NextResponse.json({ error: "کاربر با نقش مشاهده‌گر اجازه لغو ثبت ندارد" }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body.taskLogId !== "string" || !body.taskLogId.trim()) {
      return NextResponse.json({ error: "شناسه دقیق ثبت الزامی است" }, { status: 400 });
    }

    // Atomic + idempotent: the taskLog delete decides whether the stock restore
    // and linked-record cleanup run, so a double-tap can never restore stock twice.
    const result = await prisma.$transaction(async (tx) => {
      const { taskLog, session, vital } = await resolveTaskLinks(tx, body.taskLogId, user);
      const deleted = await tx.taskLog.deleteMany({ where: { id: taskLog.id } });
      if (deleted.count === 0) {
        return { alreadyUndone: true, removedVital: false };
      }

      // A null deduction marker belongs to legacy rows. Require the medication
      // recorded on that completion, never a mutable schedule assignment.
      if (taskLog.status === "DONE" && taskLog.medicationId && taskLog.stockDeducted !== false) {
        // updateMany is a no-op when the medication was deleted, so undo never 500s.
        await tx.medication.updateMany({
          where: { id: taskLog.medicationId },
          data: { stockCount: { increment: 1 } },
        });
      }

      if (vital) await tx.vitalLog.delete({ where: { id: vital.id } });

      if (taskLog.timerId) {
        await tx.timerEvent.create({ data: {
          timerId: taskLog.timerId, action: "UNDO", actorId: user.id, starterId: taskLog.startedById,
          startedAt: taskLog.startedAt ?? taskLog.completedAt, taskLogId: taskLog.id,
          taskTitle: taskLog.taskTitle, legSide: taskLog.legSide, durationSeconds: taskLog.durationSeconds,
          scheduleId: taskLog.scheduleId, templateId: taskLog.templateId, occurrenceTime: taskLog.occurrenceTime,
        } });
      }

      if (session) {
        await tx.dvtSession.update({
          where: { id: session.id },
          data: {
            status: "UNDONE",
            taskLogId: null,
            vitalLogId: null,
            editedAt: new Date(),
            editedById: user.id,
          },
        });
      }

      await tx.clinicalNote.deleteMany({
        where: { taskLogId: taskLog.id, nurseId: taskLog.nurseId, photoUrl: null, deletedAt: null, timerId: null },
      });

      return { alreadyUndone: false, removedVital: Boolean(vital) };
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
    if (error instanceof TaskLinkError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Task undo error:", error);
    return NextResponse.json({ error: "Failed to undo task" }, { status: 500 });
  }
}
