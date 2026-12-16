import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildMedicationStoppedNarrative } from "@/lib/medicationHistory";
import { formatMedName, nextMedicationCode } from "@/lib/medicationCode";

/**
 * Medication master data («ثبت داروی جدید»).
 *
 * This route only introduces / edits a medication in the system and handles purchases (stockDelta).
 * Prescriptions and dose schedules («ثبت فعالیت دارو») live in ./activity/route.ts.
 */

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const medications = await prisma.medication.findMany({
      include: {
        schedules: {
          where: { isActive: true },
          select: {
            id: true,
            groupId: true,
            title: true,
            targetTime: true,
            category: true,
            itemType: true,
            intervalUnit: true,
            intervalValue: true,
            startDate: true,
            endDate: true,
            mealRelation: true,
            requiresNote: true,
            daysOfWeek: true,
            rulesJson: true,
            prescriptionId: true,
            isActive: true,
          },
          orderBy: { targetTime: "asc" },
        },
        prescriptions: {
          orderBy: { prescribedAt: "desc" },
          select: {
            id: true,
            doctorName: true,
            prescribedAt: true,
            notes: true,
            isActive: true,
            endedAt: true,
            endedReason: true,
            createdBy: true,
            schedules: {
              select: {
                id: true,
                groupId: true,
                title: true,
                targetTime: true,
                intervalUnit: true,
                intervalValue: true,
                startDate: true,
                endDate: true,
                mealRelation: true,
                requiresNote: true,
                daysOfWeek: true,
                rulesJson: true,
                isActive: true,
              },
              orderBy: { targetTime: "asc" },
            },
          },
        },
      },
      orderBy: [{ isActive: "desc" }, { createdAt: "desc" }],
    });

    // Sort by numeric code (stored as text) so کد ۲ comes before کد ۱۰
    medications.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      const na = parseInt(a.boxNumber || "", 10);
      const nb = parseInt(b.boxNumber || "", 10);
      if (isNaN(na) && isNaN(nb)) return 0;
      if (isNaN(na)) return 1;
      if (isNaN(nb)) return -1;
      return na - nb;
    });

    const history = await prisma.medicationHistory.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    return NextResponse.json({ medications, history });
  } catch (error) {
    console.error("Medications error:", error);
    return NextResponse.json({ error: "Failed to fetch medications" }, { status: 500 });
  }
}

/** ثبت داروی جدید — introduce a medication. Code is auto-generated; stock always starts at 0. */
export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { nameFa, nameEn, dosage, unit = "قرص", lowStockThreshold = 15, timeConstraints, doctorOrderNotes } = body;

    if (!nameFa || !String(nameFa).trim()) {
      return NextResponse.json({ error: "نام دارو الزامی است" }, { status: 400 });
    }

    const code = await nextMedicationCode(prisma);
    const medication = await prisma.medication.create({
      data: {
        nameFa: String(nameFa).trim(),
        nameEn: nameEn || null,
        dosage: dosage || null,
        unit,
        boxNumber: code,
        stockCount: 0, // stock is only added through the purchase form
        lowStockThreshold: Number(lowStockThreshold) || 15,
        timeConstraints: timeConstraints ? String(timeConstraints).trim() : null, // تداخل دارویی
        doctorOrderNotes: doctorOrderNotes ? String(doctorOrderNotes).trim() : null, // توضیحات اختصاصی دارو
        isActive: true,
      },
    });

    const displayName = formatMedName(medication);
    await prisma.medicationHistory.create({
      data: {
        medicationId: medication.id,
        medicationName: displayName,
        actionType: "CREATED",
        description: `داروی ${displayName} به سیستم معرفی شد.`,
        performedBy: user.fullName || "سرپرست پرونده",
        createdAt: new Date(),
      },
    });

    return NextResponse.json({ success: true, medication });
  } catch (error) {
    console.error("Create medication error:", error);
    return NextResponse.json({ error: "Failed to create medication" }, { status: 500 });
  }
}

/**
 * Edit medication master data, or register a purchase when `stockDelta` is provided.
 * The medication code is never changed here.
 */
export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { id, stockDelta, ...data } = body;

    if (!id) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    // Purchase / restock (فرم خرید دارو)
    if (stockDelta !== undefined) {
      const deltaNum = Number(stockDelta);
      if (!Number.isInteger(deltaNum) || deltaNum === 0) {
        return NextResponse.json(
          { error: "مقدار تغییر موجودی باید عدد صحیح و غیر صفر باشد" },
          { status: 400 }
        );
      }

      const details = body.restockDetails;
      const descParts = [`خرید و شارژ موجودی دارو به میزان ${deltaNum} عدد`];
      if (details?.doctorName) descParts.push(`پزشک: ${details.doctorName}`);
      if (details?.pharmacy) descParts.push(`داروخانه: ${details.pharmacy}`);
      if (details?.date) descParts.push(`تاریخ: ${details.date}`);
      if (details?.notes) descParts.push(`یادداشت: ${details.notes}`);

      // Any stock change must be auditable, and stock may never go negative.
      // The stock write and its RESTOCKED history entry commit together.
      const result = await prisma.$transaction(async (tx) => {
        const current = await tx.medication.findUnique({ where: { id } });
        if (!current) {
          return { kind: "not_found" as const };
        }
        if (current.stockCount + deltaNum < 0) {
          return { kind: "insufficient" as const, stockCount: current.stockCount };
        }

        if (deltaNum < 0) {
          // Guarded write: a concurrent deduction cannot drive stock below zero.
          const guarded = await tx.medication.updateMany({
            where: { id, stockCount: { gte: -deltaNum } },
            data: { stockCount: { increment: deltaNum } },
          });
          if (guarded.count === 0) {
            return { kind: "insufficient" as const, stockCount: current.stockCount };
          }
        } else {
          await tx.medication.update({
            where: { id },
            data: { stockCount: { increment: deltaNum } },
          });
        }

        const updated = await tx.medication.findUniqueOrThrow({ where: { id } });

        await tx.medicationHistory.create({
          data: {
            medicationId: updated.id,
            medicationName: formatMedName(updated),
            actionType: "RESTOCKED",
            description: descParts.join(" - "),
            doctorName: details?.doctorName ? String(details.doctorName).trim() : null,
            performedBy: user.fullName || "سرپرست پرونده",
            detailsJson: JSON.stringify(details ?? { amount: deltaNum }),
            createdAt: new Date(),
          },
        });

        return { kind: "ok" as const, medication: updated };
      });

      if (result.kind === "not_found") {
        return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
      }
      if (result.kind === "insufficient") {
        return NextResponse.json(
          {
            error: `موجودی کافی نیست: موجودی فعلی ${result.stockCount} عدد است و کاهش ${Math.abs(
              deltaNum
            )} عدد امکان‌پذیر نیست`,
          },
          { status: 400 }
        );
      }

      return NextResponse.json({ success: true, medication: result.medication });
    }

    const existing = await prisma.medication.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }

    // Legacy rows without a code get one the first time they are edited
    const code = existing.boxNumber?.trim() ? undefined : await nextMedicationCode(prisma);

    // Master data update and (when deactivating) the cascade stop of schedules and
    // prescriptions commit atomically, so a medication is never left half-stopped.
    const updated = await prisma.$transaction(async (tx) => {
      const med = await tx.medication.update({
        where: { id },
        data: {
          nameFa: data.nameFa !== undefined ? String(data.nameFa).trim() : undefined,
          nameEn: data.nameEn,
          dosage: data.dosage,
          unit: data.unit,
          boxNumber: code,
          lowStockThreshold: data.lowStockThreshold !== undefined ? Number(data.lowStockThreshold) : undefined,
          timeConstraints: data.timeConstraints !== undefined ? data.timeConstraints || null : undefined,
          doctorOrderNotes: data.doctorOrderNotes !== undefined ? data.doctorOrderNotes || null : undefined,
          isActive: data.isActive !== undefined ? Boolean(data.isActive) : undefined,
          discontinuedReason: data.discontinuedReason,
          discontinuedBy: data.discontinuedBy,
          discontinuedAt: data.discontinuedAt ? new Date(data.discontinuedAt) : undefined,
        },
      });

      if (data.isActive === false) {
        // Snapshot the active schedules before the cascade so the stop event
        // carries the exact rows a later reactivation may re-enable.
        const activeSchedules = await tx.schedule.findMany({
          where: { medicationId: id, isActive: true },
          select: { id: true },
          orderBy: { targetTime: "asc" },
        });
        const stoppedScheduleIds = activeSchedules.map((s) => s.id);
        const stopReason =
          data.discontinuedReason || existing.discontinuedReason || "توقف دارو";
        const stopActor =
          data.discontinuedBy || existing.discontinuedBy || user.fullName || "سرپرست پرونده";

        await tx.schedule.updateMany({
          where: { medicationId: id, isActive: true },
          data: { isActive: false },
        });
        await tx.prescription.updateMany({
          where: { medicationId: id, isActive: true },
          data: {
            isActive: false,
            endedAt: new Date(),
            endedReason: stopReason,
          },
        });

        // Only an active -> stopped transition writes a STOPPED event; a
        // repeated PUT on an already stopped medication must not duplicate it.
        if (existing.isActive) {
          await tx.medicationHistory.create({
            data: {
              medicationId: id,
              medicationName: formatMedName(med),
              actionType: "STOPPED",
              description: buildMedicationStoppedNarrative({
                nameFa: formatMedName(med),
                reason: stopReason,
              }),
              reason: stopReason,
              doctorName: stopActor,
              performedBy: user.fullName || "سرپرست پرونده",
              detailsJson: JSON.stringify({
                reason: stopReason,
                scheduleIds: stoppedScheduleIds,
                source: "PUT_CASCADE",
              }),
              createdAt: new Date(),
            },
          });
        }
      }

      return med;
    });

    // Keep the code-first title of auto-titled schedules in sync when the name changes
    if (updated.nameFa !== existing.nameFa || code) {
      const oldTitle = formatMedName(existing);
      const newTitle = formatMedName(updated);
      await prisma.schedule.updateMany({
        where: { medicationId: id, title: { in: [oldTitle, existing.nameFa] } },
        data: { title: newTitle },
      });
    }

    return NextResponse.json({ success: true, medication: updated });
  } catch (error) {
    console.error("Update medication error:", error);
    return NextResponse.json({ error: "Failed to update medication" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const reason = searchParams.get("reason") || "توقف دارو توسط سرپرست";

    if (!id) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const med = await prisma.medication.findUnique({ where: { id } });
    if (!med) {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }

    await prisma.medication.update({
      where: { id },
      data: {
        isActive: false,
        discontinuedAt: new Date(),
        discontinuedReason: reason,
        discontinuedBy: user.fullName,
      },
    });

    // Deactivate its schedules and prescriptions. Capture the active schedule
    // IDs first so the STOPPED event can carry them for a precise reactivation.
    const activeSchedules = await prisma.schedule.findMany({
      where: { medicationId: id, isActive: true },
      select: { id: true },
      orderBy: { targetTime: "asc" },
    });
    const stoppedScheduleIds = activeSchedules.map((s) => s.id);

    await prisma.schedule.updateMany({
      where: { medicationId: id, isActive: true },
      data: { isActive: false },
    });
    await prisma.prescription.updateMany({
      where: { medicationId: id, isActive: true },
      data: { isActive: false, endedAt: new Date(), endedReason: reason },
    });

    const displayName = formatMedName(med);
    await prisma.medicationHistory.create({
      data: {
        medicationId: id,
        medicationName: displayName,
        actionType: "STOPPED",
        description: buildMedicationStoppedNarrative({
          nameFa: displayName,
          reason,
        }),
        reason,
        doctorName: med.doctorName,
        performedBy: user.fullName || "سرپرست پرونده",
        detailsJson: JSON.stringify({
          reason,
          scheduleIds: stoppedScheduleIds,
          source: "DELETE",
        }),
        createdAt: new Date(),
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete medication error:", error);
    return NextResponse.json({ error: "Failed to delete medication" }, { status: 500 });
  }
}
