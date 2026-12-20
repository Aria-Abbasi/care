import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { resolveTaskLinks, TaskLinkError } from "@/lib/taskLinks";

function isLegacyPurchaseTask(taskTitle: string, notes: string | null) {
  return (
    /^(?:\[موردی\]\s*)?خرید داروی(?:\s|$)/.test(taskTitle.trim()) ||
    Boolean(notes?.trim().startsWith("خرید و شارژ موجودی دارو"))
  );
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

      if (taskLog.restockHistoryId) {
        const history = await tx.medicationHistory.findUnique({ where: { id: taskLog.restockHistoryId } });
        let details;
        try { details = JSON.parse(history?.detailsJson ?? "null"); } catch { /* Refuse ambiguous changes. */ }
        const amount = details?.amount;
        if (!taskLog.medicationId || taskLog.stockDeducted !== false || taskLog.status !== "DONE" ||
            history?.medicationId !== taskLog.medicationId || history.actionType !== "RESTOCKED" ||
            details?.source !== "NURSE_PURCHASE_TASK" || !Number.isSafeInteger(amount) || amount < 1 || amount > 10000) {
          throw new TaskLinkError("ارتباط خرید و موجودی قابل تأیید نیست. خرید لغو نشد.");
        }
        const changed = await tx.medication.updateMany({
          where: { id: taskLog.medicationId, stockCount: { gte: amount } },
          data: { stockCount: { decrement: amount } },
        });
        if (!changed.count) throw new TaskLinkError("موجودی فعلی کمتر از مقدار خرید است. برای بررسی با مدیر هماهنگ کنید.");
        await tx.medicationHistory.update({
          where: { id: history.id },
          data: {
            actionType: "RESTOCK_CANCELLED",
            description: history.description + " — لغو خرید توسط " + user.fullName,
            detailsJson: JSON.stringify({
              ...details,
              originalActionType: "RESTOCKED",
              originalDescription: history.description,
              cancelledById: user.id,
              cancelledByName: user.fullName,
              cancelledAt: new Date(),
              taskLogId: taskLog.id,
            }),
          },
        });
      } else if (taskLog.stockDeducted == null && isLegacyPurchaseTask(taskLog.taskTitle, taskLog.notes)) {
        // Never guess purchase quantities or treat unlinked legacy purchases as consumption.
        throw new TaskLinkError("این خرید قدیمی به سند خرید متصل نیست. مدیر باید موجودی را بررسی کند.");
      } else if (taskLog.status === "DONE" && taskLog.medicationId && taskLog.stockDeducted !== false) {
        if (taskLog.stockDeducted !== true) {
          throw new TaskLinkError("کسر موجودی برای این ثبت قدیمی مشخص نیست. لغو انجام نشد؛ مدیر باید سابقه را بررسی کند.");
        }
        const restored = await tx.medication.updateMany({
          where: { id: taskLog.medicationId },
          data: { stockCount: { increment: 1 } },
        });
        if (restored.count !== 1) throw new TaskLinkError("داروی مرتبط یافت نشد. لغو انجام نشد.");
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

      // Keep photos and their timer links, but don't leave references to deleted tasks.
      await tx.clinicalNote.updateMany({
        where: { taskLogId: taskLog.id, photoUrl: { not: null } },
        data: { taskLogId: null },
      });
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
      message: "ثبت فعالیت لغو شد",
    });
  } catch (error) {
    if (error instanceof TaskLinkError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      return NextResponse.json({ error: "این ثبت هم‌زمان تغییر کرده است. فهرست را به‌روز کنید." }, { status: 409 });
    }
    console.error("Task undo error:", error);
    return NextResponse.json({ error: "Failed to undo task" }, { status: 500 });
  }
}
