import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildMedicationStoppedNarrative } from "@/lib/medicationHistory";
import { formatMedName } from "@/lib/medicationCode";

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { id, reason, doctorName, notes, date } = body;

    if (!id) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const stopDate = date ? new Date(date) : new Date();
    if (isNaN(stopDate.getTime())) {
      return NextResponse.json({ error: "تاریخ توقف دارو نامعتبر است" }, { status: 400 });
    }
    const reasonText = (reason && String(reason).trim()) || "به دستور پزشک معالج";
    const doctorText = typeof doctorName === "string" ? doctorName.trim() : "";
    if (!doctorText) {
      return NextResponse.json(
        { error: "نام پزشک دستوردهنده برای توقف مصرف دارو الزامی است" },
        { status: 400 }
      );
    }

    const prescriptionEndedReason = `${reasonText} (توقف به دستور ${doctorText})`;

    // Stopping is one atomic unit: the conditional active -> stopped update
    // guarantees repeated or concurrent STOP requests never create duplicate
    // STOPPED history entries.
    const result = await prisma.$transaction(async (tx) => {
      // 1. Atomic active -> stopped transition
      const changed = await tx.medication.updateMany({
        where: { id, isActive: true },
        data: {
          isActive: false,
          discontinuedAt: stopDate,
          discontinuedReason: reasonText,
          discontinuedBy: doctorText,
        },
      });

      if (changed.count === 0) {
        const current = await tx.medication.findUnique({
          where: { id },
          select: { id: true, nameFa: true, isActive: true },
        });
        if (!current) return { kind: "not_found" as const };
        return { kind: "already_stopped" as const, nameFa: current.nameFa };
      }

      const stoppedMed = await tx.medication.findUniqueOrThrow({ where: { id } });
      const medLabel = formatMedName(stoppedMed);
      const description = buildMedicationStoppedNarrative({
        nameFa: medLabel,
        reason: reasonText,
        doctorName: doctorText,
        notes: typeof notes === "string" ? notes : null,
      });

      // 2. Snapshot the active schedules before deactivating them, so a later
      // reactivation can scope itself precisely to these rows.
      const activeSchedules = await tx.schedule.findMany({
        where: { medicationId: id, isActive: true },
        select: { id: true },
        orderBy: { targetTime: "asc" },
      });
      const stoppedScheduleIds = activeSchedules.map((s) => s.id);

      await tx.schedule.updateMany({
        where: { medicationId: id, isActive: true },
        data: { isActive: false },
      });

      await tx.prescription.updateMany({
        where: { medicationId: id, isActive: true },
        data: {
          isActive: false,
          endedAt: stopDate,
          endedReason: prescriptionEndedReason,
        },
      });

      const history = await tx.medicationHistory.create({
        data: {
          medicationId: id,
          medicationName: medLabel,
          actionType: "STOPPED",
          description,
          reason: reasonText,
          doctorName: doctorText,
          performedBy: user.fullName || "سرپرست پرونده",
          detailsJson: JSON.stringify({
            notes: notes || null,
            stopDate,
            stoppedByDoctor: doctorText,
            scheduleIds: stoppedScheduleIds,
          }),
          createdAt: stopDate,
        },
      });

      return { kind: "ok" as const, updated: stoppedMed, historyEntry: history };
    });

    if (result.kind === "not_found") {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }
    if (result.kind === "already_stopped") {
      return NextResponse.json(
        { error: `داروی ${result.nameFa} قبلاً متوقف شده است` },
        { status: 409 }
      );
    }

    return NextResponse.json({ success: true, medication: result.updated, history: result.historyEntry });
  } catch (error) {
    console.error("Stop medication error:", error);
    return NextResponse.json({ error: "خطا در توقف دارو" }, { status: 500 });
  }
}
