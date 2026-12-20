import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { formatDurationFa } from "@/lib/duration";
import { REVIEW_SECONDS, timerLegSide, timerLegDescription } from "@/lib/timers";

class RecoverError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "ورود الزامی است" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json(
        { error: "تنها مدیر سیستم اجازه بازیابی جلسه لغوشده دارد" },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "شناسه جلسه نامعتبر است" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      return NextResponse.json(
        { error: "دلیل بازیابی الزامی است و باید حداقل ۳ کاراکتر باشد" },
        { status: 400 }
      );
    }

    let overrideDuration: number | null = null;
    if (body.durationSeconds !== undefined && body.durationSeconds !== null && body.durationSeconds !== "") {
      const parsed = Number(body.durationSeconds);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > REVIEW_SECONDS) {
        return NextResponse.json(
          { error: "مدت زمان بازیابی باید عددی صحیح بین ۱ ثانیه تا ۴ ساعت (۱۴۴۰۰ ثانیه) باشد" },
          { status: 400 }
        );
      }
      overrideDuration = parsed;
    }

    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.dvtSession.findUnique({ where: { id } });
      if (!session) {
        throw new RecoverError("جلسه مورد نظر یافت نشد", 404);
      }

      if (session.status === "RECOVERED") {
        throw new RecoverError("این جلسه قبلاً بازیابی شده است", 409);
      }
      if (session.status !== "CANCELLED") {
        throw new RecoverError("تنها جلسات لغوشده قابل بازیابی هستند", 409);
      }
      if (session.taskLogId) {
        throw new RecoverError("برای این جلسه قبلاً ثبت تکمیل وجود دارد", 409);
      }

      if (session.timerId) {
        const [existingTask, existingRecoverEvent] = await Promise.all([
          tx.taskLog.findUnique({ where: { timerId: session.timerId } }),
          tx.timerEvent.findUnique({
            where: { timerId_action: { timerId: session.timerId, action: "RECOVER" } },
          }),
        ]);
        if (existingTask || existingRecoverEvent) {
          throw new RecoverError("این جلسه قبلاً بازیابی یا تکمیل شده است", 409);
        }
      }

      // Compute final duration
      let finalDuration = overrideDuration;
      if (finalDuration === null) {
        if (
          session.durationSeconds != null &&
          session.durationSeconds >= 1 &&
          session.durationSeconds <= REVIEW_SECONDS
        ) {
          finalDuration = session.durationSeconds;
        } else if (session.endedAt && session.endedAt.getTime() > session.startedAt.getTime()) {
          finalDuration = Math.min(
            REVIEW_SECONDS,
            Math.max(1, Math.floor((session.endedAt.getTime() - session.startedAt.getTime()) / 1000))
          );
        } else {
          throw new RecoverError("مدت زمان معتبر برای بازیابی مشخص نیست؛ لطفاً مدت را وارد کنید", 400);
        }
      }

      // Atomic status transition guard to guarantee idempotency under concurrency
      const claimed = await tx.dvtSession.updateMany({
        where: { id: session.id, status: "CANCELLED", taskLogId: null },
        data: { status: "RECOVERED" },
      });
      if (claimed.count !== 1) {
        throw new RecoverError("وضعیت این جلسه تغییر کرده یا قبلاً بازیابی شده است", 409);
      }

      const now = new Date();
      const completedAt =
        overrideDuration === null &&
        session.endedAt &&
        session.endedAt.getTime() > session.startedAt.getTime() &&
        session.durationSeconds === finalDuration
          ? session.endedAt
          : new Date(session.startedAt.getTime() + finalDuration * 1000);

      if (completedAt.getTime() > now.getTime() + 1000) {
        throw new RecoverError("زمان پایان جلسه نمی‌تواند در آینده باشد", 400);
      }
      const legSide = timerLegSide(session.legSide);
      const starterId = session.starterId ?? user.id;
      const finisherId = session.finisherId ?? session.starterId ?? user.id;
      const durationStr = formatDurationFa(finalDuration);
      const legLabel = timerLegDescription(legSide);
      const notes = `مراقبت DVT: ${durationStr} ${legLabel} (بازیابی‌شده)`;

      const taskLog = await tx.taskLog.create({
        data: {
          timerId: session.timerId,
          startedById: starterId,
          startedAt: session.startedAt,
          completedAt,
          durationSeconds: finalDuration,
          emergencyReason: session.emergencyReason,
          legSide,
          scheduleId: session.scheduleId,
          templateId: session.templateId,
          occurrenceTime: session.occurrenceTime,
          taskTitle: session.taskTitle || "مراقبت DVT",
          nurseId: finisherId,
          status: "DONE",
          notes,
          recoveredAt: now,
          recoveredById: user.id,
          recoveryReason: reason,
        },
      });

      const vital = await tx.vitalLog.create({
        data: {
          nurseId: finisherId,
          recordedAt: completedAt,
          type: "dvt_timer",
          valueNum: finalDuration,
          valueText: durationStr,
          extraData: JSON.stringify({
            timerId: session.timerId,
            taskLogId: taskLog.id,
            legSide,
            startedById: starterId,
            recoveredById: user.id,
            recoveryReason: reason,
          }),
        },
      });

      if (session.photoNoteId) {
        // Only an explicitly linked photo whose existing references agree can
        // be attached. Preserve ambiguous historical photo records as they are.
        const photo = await tx.clinicalNote.findUnique({ where: { id: session.photoNoteId } });
        if (photo && photo.category === "dvt_leg" && photo.taskLogId === null &&
            (photo.timerId === session.timerId || photo.timerId === null) &&
            (photo.legSide === null || photo.legSide === legSide)) {
          await tx.clinicalNote.update({ where: { id: photo.id }, data: { taskLogId: taskLog.id } });
        }
      }

      if (session.timerId) {
        await tx.timerEvent.create({
          data: {
            timerId: session.timerId,
            action: "RECOVER",
            actorId: user.id,
            starterId,
            startedAt: session.startedAt,
            taskTitle: session.taskTitle,
            scheduleId: session.scheduleId,
            templateId: session.templateId,
            occurrenceTime: session.occurrenceTime,
            photoNoteId: session.photoNoteId,
            emergencyReason: session.emergencyReason,
            legSide,
            durationSeconds: finalDuration,
            taskLogId: taskLog.id,
            vitalLogId: vital.id,
            notes: reason,
          },
        });
      }

      const updatedSession = await tx.dvtSession.update({
        where: { id: session.id },
        data: {
          status: "RECOVERED",
          endedAt: completedAt,
          durationSeconds: finalDuration,
          originalDurationSeconds: session.originalDurationSeconds ?? finalDuration,
          taskLogId: taskLog.id,
          vitalLogId: vital.id,
          recoveredAt: now,
          recoveredById: user.id,
          recoveryReason: reason,
          notes,
        },
      });

      return { session: updatedSession, taskLog, vital };
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    if (error instanceof RecoverError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      return NextResponse.json({ error: "این جلسه قبلاً بازیابی شده است" }, { status: 409 });
    }
    console.error("DVT session recover POST error:", error);
    return NextResponse.json({ error: "خطا در بازیابی جلسه DVT" }, { status: 500 });
  }
}
