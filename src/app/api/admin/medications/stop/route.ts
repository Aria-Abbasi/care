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

    const med = await prisma.medication.findUnique({ where: { id } });
    if (!med) {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }

    // Guard against a repeated stop: return 409 instead of writing a duplicate
    // STOPPED history entry for a medication that is already stopped.
    if (!med.isActive) {
      return NextResponse.json(
        { error: `داروی ${med.nameFa} قبلاً متوقف شده است` },
        { status: 409 }
      );
    }

    const stopDate = date ? new Date(date) : new Date();
    const reasonText = (reason && String(reason).trim()) || "به دستور پزشک معالج";
    const doctorText = typeof doctorName === "string" ? doctorName.trim() : "";
    if (!doctorText) {
      return NextResponse.json(
        { error: "نام پزشک دستوردهنده برای توقف مصرف دارو الزامی است" },
        { status: 400 }
      );
    }

    const medLabel = formatMedName(med);
    const description = buildMedicationStoppedNarrative({
      nameFa: medLabel,
      reason: reasonText,
      doctorName: doctorText,
      notes: typeof notes === "string" ? notes : null,
    });
    const prescriptionEndedReason = `${reasonText} (توقف به دستور ${doctorText})`;

    // Stopping is one atomic unit: the medication, its schedules, its active
    // prescriptions and the STOPPED history entry must change together.
    const { updated, historyEntry } = await prisma.$transaction(async (tx) => {
      // 1. Update Medication
      const stoppedMed = await tx.medication.update({
        where: { id },
        data: {
          isActive: false,
          discontinuedAt: stopDate,
          discontinuedReason: reasonText,
          discontinuedBy: doctorText,
        },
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

      return { updated: stoppedMed, historyEntry: history };
    });

    return NextResponse.json({ success: true, medication: updated, history: historyEntry });
  } catch (error) {
    console.error("Stop medication error:", error);
    return NextResponse.json({ error: "خطا در توقف دارو" }, { status: 500 });
  }
}
