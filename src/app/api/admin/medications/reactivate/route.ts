import { resolveScheduleTimings, MealTimingError } from "@/lib/mealEngine";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildMedicationReactivatedNarrative } from "@/lib/medicationHistory";
import { formatMedName } from "@/lib/medicationCode";
import { getTehranTodayStart, tehranMoment } from "@/lib/jalali";

/**
 * فعال‌سازی مجدد دارو (P2).
 *
 * The client decision is deliberately conservative: old prescriptions are NOT
 * reopened. Only the medication itself plus its related schedules from the
 * latest prescription are re-enabled. Everything else stays as it was and can
 * be edited manually afterwards.
 */

function readScheduleIdsFromDetails(detailsJson: string | null | undefined): string[] {
  if (!detailsJson) return [];
  try {
    const parsed = JSON.parse(detailsJson);
    if (!Array.isArray(parsed?.scheduleIds)) return [];
    return parsed.scheduleIds
      .map((value: unknown) => (typeof value === "string" ? value.trim() : ""))
      .filter((value: string) => value.length > 0);
  } catch {
    return [];
  }
}

function normalizeRequestedScheduleIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
        .filter((entry) => entry.length > 0)
    )
  );
}

/**
 * A ONCE schedule whose start instant has already passed is moved to the next
 * runnable instant: today at its target time when that time is still ahead,
 * otherwise tomorrow at the same target time.
 */
function clampOnceStart(targetTime: string, now: Date): Date {
  const [rawHour, rawMinute] = String(targetTime || "08:00")
    .split(":")
    .map((part) => Number(part));
  const hour = Number.isFinite(rawHour) ? rawHour : 8;
  const minute = Number.isFinite(rawMinute) ? rawMinute : 0;
  const dayStart = tehranMoment(now).startOf("day");
  const todayTarget = dayStart
    .clone()
    .hour(hour)
    .minute(minute)
    .second(0)
    .millisecond(0);
  if (todayTarget.toDate().getTime() > now.getTime()) {
    return todayTarget.toDate();
  }
  return dayStart
    .clone()
    .add(1, "day")
    .hour(hour)
    .minute(minute)
    .second(0)
    .millisecond(0)
    .toDate();
}

// POST /api/admin/medications/reactivate
export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, any>;
    try {
      const parsed = await request.json();
      body = parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const { id, reason, notes, doctorName, date, scheduleIds } = body;

    if (!id || typeof id !== "string" || !id.trim()) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const med = await prisma.medication.findUnique({ where: { id } });
    if (!med) {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }
    if (med.isActive) {
      return NextResponse.json(
        { error: `داروی ${med.nameFa} در حال حاضر فعال است` },
        { status: 409 }
      );
    }

    const reactivationDate = date ? new Date(date) : new Date();
    if (isNaN(reactivationDate.getTime())) {
      return NextResponse.json({ error: "تاریخ فعال‌سازی نامعتبر است" }, { status: 400 });
    }

    const reasonText = (reason && String(reason).trim()) || "به دستور پزشک معالج";
    const notesText = notes && String(notes).trim() ? String(notes).trim() : null;
    const requestedDoctor = doctorName && String(doctorName).trim();
    const hasExplicitScheduleSelection = Array.isArray(scheduleIds);
    const requestedScheduleIds = normalizeRequestedScheduleIds(scheduleIds);

    // Reactivation is one atomic unit: medication state, schedules and the
    // REACTIVATED history entry must change together.
    const result = await prisma.$transaction(async (tx) => {
      // Atomic inactive -> active transition so two concurrent requests cannot
      // both succeed and create duplicate REACTIVATED events.
      const activated = await tx.medication.updateMany({
        where: { id, isActive: false },
        data: {
          isActive: true,
          discontinuedAt: null,
          discontinuedReason: null,
          discontinuedBy: null,
        },
      });
      if (activated.count === 0) {
        const current = await tx.medication.findUnique({
          where: { id },
          select: { id: true, nameFa: true, isActive: true },
        });
        if (!current) {
          return { kind: "not_found" as const };
        }
        return { kind: "already_active" as const, nameFa: current.nameFa };
      }

      const current = await tx.medication.findUniqueOrThrow({ where: { id } });

      const latestPrescription = await tx.prescription.findFirst({
        where: { medicationId: id },
        orderBy: [{ prescribedAt: "desc" }, { createdAt: "desc" }],
        select: { id: true },
      });

      // Scope: schedules belonging to the latest prescription only. Schedules
      // of older prescriptions are never included. If the latest prescription
      // has no linked schedules at all, fall back to unattached legacy
      // schedules (created before prescriptions were linked to schedules).
      let scopeSchedules = await tx.schedule.findMany({
        where: latestPrescription
          ? { medicationId: id, prescriptionId: latestPrescription.id }
          : { medicationId: id },
        select: {
          id: true,
          title: true,
          targetTime: true, rulesJson: true,
          startDate: true,
          endDate: true,
          intervalUnit: true,
        },
        orderBy: { targetTime: "asc" },
      });
      if (latestPrescription && scopeSchedules.length === 0) {
        scopeSchedules = await tx.schedule.findMany({
          where: { medicationId: id, prescriptionId: null },
          select: {
            id: true,
            title: true,
            targetTime: true, rulesJson: true,
            startDate: true,
            endDate: true,
            intervalUnit: true,
          },
          orderBy: { targetTime: "asc" },
        });
      }

      // Explicit scheduleIds are authoritative (including an empty array `[]`,
      // which means reactivate the medication with NO schedules selected).
      // When omitted, only the exact IDs captured by the last STOPPED event
      // within the latest-prescription scope are restored; unrelated schedules
      // are never reactivated automatically.
      const latestStop = await tx.medicationHistory.findFirst({
        where: { medicationId: id, actionType: "STOPPED" },
        orderBy: { createdAt: "desc" },
        select: { detailsJson: true },
      });
      const stoppedScheduleIds = readScheduleIdsFromDetails(latestStop?.detailsJson);
      const scopeIds = new Set(scopeSchedules.map((s) => s.id));

      let selectedIds: Set<string>;
      let skippedOutOfScopeScheduleIds: string[] = [];
      if (hasExplicitScheduleSelection) {
        selectedIds = new Set(requestedScheduleIds.filter((scheduleId) => scopeIds.has(scheduleId)));
        skippedOutOfScopeScheduleIds = requestedScheduleIds.filter((scheduleId) => !scopeIds.has(scheduleId));
      } else {
        selectedIds = new Set(stoppedScheduleIds.filter((scheduleId) => scopeIds.has(scheduleId)));
      }

      const chosenSchedules = scopeSchedules.filter((s) => selectedIds.has(s.id));

      // Expired schedules are never reactivated, even if explicitly requested.
      const now = new Date();
      const todayStart = getTehranTodayStart();
      const expiredSchedules = chosenSchedules.filter(
        (s) => Boolean(s.endDate && s.endDate.getTime() < todayStart.getTime())
      );
      const runnableSchedules = chosenSchedules.filter(
        (s) => !(s.endDate && s.endDate.getTime() < todayStart.getTime())
      );
      await resolveScheduleTimings(tx, runnableSchedules);
      const reactivatedScheduleIds = runnableSchedules.map((s) => s.id);

      if (reactivatedScheduleIds.length > 0) {
        await tx.schedule.updateMany({
          where: { id: { in: reactivatedScheduleIds } },
          data: { isActive: true },
        });
      }

      // One-off schedules whose start instant passed are clamped to today or
      // tomorrow instead of being silently reactivated in the past.
      const clampedScheduleIds: string[] = [];
      for (const schedule of runnableSchedules) {
        if (schedule.rulesJson) await tx.schedule.update({ where: { id: schedule.id }, data: { targetTime: schedule.targetTime, rulesJson: schedule.rulesJson } });
        if (String(schedule.intervalUnit || "").toUpperCase() !== "ONCE") continue;
        if (!schedule.startDate || schedule.startDate.getTime() >= now.getTime()) continue;
        const clampedStart = clampOnceStart(schedule.targetTime, now);
        await tx.schedule.update({
          where: { id: schedule.id },
          data: { startDate: clampedStart },
        });
        clampedScheduleIds.push(schedule.id);
      }

      // Collect clinically relevant warnings without blocking reactivation.
      const warnings: string[] = [];
      if (current.replacedById) {
        const replacement = await tx.medication.findUnique({
          where: { id: current.replacedById },
          select: { id: true, nameFa: true, isActive: true },
        });
        if (replacement && replacement.isActive && replacement.id !== current.id) {
          warnings.push(`هشدار: داروی جایگزین «${replacement.nameFa}» همچنان فعال است؛ مصرف همزمان این دو دارو باید توسط پزشک بازبینی شود.`);
        }
      }
      if (skippedOutOfScopeScheduleIds.length > 0) {
        warnings.push("برخی از زمان‌بندی‌های انتخاب‌شده متعلق به آخرین نسخه این دارو نبودند و فعال نشدند.");
      }
      const warning = warnings.length > 0 ? warnings.join(" ") : null;

      const updated = current;

      const displayName = formatMedName(current);
      const doctorText =
        requestedDoctor || current.doctorName || user.fullName || "سرپرست پرونده";

      const detailsJson = JSON.stringify({
        reason: reasonText,
        notes: notesText,
        doctorName: doctorText,
        reactivationDate: reactivationDate.toISOString(),
        prescriptionId: latestPrescription?.id ?? null,
        scheduleIds: reactivatedScheduleIds,
        skippedExpiredScheduleIds: expiredSchedules.map((s) => s.id),
        skippedOutOfScopeScheduleIds,
        clampedScheduleIds,
        warning,
      });

      const historyEntry = await tx.medicationHistory.create({
        data: {
          medicationId: id,
          medicationName: displayName,
          actionType: "REACTIVATED",
          description: buildMedicationReactivatedNarrative({
            nameFa: displayName,
            reason: reasonText,
            notes: notesText,
            date: reactivationDate,
            reactivatedSchedulesCount: reactivatedScheduleIds.length,
            skippedExpiredCount: expiredSchedules.length,
            clampedSchedulesCount: clampedScheduleIds.length,
          }),
          reason: reasonText,
          doctorName: doctorText,
          performedBy: user.fullName || "سرپرست پرونده",
          detailsJson,
          createdAt: reactivationDate,
        },
      });

      return {
        kind: "ok" as const,
        medication: updated,
        historyEntry,
        scheduleIds: reactivatedScheduleIds,
        skippedExpired: expiredSchedules.map((s) => s.id),
        skippedOutOfScope: skippedOutOfScopeScheduleIds,
        clampedScheduleIds,
        warning,
      };
    });

    if (result.kind === "not_found") {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }
    if (result.kind === "already_active") {
      return NextResponse.json(
        { error: `داروی ${result.nameFa} در حال حاضر فعال است` },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      status: "REACTIVATED",
      medication: result.medication,
      history: result.historyEntry,
      scheduleIds: result.scheduleIds,
      skippedExpired: result.skippedExpired,
      skippedOutOfScope: result.skippedOutOfScope,
      clampedScheduleIds: result.clampedScheduleIds,
      warning: result.warning,
    });
  } catch (error) {
    if (error instanceof MealTimingError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Reactivate medication error:", error);
    return NextResponse.json({ error: "خطا در فعال‌سازی مجدد دارو" }, { status: 500 });
  }
}
