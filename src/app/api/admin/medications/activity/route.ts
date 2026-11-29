import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildPrescriptionNarrative, buildMedicationStoppedNarrative } from "@/lib/medicationHistory";
import { formatMedName } from "@/lib/medicationCode";
import {
  SCHEDULE_TIME_REGEX,
  findDuplicateTimingSignature,
  resolveTimingModePatch,
} from "@/lib/scheduleForm";

const INTERVAL_UNITS = ["ONCE", "HOURS", "DAYS", "WEEKS"];

/**
 * ثبت فعالیت دارو (ثبت نسخه و زمان‌بندی دارو)
 *
 * This route creates a Prescription for a Medication and its associated active Schedules.
 * It also supports:
 * - Ending/replacing previous prescriptions of this medication
 * - Discontinuing other medications (drug replacement)
 */

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const medicationId = searchParams.get("medicationId");

    const where: any = {};
    if (medicationId) {
      where.medicationId = medicationId;
    }

    const prescriptions = await prisma.prescription.findMany({
      where,
      include: {
        medication: {
          select: {
            id: true,
            nameFa: true,
            boxNumber: true,
            dosage: true,
          },
        },
        schedules: {
          select: {
            id: true,
            groupId: true,
            title: true,
            targetTime: true,
            mealRelation: true,
            intervalUnit: true,
            intervalValue: true,
            daysOfWeek: true,
            rulesJson: true,
            requiresNote: true,
            isActive: true,
          },
        },
      },
      orderBy: { prescribedAt: "desc" },
    });

    return NextResponse.json({ prescriptions });
  } catch (error) {
    console.error("Prescriptions fetch error:", error);
    return NextResponse.json({ error: "Failed to fetch prescriptions" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      medicationId,
      doctorName,
      prescribedAt,
      notes, // توضیحات نسخه / نکات بالینی
      schedules = [],
      blocks,
      replacePreviousPrescription = false,
      discontinueMedIds = [],
      discontinueReason,
    } = body;

    if (!medicationId) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const medication = await prisma.medication.findUnique({
      where: { id: medicationId },
    });

    if (!medication) {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }

    const hasPrescribedAt =
      prescribedAt !== undefined &&
      prescribedAt !== null &&
      String(prescribedAt).trim() !== "";
    const rxDate = hasPrescribedAt ? new Date(prescribedAt) : new Date();
    if (isNaN(rxDate.getTime())) {
      return NextResponse.json({ error: "تاریخ نسخه نامعتبر است." }, { status: 400 });
    }
    const docName = doctorName ? String(doctorName).trim() : null;
    const notesText = notes ? String(notes).trim() : null;

    // "blocks" is the per-time payload from the shared TimingBlock form;
    // "schedules" remains supported for older clients. Every item takes the
    // same guards as the schedules API before anything is written.
    const rawScheduleItems: any[] = Array.isArray(blocks)
      ? blocks
      : (Array.isArray(schedules) ? schedules : []);
    const scheduleItems: any[] = [];

    for (const s of rawScheduleItems) {
      if (!s || typeof s !== "object" || !s.targetTime) continue;

      const targetTime = String(s.targetTime).trim();
      if (!SCHEDULE_TIME_REGEX.test(targetTime)) {
        return NextResponse.json(
          { error: "ساعت انجام باید در قالب HH:MM باشد." },
          { status: 400 }
        );
      }

      const parsedIntervalValue = Number(s.intervalValue);
      if (
        !Number.isFinite(parsedIntervalValue) ||
        parsedIntervalValue < 1 ||
        parsedIntervalValue > 1000
      ) {
        return NextResponse.json(
          { error: "تعداد تکرار باید عددی بین ۱ تا ۱۰۰۰ باشد." },
          { status: 400 }
        );
      }

      const intervalUnit = String(s.intervalUnit || "DAYS").trim().toUpperCase();
      if (!INTERVAL_UNITS.includes(intervalUnit)) {
        return NextResponse.json(
          { error: "بازه تکرار فعالیت نامعتبر است." },
          { status: 400 }
        );
      }

      const rawStart =
        s.startDate === undefined ||
        s.startDate === null ||
        String(s.startDate).trim() === ""
          ? null
          : s.startDate;
      const startDate = rawStart ? new Date(rawStart) : rxDate;
      if (isNaN(startDate.getTime())) {
        return NextResponse.json({ error: "تاریخ شروع نامعتبر است." }, { status: 400 });
      }

      const rawEnd =
        s.endDate === undefined ||
        s.endDate === null ||
        String(s.endDate).trim() === ""
          ? null
          : s.endDate;
      const endDate = rawEnd ? new Date(rawEnd) : null;
      if (endDate && isNaN(endDate.getTime())) {
        return NextResponse.json({ error: "تاریخ پایان نامعتبر است." }, { status: 400 });
      }
      if (endDate && endDate.getTime() <= startDate.getTime()) {
        return NextResponse.json(
          { error: "تاریخ پایان باید بعد از تاریخ شروع باشد." },
          { status: 400 }
        );
      }

      // Each entry keeps its OWN timing mode: the stored rulesJson of this
      // block only, never a value borrowed from a sibling block.
      const timingModePatch = resolveTimingModePatch(s);
      if (!timingModePatch.ok) {
        return NextResponse.json({ error: timingModePatch.error }, { status: 400 });
      }

      scheduleItems.push({
        ...s,
        targetTime,
        startDateValue: startDate,
        endDateValue: endDate,
        intervalUnit,
        intervalValue: Math.round(parsedIntervalValue),
        daysOfWeek:
          typeof s.daysOfWeek === "string" && s.daysOfWeek.trim()
            ? s.daysOfWeek.trim()
            : "ALL",
        rulesJson: timingModePatch.handled ? timingModePatch.rulesJson : (s.rulesJson ?? null),
      });
    }

    // If the caller sent entries but none survived filtering, do not silently
    // create a prescription with no schedules.
    if (rawScheduleItems.length > 0 && scheduleItems.length === 0) {
      return NextResponse.json(
        { error: "حداقل یک نوبت معتبر برای ثبت نسخه لازم است." },
        { status: 400 }
      );
    }

    // Same duplicate rule as the schedules API: time + weekdays + interval.
    if (findDuplicateTimingSignature(scheduleItems) !== null) {
      return NextResponse.json(
        { error: "ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد." },
        { status: 400 }
      );
    }

    // Every row created by one activity registration shares one group. The id
    // is generated on the server: a client-supplied groupId is never trusted.
    // A single row stays ungrouped.
    const sharedGroupId = scheduleItems.length > 1 ? randomUUID() : null;

    // Every write of this registration commits together: a failure must not
    // leave a prescription without its schedules, or a stop without its history.
    const { prescription, createdSchedules } = await prisma.$transaction(async (tx) => {
      // 1. If replacing previous prescription of THIS medication:
      // Deactivate previous active prescriptions and their active schedules
      if (replacePreviousPrescription) {
        const activeRxList = await tx.prescription.findMany({
          where: { medicationId, isActive: true },
          select: { id: true },
        });

        if (activeRxList.length > 0) {
          const rxIds = activeRxList.map((r) => r.id);
          await tx.prescription.updateMany({
            where: { id: { in: rxIds } },
            data: {
              isActive: false,
              endedAt: rxDate,
              endedReason: "جایگزینی با نسخه جدید",
            },
          });

          await tx.schedule.updateMany({
            where: {
              prescriptionId: { in: rxIds },
              isActive: true,
            },
            data: { isActive: false },
          });
        }

        // Also deactivate any legacy active schedules for this med that weren't assigned a prescription
        await tx.schedule.updateMany({
          where: {
            medicationId,
            isActive: true,
            prescriptionId: null,
          },
          data: { isActive: false },
        });
      }

      // 2. Create the new Prescription record
      const prescription = await tx.prescription.create({
        data: {
          medicationId,
          doctorName: docName,
          prescribedAt: rxDate,
          notes: notesText,
          isActive: true,
          createdBy: user.fullName || "سرپرست پرونده",
        },
      });

      // 3. Create active schedules for this prescription
      const createdSchedules: any[] = [];
      const baseScheduleTitle = formatMedName(medication, { withDosage: true });

      if (scheduleItems.length > 0) {
        for (const s of scheduleItems) {
          if (!s || !s.targetTime) continue;
          const cr = await tx.schedule.create({
            data: {
              itemType: "medication",
              category: "medication",
              // Server-generated above; client-supplied group ids are ignored.
              groupId: sharedGroupId,
              title: s.title ? String(s.title).trim() : baseScheduleTitle,
              targetTime: s.targetTime,
              mealRelation: s.mealRelation === "NONE" ? null : (s.mealRelation || null),
              startDate: s.startDateValue,
              endDate: s.endDateValue,
              intervalUnit: s.intervalUnit,
              intervalValue: s.intervalValue,
              daysOfWeek: s.daysOfWeek,
              rulesJson: s.rulesJson || null,
              requiresNote: Boolean(s.requiresNote),
              medicationId: medication.id,
              prescriptionId: prescription.id,
              isActive: true,
            },
          });
          createdSchedules.push(cr);
        }
      }

      // 4. Handle discontinuation of other medications if requested
      if (Array.isArray(discontinueMedIds) && discontinueMedIds.length > 0) {
        const reasonText =
          discontinueReason || `به دستور پزشک متوقف و داروی ${formatMedName(medication)} جایگزین شد`;

        const discMeds = await tx.medication.findMany({
          where: { id: { in: discontinueMedIds } },
        });

        await tx.medication.updateMany({
          where: { id: { in: discontinueMedIds } },
          data: {
            isActive: false,
            discontinuedAt: rxDate,
            discontinuedReason: reasonText,
            discontinuedBy: docName || user.fullName,
            replacedById: medication.id,
          },
        });

        await tx.prescription.updateMany({
          where: {
            medicationId: { in: discontinueMedIds },
            isActive: true,
          },
          data: {
            isActive: false,
            endedAt: rxDate,
            endedReason: reasonText,
          },
        });

        // Snapshot the active schedules of every replaced medication before
        // deactivating them, so each STOPPED event carries precise schedule IDs.
        const discSchedules = await tx.schedule.findMany({
          where: {
            medicationId: { in: discontinueMedIds },
            isActive: true,
          },
          select: { id: true, medicationId: true },
          orderBy: { targetTime: "asc" },
        });

        await tx.schedule.updateMany({
          where: {
            medicationId: { in: discontinueMedIds },
            isActive: true,
          },
          data: { isActive: false },
        });

        for (const dm of discMeds) {
          await tx.medicationHistory.create({
            data: {
              medicationId: dm.id,
              medicationName: formatMedName(dm),
              actionType: "STOPPED",
              description: buildMedicationStoppedNarrative({
                nameFa: formatMedName(dm),
                reason: reasonText,
              }),
              reason: reasonText,
              doctorName: docName || null,
              performedBy: user.fullName || "سرپرست پرونده",
              detailsJson: JSON.stringify({
                reason: reasonText,
                scheduleIds: discSchedules
                  .filter((s) => s.medicationId === dm.id)
                  .map((s) => s.id),
                replacedById: medication.id,
                source: "ACTIVITY_REPLACEMENT",
                prescribedAt: rxDate,
              }),
              createdAt: rxDate,
            },
          });
        }
      }

      // 5. Create narrative in MedicationHistory for the new prescription
      const narrative = buildPrescriptionNarrative({
        nameFa: formatMedName(medication),
        doctorName: docName,
        prescribedAt: rxDate,
        replacedPrevious: Boolean(replacePreviousPrescription),
        schedules: createdSchedules,
        notes: notesText,
      });

      await tx.medicationHistory.create({
        data: {
          medicationId: medication.id,
          medicationName: formatMedName(medication),
          actionType: "SCHEDULE_CHANGED",
          description: narrative,
          doctorName: docName || null,
          performedBy: user.fullName || "سرپرست پرونده",
          detailsJson: JSON.stringify({
            prescriptionId: prescription.id,
            schedulesCount: createdSchedules.length,
          }),
          createdAt: rxDate,
        },
      });
      return { prescription, createdSchedules };
    });

    return NextResponse.json({
      success: true,
      prescription,
      schedules: createdSchedules,
    });
  } catch (error) {
    console.error("Prescription create error:", error);
    return NextResponse.json({ error: "Failed to record medication activity" }, { status: 500 });
  }
}
