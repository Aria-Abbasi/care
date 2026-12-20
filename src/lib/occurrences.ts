import type { Prisma, Schedule } from "@prisma/client";
import { tehranMoment, isScheduleActiveOnDay } from "./jalali";
import { displayMeal } from "./mealEngine";
import { readMealTimingRules } from "./scheduleForm";

// One Tehran slot calculation for both the displayed schedule and its write guard.
export function occurrencesForDay(s: Schedule, targetTime: string, now: Date) {
  const tehranNow = tehranMoment(now);
  const startOfDay = tehranNow.clone().startOf("day").toDate();
  const endOfDay = tehranNow.clone().endOf("day").toDate();
  // 0. Check days of week
  if (!isScheduleActiveOnDay(s.daysOfWeek, now)) {
    return []; // Not active today
  }

  // 1. Check end date
  if (s.endDate && new Date(s.endDate).getTime() < startOfDay.getTime()) {
    return []; // Expired
  }

  // 2. Check start date
  const scheduleStart = s.startDate ? new Date(s.startDate) : startOfDay;
  if (scheduleStart.getTime() > endOfDay.getTime()) {
    return []; // Future task, hasn't started yet
  }

  const unit = s.intervalUnit || "DAYS";
  const val = s.intervalValue || 1;
  let occurrencesToday: string[] = [];

  if (unit === "ONCE") {
    if (scheduleStart.getTime() >= startOfDay.getTime() && scheduleStart.getTime() <= endOfDay.getTime()) {
      occurrencesToday.push(targetTime);
    }
  } else if (unit === "HOURS") {
    // Sub-daily intervals (e.g. every 4, 6, 8, 12 hours). Occurrences are
    // anchored to the schedule's own targetTime (08:00 + 6h ->
    // 02:00/08:00/14:00/20:00) instead of restarting at midnight and
    // dropping the target minutes.
    const [baseH, baseM] = targetTime.split(":").map(Number);
    const intervalHours = Math.max(1, Math.round(Number(val) || 1));
    const stepMinutes = intervalHours * 60;
    const baseMinutes = (baseH || 0) * 60 + (baseM || 0);
    const elapsedDays = Math.round((startOfDay.getTime() - tehranMoment(scheduleStart).startOf("day").valueOf()) / 86400000);
    const firstMinutes = (((baseMinutes - 1440 * elapsedDays) % stepMinutes) + stepMinutes) % stepMinutes;
    for (let mins = firstMinutes; mins < 1440; mins += stepMinutes) {
      occurrencesToday.push(
        `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`
      );
    }
  } else if (unit === "DAYS") {
    if (val === 1) {
      occurrencesToday.push(targetTime);
    } else {
      const startDayEpoch = tehranMoment(scheduleStart).startOf("day").valueOf();
      const todayEpoch = startOfDay.getTime();
      const diffDays = Math.round((todayEpoch - startDayEpoch) / 86400000);
      if (diffDays >= 0 && diffDays % val === 0) {
        occurrencesToday.push(targetTime);
      }
    }
  } else if (unit === "WEEKS") {
    const startDayEpoch = tehranMoment(scheduleStart).startOf("day").valueOf();
    const todayEpoch = startOfDay.getTime();
    const diffDays = Math.round((todayEpoch - startDayEpoch) / 86400000);
    if (diffDays >= 0 && diffDays % 7 === 0 && Math.floor(diffDays / 7) % val === 0) {
      occurrencesToday.push(targetTime);
    }
  } else {
    occurrencesToday.push(targetTime);
  }

  // Filter occurrences today by exact startDate and endDate timestamp
  const validOccurrences = occurrencesToday.filter((timeStr) => {
    const [occH, occM] = timeStr.split(":").map(Number);
    const occurrenceDate = tehranNow.clone().hour(occH || 0).minute(occM || 0).second(0).millisecond(0).toDate();
    if (s.startDate && !readMealTimingRules(s.rulesJson) && occurrenceDate.getTime() < new Date(s.startDate).getTime()) {
      return false;
    }
    if (s.endDate && occurrenceDate.getTime() > new Date(s.endDate).getTime()) {
      return false;
    }
    return true;
  });

  return validOccurrences;
}


export class OccurrenceConflict extends Error {
  readonly status = 409;
}

// Validate a nurse's selection against the same current Tehran schedule used
// by the timeline. Daily rows retain their identity when a meal time moves.
export async function scheduledOccurrence(
  tx: Prisma.TransactionClient, schedule: Schedule, requestedTime: string | null, now: Date,
) {
  if (!schedule.isActive) throw new OccurrenceConflict("این برنامه دیگر فعال نیست. فهرست را به‌روز کنید.");
  const meal = schedule.rulesJson ? displayMeal(schedule, await tx.mealTimeSlot.findMany()) : null;
  const slots = occurrencesForDay(schedule, meal?.targetTime ?? schedule.targetTime, now);
  const time = requestedTime || (slots.length === 1 ? slots[0] : null);
  if (!time || !slots.includes(time))
    throw new OccurrenceConflict("نوبت تغییر کرده یا برای امروز معتبر نیست. فهرست را به‌روز کنید.");
  const day = tehranMoment(now).startOf("day");
  const dayStart = day.toDate();
  const dayEnd = day.clone().add(1, "day").toDate();
  const identity = schedule.intervalUnit === "HOURS" ? time : "daily";
  return { time, dayStart, dayEnd, identity };
}

// Existing logs predating occurrenceKey are checked in the same transaction.
// Unique occurrenceKey prevents concurrent writes across completion endpoints.
export async function claimScheduledOccurrence(
  tx: Prisma.TransactionClient, schedule: Schedule, requestedTime: string | null, now: Date,
) {
  const occurrence = await scheduledOccurrence(tx, schedule, requestedTime, now);
  const { time, dayStart, dayEnd, identity } = occurrence;
  const previous = await tx.taskLog.findFirst({ where: {
    scheduleId: schedule.id, completedAt: { gte: dayStart, lt: dayEnd },
    ...(identity === "daily" ? {} : { OR: [{ occurrenceTime: time }, { occurrenceTime: null }] }),
  } });
  if (previous) throw new OccurrenceConflict("این نوبت قبلاً ثبت شده است.");
  return { ...occurrence, key: JSON.stringify([schedule.id, dayStart.valueOf(), identity]) };
}
