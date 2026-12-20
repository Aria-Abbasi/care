import type { ActiveTimer } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const DVT_TYPES = ["dvt_care", "dvt_timer"];
export const REVIEW_SECONDS = 4 * 60 * 60;

export function timerLegSide(side: string | null | undefined): "right" | "left" | "unknown" {
  return side === "right" || side === "left" ? side : "unknown";
}

export function timerLegDescription(side: string | null | undefined) {
  return side === "right" ? "بالا بردن پای راست" : side === "left" ? "بالا بردن پای چپ" : "بالا بردن پا (سمت نامشخص)";
}

export function secondsSince(start: Date) {
  return Math.max(0, Math.floor((Date.now() - start.getTime()) / 1000));
}

export function serializeTimer(timer: ActiveTimer, starterName: string | null, photoUrl: string | null) {
  const elapsedSeconds = secondsSince(timer.startTime);
  return {
    id: timer.id, nurseId: timer.nurseId, starterName, startTime: timer.startTime.toISOString(),
    timerType: timer.timerType, taskTitle: timer.taskTitle, scheduleId: timer.scheduleId,
    templateId: timer.templateId, occurrenceTime: timer.occurrenceTime, legSide: timerLegSide(timer.legSide),
    photoUrl, photoNoteId: timer.photoNoteId, emergencyReason: timer.emergencyReason,
    elapsedSeconds, stale: elapsedSeconds > REVIEW_SECONDS,
  };
}

export async function listTimers() {
  const timers = await prisma.activeTimer.findMany({
    where: { timerType: { in: DVT_TYPES } }, orderBy: [{ startTime: "asc" }, {id: "asc"}],
  });
  if (!timers.length) return [];
  const [users, photos] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: timers.flatMap(t => t.nurseId ? [t.nurseId] : []) } },
      select: { id: true, fullName: true },
    }),
    prisma.clinicalNote.findMany({
      where: { timerId: { in: timers.map(t => t.id) }, deletedAt: null },
      select: { timerId: true, photoUrl: true },
    }),
  ]);
  const names = new Map(users.map(u => [u.id, u.fullName]));
  const urls = new Map(photos.map(p => [p.timerId, p.photoUrl]));
  return timers.map(t => serializeTimer(t, names.get(t.nurseId ?? "") ?? null, urls.get(t.id) ?? null));
}
