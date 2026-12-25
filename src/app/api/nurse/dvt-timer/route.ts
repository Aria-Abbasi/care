import sharp from "sharp";
import {readImage} from "@/lib/clinicalImages";
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type ActiveTimer } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest, type AuthUser } from "@/lib/auth";
import { DVT_TYPES, REVIEW_SECONDS, listTimers, secondsSince, serializeTimer, timerLegSide, timerLegDescription } from "@/lib/timers";
import { DVT_CANCEL_REASONS, formatDurationFa } from "@/lib/duration";
import { scheduledOccurrence, OccurrenceConflict } from "@/lib/occurrences";
import { OFF_SCHEDULE_THRESHOLD_MINUTES, computeOffScheduleMinutes } from "@/lib/scheduleForm";

class TimerError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function failure(error: unknown) {
  if (error instanceof TimerError || error instanceof OccurrenceConflict) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
    return NextResponse.json({ error: "وضعیت تایمر تغییر کرده است؛ دوباره بررسی کنید" }, { status: 409 });
  }
  console.error("Timer operation failed", error instanceof Error ? error.name : "unknown");
  return NextResponse.json({ error: "خطای پردازش تایمر" }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    if (!await getUserFromRequest(request)) throw new TimerError("ورود الزامی است", 401);
    const timers = await listTimers();
    return NextResponse.json({
      timers, serverTime: new Date().toISOString(), active: !!timers.length, timer: timers[0] ?? null,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return failure(error); }
}

function field(value: unknown, length = 200) {
  if (value == null) return null;
  if (typeof value !== "string" || value.trim().length > length) throw new TimerError("مقدار نامعتبر است");
  return value.trim() || null;
}

function event(timer: ActiveTimer, actorId: string, action: "START" | "STOP" | "CANCEL") {
  const { id, nurseId, startTime, taskTitle, scheduleId, templateId, occurrenceTime, photoNoteId, emergencyReason } = timer;
  return {
    timerId: id, starterId: nurseId, startedAt: startTime, actorId, action,
    taskTitle, scheduleId, templateId, occurrenceTime, photoNoteId, emergencyReason, legSide: timerLegSide(timer.legSide),
  };
}

async function start(body: Record<string, unknown>, user: AuthUser) {
  const photoNoteId = field(body.photoNoteId);
  if (!photoNoteId || body.emergencyReason != null) throw new TimerError("ثبت تصویر پا الزامی است");
  const emergencyReason = null;
  const legSide = body.legSide;
  if (legSide !== "right" && legSide !== "left") throw new TimerError("سمت پا نامعتبر است");
  const scheduleId = field(body.scheduleId);
  const templateId = field(body.templateId);
  let occurrenceTime = field(body.occurrenceTime, 5);
  if (scheduleId && templateId) throw new TimerError("منبع فعالیت نامعتبر است");
  if ((scheduleId && !occurrenceTime) || (occurrenceTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(occurrenceTime))) {
    throw new TimerError("ساعت نوبت نامعتبر است");
  }
  const taskTitle = field(body.taskTitle) || (legSide === "left" ? "مراقبت DVT پای چپ" : "مراقبت DVT پای راست");
  const timer = await prisma.$transaction(async tx => {
    const now = new Date();
    const schedule = scheduleId ? await tx.schedule.findUnique({ where: { id: scheduleId } }) : null;
    if (scheduleId || templateId) {
      const source = scheduleId
        ? schedule
        : await tx.adhocSuggestion.findUnique({ where: { id: templateId! } });
      if (!source?.isActive || ![source.category, source.vitalType, "itemType" in source && source.itemType]
        .some(v => typeof v === "string" && DVT_TYPES.includes(v))) {
        throw new TimerError("فعالیت مراقبت پا یافت نشد", 404);
      }
      if ((source.legSide === "right" || source.legSide === "left") && legSide !== source.legSide) {
        throw new TimerError(
          source.legSide === "left"
            ? "این فعالیت فقط برای پای چپ تعریف شده است"
            : "این فعالیت فقط برای پای راست تعریف شده است",
          400
        );
      }
    }
    let occurrenceKey: string;
    if (schedule) {
      const slot = await scheduledOccurrence(tx, schedule, occurrenceTime, now);
      occurrenceTime = slot.time;
      const byDay = { gte: slot.dayStart, lt: slot.dayEnd };
      const bySlot = slot.identity === "daily" ? {} : { occurrenceTime };
      occurrenceKey = JSON.stringify(["schedule", schedule.id, slot.dayStart, slot.identity, legSide]);
      if (await tx.taskLog.findFirst({ where: {
        scheduleId, status: "DONE", legSide, startedAt: byDay, ...bySlot,
      } })) throw new TimerError("این نوبت قبلاً ثبت شده است", 409);
      if (await tx.activeTimer.findFirst({ where: {
        scheduleId, timerType: { in: DVT_TYPES }, startTime: byDay, ...bySlot,
        OR: [{ legSide }, { legSide: null }, { legSide: "unknown" }],
      } })) throw new TimerError("تایمر این فعالیت در حال اجراست", 409);
    } else {
      occurrenceKey = JSON.stringify(templateId ? ["template", templateId, legSide] : ["manual", taskTitle, legSide]);
      // Preserve legacy active timers lacking a side without assuming which leg.
      if (!templateId && await tx.activeTimer.findFirst({ where: {
        occurrenceKey: null, timerType: { in: DVT_TYPES }, scheduleId: null, taskTitle,
        OR: [{ legSide }, { legSide: null }, { legSide: "unknown" }],
      } })) throw new TimerError("تایمر این فعالیت در حال اجراست", 409);
    }
    // An occurrence key alone does not cover starts from a different schedule or template.
    if (await tx.activeTimer.findFirst({where:{timerType:{in:DVT_TYPES},legSide},select:{id:true}}))
      throw new TimerError("برای همین پا یک تایمر فعال است. ابتدا آن را بررسی کنید.",409);
    if (await tx.activeTimer.findUnique({ where: { occurrenceKey } })) {
      throw new TimerError("تایمر این فعالیت در حال اجراست", 409);
    }

    const timerId = crypto.randomUUID();
    const claimed = await tx.clinicalNote.updateMany({
      where: {
        id: photoNoteId, category: "dvt_leg", nurseId: user.id, photoUrl: { not: null },
        deletedAt: null, timerId: null, taskLogId: null, legSide, pendingDvtStart:true, createdAt:{gte:new Date(now.getTime()-15*60_000),lte:now},
      },
      data: { timerId, legSide, pendingDvtStart:false },
    });
    if (!claimed.count) throw new TimerError("تصویر در دسترس نیست یا قبلاً استفاده شده است", 409);
    const photoUrl = (await tx.clinicalNote.findUniqueOrThrow({ where: { id: photoNoteId } })).photoUrl;
    const filename = photoUrl?.match(/^\/api\/photos\/([^/]+)$/)?.[1];
    const bytes = filename && await readImage(filename,false);
    if (!bytes || !await sharp(bytes,{limitInputPixels:25_000_000,failOn:"warning"})
      .resize(1,1).toBuffer().catch(()=>null))
      throw new TimerError("تصویر معتبر نیست. دوباره عکس بگیرید.",409);
    const row = await tx.activeTimer.create({ data: {
      id:timerId, timerType:"dvt_care", nurseId:user.id, startTime:new Date(), occurrenceKey,
      scheduleId, templateId, taskTitle, occurrenceTime, legSide, photoNoteId, emergencyReason,
    } });
    await tx.timerEvent.create({ data: event(row, user.id, "START") });
    await tx.dvtSession.create({
      data: {
        timerId: row.id,
        status: "RUNNING",
        legSide,
        taskTitle,
        scheduleId,
        templateId,
        occurrenceTime,
        starterId: user.id,
        startedAt: row.startTime,
        photoNoteId,
        emergencyReason,
      },
    });
    return serializeTimer(row, user.fullName, photoUrl);
  });
  return NextResponse.json({ success: true, active: true, timer });
}

function validateCancelReason(body: Record<string, unknown>): string {
  const reason = field(body.cancelReason, 200);
  const detail = field(body.cancelDetail, 500);
  if (!reason) {
    throw new TimerError("انتخاب دلیل لغو تایمر الزامی است", 400);
  }
  if (reason === "سایر") {
    if (!detail || detail.length < 3) {
      throw new TimerError("برای دلیل «سایر»، وارد کردن توضیح الزامی است", 400);
    }
    return `سایر: ${detail}`;
  }
  if (!DVT_CANCEL_REASONS.includes(reason as (typeof DVT_CANCEL_REASONS)[number])) {
    throw new TimerError("دلیل لغو تایمر نامعتبر است", 400);
  }
  return detail ? `${reason} — ${detail}` : reason;
}

async function finish(body: Record<string, unknown>, user: AuthUser) {
  const id = field(body.timerId);
  if (!id) throw new TimerError("انتخاب تایمر ضروری است");
  const cancelReason = body.action === "CANCEL" ? validateCancelReason(body) : null;
  const result = await prisma.$transaction(async tx => {
    const timer = await tx.activeTimer.findFirst({ where: { id, timerType: { in: DVT_TYPES } } });
    if (!timer) throw new TimerError("تایمر دیگر فعال نیست", 409);
    // Delete and append history in the same transaction. Validation errors roll back both.
    const deleted = await tx.activeTimer.deleteMany({ where: { id } });
    if (deleted.count !== 1) throw new TimerError("تایمر دیگر فعال نیست", 409);
    if (body.action === "CANCEL") {
      const elapsedSeconds = Math.max(1, secondsSince(timer.startTime));
      const cancelNow = new Date();
      await tx.timerEvent.create({
        data: {
          ...event(timer, user.id, "CANCEL"),
          cancelReason,
          durationSeconds: elapsedSeconds,
        },
      });
      await tx.dvtSession.upsert({
        where: { timerId: id },
        create: {
          timerId: id,
          status: "CANCELLED",
          legSide: timerLegSide(timer.legSide),
          taskTitle: timer.taskTitle || "مراقبت DVT",
          scheduleId: timer.scheduleId,
          templateId: timer.templateId,
          occurrenceTime: timer.occurrenceTime,
          starterId: timer.nurseId,
          finisherId: user.id,
          startedAt: timer.startTime,
          endedAt: cancelNow,
          durationSeconds: elapsedSeconds,
          originalDurationSeconds: elapsedSeconds,
          photoNoteId: timer.photoNoteId,
          emergencyReason: timer.emergencyReason,
          cancelReason,
        },
        update: {
          status: "CANCELLED",
          finisherId: user.id,
          endedAt: cancelNow,
          durationSeconds: elapsedSeconds,
          cancelReason,
        },
      });
      return { cancelled: true, cancelReason, elapsedSeconds };
    }

    let elapsedSeconds = Math.max(1, secondsSince(timer.startTime));
    if (elapsedSeconds > REVIEW_SECONDS) {
      const value = body.confirmedSeconds;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > REVIEW_SECONDS) {
        throw new TimerError("مدت واقعی تایمر را تا سقف چهار ساعت تأیید کنید", 409);
      }
      elapsedSeconds = value;
    }
    const durationStr = formatDurationFa(elapsedSeconds);
    const legSide = timerLegSide(timer.legSide);
    const now = new Date();
    const schedule = timer.scheduleId && await tx.schedule.findUnique({ where: { id: timer.scheduleId } });
    const dvtOffDiff = schedule && timer.occurrenceTime
      ? computeOffScheduleMinutes(timer.occurrenceTime, timer.startTime)
      : null;
    const isOffSchedule = dvtOffDiff !== null && Math.abs(dvtOffDiff) > OFF_SCHEDULE_THRESHOLD_MINUTES;
    const offScheduleMinutes = isOffSchedule ? dvtOffDiff : null;
    const taskLog = await tx.taskLog.create({ data: {
      timerId: timer.id, startedById: timer.nurseId, startedAt: timer.startTime, durationSeconds: elapsedSeconds,
      emergencyReason: timer.emergencyReason, legSide, scheduleId: schedule ? schedule.id : null,
      taskTitle: timer.taskTitle || "مراقبت DVT", nurseId: user.id, status: "DONE",
      notes: "مراقبت DVT: " + durationStr + " " + timerLegDescription(legSide),
      completedAt: now, occurrenceTime: timer.occurrenceTime, templateId: timer.templateId,
      isOffSchedule, offScheduleMinutes,
    } });
    const vital = await tx.vitalLog.create({ data: {
      nurseId: user.id, recordedAt: now, type: "dvt_timer", valueNum: elapsedSeconds, valueText: durationStr,
      extraData: JSON.stringify({ timerId: id, taskLogId: taskLog.id, legSide, startedById: timer.nurseId }),
    } });
    if (timer.photoNoteId) {
      const linked = await tx.clinicalNote.updateMany({
        where: { id: timer.photoNoteId, timerId: id, taskLogId: null, category: "dvt_leg" },
        data: { taskLogId: taskLog.id },
      });
      if (linked.count !== 1) throw new TimerError("ارتباط تصویر با تایمر قابل تأیید نیست", 409);
    }
    await tx.timerEvent.create({ data: {
      ...event(timer, user.id, "STOP"), taskLogId: taskLog.id, vitalLogId: vital.id, durationSeconds: elapsedSeconds,
    } });
    await tx.dvtSession.upsert({
      where: { timerId: id },
      create: {
        timerId: id,
        status: "COMPLETED",
        legSide,
        taskTitle: timer.taskTitle || "مراقبت DVT",
        scheduleId: schedule ? schedule.id : null,
        templateId: timer.templateId,
        occurrenceTime: timer.occurrenceTime,
        starterId: timer.nurseId,
        finisherId: user.id,
        startedAt: timer.startTime,
        endedAt: now,
        durationSeconds: elapsedSeconds,
        originalDurationSeconds: elapsedSeconds,
        photoNoteId: timer.photoNoteId,
        taskLogId: taskLog.id,
        vitalLogId: vital.id,
        emergencyReason: timer.emergencyReason,
        notes: taskLog.notes,
      },
      update: {
        status: "COMPLETED",
        legSide,
        finisherId: user.id,
        endedAt: now,
        durationSeconds: elapsedSeconds,
        originalDurationSeconds: elapsedSeconds,
        taskLogId: taskLog.id,
        vitalLogId: vital.id,
        notes: taskLog.notes,
      },
    });
    return { elapsedSeconds, durationStr, vital, taskLog };
  });
  return NextResponse.json({ success: true, timerId: id, ...result });
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) throw new TimerError("ورود الزامی است", 401);
    const body = await request.json().catch(() => null);
    if (body?.action === "START") return await start(body, user);
    if (body?.action === "STOP" || body?.action === "CANCEL") return await finish(body, user);
    throw new TimerError("عملیات تایمر نامعتبر است");
  } catch (error) { return failure(error); }
}
