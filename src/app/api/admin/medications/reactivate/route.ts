import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildMedicationReactivatedNarrative } from "@/lib/medicationHistory";
import { formatMedName } from "@/lib/medicationCode";

// Reactivation restores catalog availability only. Prescribing is a separate action.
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

    if (body.prescriptionId) return NextResponse.json({error:"نسخه بایگانی‌شده قابل فعال‌سازی نیست."},{status:409});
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

    const reasonText = (reason && String(reason).trim()) || "فعال‌سازی دارو بدون بازگشایی نسخه";
    const notesText = notes && String(notes).trim() ? String(notes).trim() : null;
    const requestedDoctor = doctorName && String(doctorName).trim();
    // Older clients may submit schedule ids. Never reuse a stopped prescription.
    const skippedOutOfScopeScheduleIds = Array.isArray(scheduleIds)
      ? scheduleIds.filter((value): value is string => typeof value === "string" && !!value.trim())
      : [];
    const reactivatedScheduleIds: string[] = [];
    const clampedScheduleIds: string[] = [];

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
        warnings.push("زمان‌بندی قبلی بازگردانده نشد. برای شروع مصرف، نسخه جدید ثبت کنید.");
      }
      const warning = warnings.length > 0 ? warnings.join(" ") : null;

      const updated = current;

      const displayName = formatMedName(current);
      const doctorText =
        requestedDoctor || null;

      const detailsJson = JSON.stringify({
        reason: reasonText,
        notes: notesText,
        doctorName: doctorText,
        reactivationDate: reactivationDate.toISOString(),
        prescriptionId: null,
        scheduleIds: reactivatedScheduleIds,
        skippedExpiredScheduleIds: [],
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
            skippedExpiredCount: 0,
            clampedSchedulesCount: clampedScheduleIds.length,
          }),
          reason: reasonText,
          doctorName: doctorText,
          performedBy: user.fullName || "سرپرست پرونده",
          detailsJson,
          createdAt: new Date(),
        },
      });

      return {
        kind: "ok" as const,
        medication: updated,
        historyEntry,
        scheduleIds: reactivatedScheduleIds,
        skippedExpired: [],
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
    console.error("Reactivate medication error:", error);
    return NextResponse.json({ error: "خطا در فعال‌سازی مجدد دارو" }, { status: 500 });
  }
}
