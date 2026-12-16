import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

// ActiveTimer rows have historically been stored with both "dvt_care" and
// "dvt_timer"; both are accepted on read/cleanup, and "dvt_care" stays the
// canonical timerType written for new timers.
const DVT_TIMER_TYPES = ["dvt_care", "dvt_timer"];
const CANONICAL_TIMER_TYPE = "dvt_care";
// A leg-elevation care session cannot realistically run for more than 4 hours.
const MAX_DVT_SECONDS = 4 * 60 * 60;
const MAX_TITLE_LENGTH = 200;

function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0 && seconds > 0) return `${minutes} دقیقه و ${seconds} ثانیه`;
  if (minutes > 0) return `${minutes} دقیقه`;
  return `${seconds} ثانیه`;
}

function elapsedSecondsFor(startTime: Date, cap = MAX_DVT_SECONDS): number {
  const raw = Math.floor((Date.now() - new Date(startTime).getTime()) / 1000);
  return Math.max(0, Math.min(raw, cap));
}

function isStaleTimer(startTime: Date): boolean {
  return Date.now() - new Date(startTime).getTime() > MAX_DVT_SECONDS * 1000;
}

function serializeTimer(timer: {
  id: string;
  timerType: string;
  startTime: Date;
  scheduleId: string | null;
  taskTitle: string | null;
  nurseId: string | null;
}) {
  return {
    id: timer.id,
    timerType: timer.timerType,
    startTime: timer.startTime.toISOString(),
    scheduleId: timer.scheduleId,
    taskTitle: timer.taskTitle,
    nurseId: timer.nurseId,
    elapsedSeconds: elapsedSecondsFor(timer.startTime),
  };
}

// Only this nurse's timer is visible or manageable (no cross-nurse takeover).
async function findNurseTimer(nurseId: string) {
  return prisma.activeTimer.findFirst({
    where: { nurseId, timerType: { in: DVT_TIMER_TYPES } },
    orderBy: { createdAt: "desc" },
  });
}

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const timer = await findNurseTimer(user.id);

    if (!timer) {
      return NextResponse.json({ active: false, timer: null });
    }

    // A stale timer (older than the 4h cap) is dropped instead of being
    // reported as running forever.
    if (isStaleTimer(timer.startTime)) {
      await prisma.activeTimer.deleteMany({ where: { id: timer.id, nurseId: user.id } });
      return NextResponse.json({ active: false, timer: null });
    }

    return NextResponse.json({
      active: true,
      timer: serializeTimer(timer),
    });
  } catch (error) {
    console.error("GET dvt-timer error:", error);
    return NextResponse.json({ error: "Failed to fetch dvt timer" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, unknown>;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const { action, scheduleId, taskTitle, occurrenceTime } = body;

    if (typeof action !== "string" || !["START", "STOP", "CANCEL"].includes(action)) {
      return NextResponse.json({ error: "عملیات تایمر نامعتبر است" }, { status: 400 });
    }

    const rawOccurrenceTime =
      typeof occurrenceTime === "string" ? occurrenceTime.trim() : "";
    if (rawOccurrenceTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawOccurrenceTime)) {
      return NextResponse.json(
        { error: "ساعت نوبت انتخاب‌شده نامعتبر است — قالب درست HH:mm است" },
        { status: 400 }
      );
    }
    const cleanOccurrenceTime = rawOccurrenceTime || null;

    if (
      scheduleId !== undefined &&
      scheduleId !== null &&
      typeof scheduleId !== "string" &&
      typeof scheduleId !== "number"
    ) {
      return NextResponse.json({ error: "شناسه تسک نامعتبر است" }, { status: 400 });
    }

    if (
      taskTitle !== undefined &&
      taskTitle !== null &&
      (typeof taskTitle !== "string" || taskTitle.trim().length > MAX_TITLE_LENGTH)
    ) {
      return NextResponse.json({ error: "عنوان تایمر نامعتبر است" }, { status: 400 });
    }

    if (action === "START") {
      const existing = await findNurseTimer(user.id);

      if (existing && !isStaleTimer(existing.startTime)) {
        // Never silently delete another active timer: the caller must stop it.
        return NextResponse.json(
          {
            error: "یک تایمر DVT فعال دیگر برای شما در حال اجراست؛ ابتدا آن را پایان دهید",
            active: true,
            timer: serializeTimer(existing),
          },
          { status: 409 }
        );
      }

      if (existing) {
        await prisma.activeTimer.deleteMany({ where: { id: existing.id, nurseId: user.id } });
      }

      const cleanScheduleId =
        scheduleId !== undefined && scheduleId !== null && String(scheduleId).trim()
          ? String(scheduleId).split("_")[0]
          : null;
      const finalTitle =
        (typeof taskTitle === "string" && taskTitle.trim()) || "مراقبت DVT پای راست";

      const newTimer = await prisma.activeTimer.create({
        data: {
          timerType: CANONICAL_TIMER_TYPE,
          startTime: new Date(),
          scheduleId: cleanScheduleId,
          occurrenceTime: cleanOccurrenceTime,
          taskTitle: finalTitle,
          nurseId: user.id,
        },
      });

      return NextResponse.json({
        success: true,
        active: true,
        timer: serializeTimer(newTimer),
      });
    }

    const timer = await findNurseTimer(user.id);

    if (!timer) {
      return NextResponse.json(
        { error: "هیچ تایمر فعالی برای توقف یافت نشد" },
        { status: 400 }
      );
    }

    if (action === "STOP") {
      // Cap the recorded duration so a forgotten timer cannot log an absurd value.
      const elapsedSeconds = Math.max(1, elapsedSecondsFor(timer.startTime));
      const durationStr = formatDuration(elapsedSeconds);
      const noteSummary = `مراقبت DVT: ${durationStr} بالا بردن پا`;

      const stopped = await prisma.$transaction(async (tx) => {
        // Deleting first makes a concurrent double-STOP safe: only the request
        // that actually removed the timer row records the log.
        const deleted = await tx.activeTimer.deleteMany({
          where: { id: timer.id, nurseId: user.id, timerType: { in: DVT_TIMER_TYPES } },
        });
        if (deleted.count === 0) return null;

        const vital = await tx.vitalLog.create({
          data: {
            nurseId: user.id,
            recordedAt: new Date(),
            type: "dvt_timer",
            valueNum: elapsedSeconds,
            valueText: durationStr,
          },
        });

        const taskLog = await tx.taskLog.create({
          data: {
            scheduleId: timer.scheduleId,
            taskTitle: timer.taskTitle || "مراقبت DVT پای راست",
            nurseId: user.id,
            status: "DONE",
            notes: noteSummary,
            completedAt: new Date(),
            occurrenceTime: timer.occurrenceTime || null,
          },
        });

        return { vital, taskLog };
      });

      if (!stopped) {
        return NextResponse.json(
          { error: "این تایمر قبلاً متوقف شده است" },
          { status: 400 }
        );
      }

      return NextResponse.json({
        success: true,
        active: false,
        elapsedSeconds,
        durationStr,
        vital: stopped.vital,
        taskLog: stopped.taskLog,
      });
    }

    // CANCEL: only this nurse's own timer(s) are removed.
    await prisma.activeTimer.deleteMany({
      where: { nurseId: user.id, timerType: { in: DVT_TIMER_TYPES } },
    });

    return NextResponse.json({ success: true, active: false });
  } catch (error) {
    console.error("POST dvt-timer error:", error);
    return NextResponse.json({ error: "Failed to process dvt timer action" }, { status: 500 });
  }
}
