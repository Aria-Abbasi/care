import type { Prisma } from "@prisma/client";
import { resolveScheduleTimings, MealTimingError } from "@/lib/mealEngine";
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

    const where: Prisma.PrescriptionWhereInput = searchParams.get("archive")==="1" ? {currentFor:null} : {currentFor:{isNot:null}};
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
    if (error instanceof MealTimingError) return NextResponse.json({ error: error.message }, { status: error.status });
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
      title,
      doctorName,
      prescribedAt,
      notes, // توضیحات نسخه / نکات بالینی
      schedules = [],
      blocks,

      discontinueMedIds = [],
      discontinueReason,
    } = body;

    if (!medicationId) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const rawScheduleItems: any[] = Array.isArray(blocks)
      ? blocks
      : (Array.isArray(schedules) ? schedules : []);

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

    const validated = validateAndNormalizeScheduleItems(rawScheduleItems, rxDate);
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    const scheduleItems = validated.items;

    // Every row created by one activity registration shares one group. The id
    // is generated on the server: a client-supplied groupId is never trusted.
    // A single row stays ungrouped.
    const sharedGroupId = scheduleItems.length > 1 ? randomUUID() : null;

    // Every write of this registration commits together: a failure must not
    // leave a prescription without its schedules, or a stop without its history.
    const { prescription, createdSchedules } = await prisma.$transaction(async (tx) => {
      const medication = await tx.medication.findUnique({ where: { id: medicationId } });
      if (!medication) throw new MealTimingError("دارو یافت نشد", 404);
      if (!medication.isActive) throw new MealTimingError("برای ثبت نسخه ابتدا دارو را فعال کنید.");
      if (!Array.isArray(discontinueMedIds) || discontinueMedIds.some(id => typeof id !== "string" || id === medication.id))
        throw new MealTimingError("داروی جاری را نمی‌توان با خودش جایگزین کرد.");
      await resolveScheduleTimings(tx, scheduleItems, true);
      if (findDuplicateTimingSignature(scheduleItems) !== null)
        throw new MealTimingError("دو نوبت با زمان و الگوی تکرار یکسان مجاز نیست.");
      if (body.replacePreviousPrescription === false && medication.currentPrescriptionId)
        throw new MealTimingError("برای ثبت نسخه جدید جایگزینی نسخه جاری را تأیید کنید.",409);
      // A new version always supersedes its predecessor.
      {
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
        }

        // Deactivate every active schedule of this medication (including legacy,
        // reactivated, or /schedules-edited rows linked to older prescriptions).
        await tx.schedule.updateMany({
          where: {
            medicationId,
            isActive: true,
          },
          data: { isActive: false, groupId: null },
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

      await tx.medication.update({where:{id:medicationId},data:{currentPrescriptionId:prescription.id}});

      // 3. Create active schedules for this prescription
      const createdSchedules: any[] = [];
      const cleanTopLevelTitle =
        typeof title === "string" && title.trim() ? title.trim() : null;
      const baseScheduleTitle =
        cleanTopLevelTitle || formatMedName(medication, { withDosage: true });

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
        await discontinueOtherMedications(tx, {
          medication,
          discontinueMedIds,
          discontinueReason,
          docName,
          rxDate,
          performedBy: user.fullName || "سرپرست پرونده",
        });
      }

      // 5. Create narrative in MedicationHistory for the new prescription
      const narrative = buildPrescriptionNarrative({
        nameFa: formatMedName(medication),
        doctorName: docName,
        prescribedAt: rxDate,
        replacedPrevious: true,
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
    if (error instanceof MealTimingError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Prescription create error:", error);
    return NextResponse.json({ error: "Failed to record medication activity" }, { status: 500 });
  }
}

/**
 * ویرایش درجای فعالیت دارو (حذف، ویرایش یا افزودن نوبت‌ها با حفظ شناسه نوبت‌های باقی‌مانده)
 */
export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      medicationId,
      title,
      doctorName,
      prescribedAt,
      notes,
      schedules = [],
      blocks,
      discontinueMedIds = [],
      discontinueReason,
    } = body;

    if (!medicationId) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }

    const rawScheduleItems: any[] = Array.isArray(blocks)
      ? blocks
      : (Array.isArray(schedules) ? schedules : []);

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

    const validated = validateAndNormalizeScheduleItems(rawScheduleItems, rxDate);
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    const scheduleItems = validated.items;

    const result = await prisma.$transaction(async (tx) => {
      const medication = await tx.medication.findUnique({ where: { id: medicationId } });
      if (!medication) throw new MealTimingError("دارو یافت نشد", 404);
      if (!medication.isActive) throw new MealTimingError("برای ثبت نسخه ابتدا دارو را فعال کنید.");
      if (!Array.isArray(discontinueMedIds) || discontinueMedIds.some(id => typeof id !== "string" || id === medication.id))
        throw new MealTimingError("داروی جاری را نمی‌توان با خودش جایگزین کرد.");
      if (body.prescriptionId && body.prescriptionId !== medication.currentPrescriptionId)
        throw new MealTimingError("نسخه بایگانی شده است.",409);
      const existingActive = await tx.schedule.findMany({
        where: { medicationId, isActive: true },
        select: { id: true, groupId: true, title: true, rulesJson: true, prescriptionId:true },
      });
      if (existingActive.some(s=>s.prescriptionId !== medication.currentPrescriptionId))
        throw new MealTimingError("نسخه جاری تغییر کرده است.",409);
      const existingById = new Map(existingActive.map((s) => [s.id, s]));

      await resolveScheduleTimings(tx, scheduleItems, true);
      if (findDuplicateTimingSignature(scheduleItems) !== null)
        throw new MealTimingError("دو نوبت با زمان و الگوی تکرار یکسان مجاز نیست.");
      for (const item of scheduleItems) {
        if (item.id && !existingById.has(item.id)) {
          return { invalidIdError: "نوبت ارسالی متعلق به این دارو نیست یا غیرفعال شده است." };
        }
      }

      const keptIds = scheduleItems
        .filter((item) => Boolean(item.id))
        .map((item) => item.id as string);

      // Deactivate all removed active schedules for this medication regardless of prescriptionId
      // and clear groupId so /schedules group editing never pulls in inactive rows.
      const deactivated = await tx.schedule.updateMany({
        where: {
          medicationId,
          isActive: true,
          ...(keptIds.length > 0 ? { id: { notIn: keptIds } } : {}),
        },
        data: { isActive: false, groupId: null },
      });

      let sharedGroupId: string | null = null;
      if (scheduleItems.length > 1) {
        const existingGroupId = keptIds
          .map((id) => existingById.get(id)?.groupId)
          .find((gid): gid is string => Boolean(gid));
        sharedGroupId = existingGroupId || randomUUID();
      }

      // Update active prescription metadata in place, or create one if none is active
      // and schedules/notes/doctor are being saved.
      let activeRx = await tx.prescription.findFirst({
        where: { medicationId, isActive:true, currentFor:{is:{id:medicationId}} },
      });

      if (activeRx) {
        const prescribedChanged =
          hasPrescribedAt &&
          activeRx.prescribedAt.getTime() !== rxDate.getTime();
        if (
          activeRx.doctorName !== docName ||
          activeRx.notes !== notesText ||
          prescribedChanged
        ) {
          activeRx = await tx.prescription.update({
            where: { id: activeRx.id },
            data: {
              doctorName: docName,
              notes: notesText,
              ...(prescribedChanged ? { prescribedAt: rxDate } : {}),
            },
          });
        }
      } else if (scheduleItems.length > 0 || docName || notesText) {
        activeRx = await tx.prescription.create({
          data: {
            medicationId,
            doctorName: docName,
            prescribedAt: rxDate,
            notes: notesText,
            isActive: true,
            createdBy: user.fullName || "سرپرست پرونده",
          },
        });
      }

      if (activeRx && activeRx.id !== medication.currentPrescriptionId)
        await tx.medication.update({where:{id:medicationId},data:{currentPrescriptionId:activeRx.id}});
      const targetPrescriptionId = activeRx?.id ?? null;
      const cleanTopLevelTitle =
        typeof title === "string" && title.trim() ? title.trim() : null;
      const baseScheduleTitle =
        cleanTopLevelTitle || formatMedName(medication, { withDosage: true });
      const finalSchedules: any[] = [];

      for (const s of scheduleItems) {
        if (s.id) {
          const updated = await tx.schedule.update({
            where: { id: s.id },
            data: {
              groupId: sharedGroupId,
              title: s.title
                ? String(s.title).trim()
                : cleanTopLevelTitle || existingById.get(s.id)!.title,
              targetTime: s.targetTime,
              mealRelation: s.mealRelation === "NONE" ? null : (s.mealRelation || null),
              startDate: s.startDateValue,
              endDate: s.endDateValue,
              intervalUnit: s.intervalUnit,
              intervalValue: s.intervalValue,
              daysOfWeek: s.daysOfWeek,
              rulesJson: s.rulesJson || null,
              requiresNote: Boolean(s.requiresNote),
              ...(targetPrescriptionId ? { prescriptionId: targetPrescriptionId } : {}),
            },
          });
          finalSchedules.push(updated);
        } else {
          const created = await tx.schedule.create({
            data: {
              itemType: "medication",
              category: "medication",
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
              prescriptionId: targetPrescriptionId,
              isActive: true,
            },
          });
          finalSchedules.push(created);
        }
      }

      if (Array.isArray(discontinueMedIds) && discontinueMedIds.length > 0) {
        await discontinueOtherMedications(tx, {
          medication,
          discontinueMedIds,
          discontinueReason,
          docName,
          rxDate,
          performedBy: user.fullName || "سرپرست پرونده",
        });
      }

      const narrative =
        finalSchedules.length === 0
          ? `برنامه زمانی داروی ${formatMedName(medication)} به‌روزرسانی شد (${deactivated.count} نوبت غیرفعال شد و هم‌اکنون بدون نوبت زمانی است).`
          : buildPrescriptionNarrative({
              nameFa: formatMedName(medication),
              doctorName: docName,
              prescribedAt: rxDate,
              replacedPrevious: false,
              schedules: finalSchedules,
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
            prescriptionId: targetPrescriptionId,
            schedulesCount: finalSchedules.length,
            deactivatedCount: deactivated.count,
            inPlaceUpdate: true,
          }),
          createdAt: rxDate,
        },
      });

      return { prescription: activeRx, schedules: finalSchedules };
    });

    if ("invalidIdError" in result) {
      return NextResponse.json({ error: result.invalidIdError }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      prescription: result.prescription,
      schedules: result.schedules,
    });
  } catch (error) {
    if (error instanceof MealTimingError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Prescription update error:", error);
    return NextResponse.json({ error: "Failed to update medication activity" }, { status: 500 });
  }
}

function validateAndNormalizeScheduleItems(
  rawScheduleItems: any[],
  rxDate: Date
): { ok: true; items: any[] } | { ok: false; error: string } {
  const scheduleItems: any[] = [];

  for (const s of rawScheduleItems) {
    if (!s || typeof s !== "object" || !s.targetTime) return { ok: false, error: "ساعت نوبت الزامی است." };

    const targetTime = String(s.targetTime).trim();
    if (!SCHEDULE_TIME_REGEX.test(targetTime)) {
      return { ok: false, error: "ساعت انجام باید در قالب HH:MM باشد." };
    }

    const parsedIntervalValue = Number(s.intervalValue);
    if (
      !Number.isFinite(parsedIntervalValue) ||
      parsedIntervalValue < 1 ||
      parsedIntervalValue > 1000
    ) {
      return { ok: false, error: "تعداد تکرار باید عددی بین ۱ تا ۱۰۰۰ باشد." };
    }

    const intervalUnit = String(s.intervalUnit || "DAYS").trim().toUpperCase();
    if (!INTERVAL_UNITS.includes(intervalUnit)) {
      return { ok: false, error: "بازه تکرار فعالیت نامعتبر است." };
    }

    const rawStart =
      s.startDate === undefined ||
      s.startDate === null ||
      String(s.startDate).trim() === ""
        ? null
        : s.startDate;
    const startDate = rawStart ? new Date(rawStart) : rxDate;
    if (isNaN(startDate.getTime())) {
      return { ok: false, error: "تاریخ شروع نامعتبر است." };
    }

    const rawEnd =
      s.endDate === undefined ||
      s.endDate === null ||
      String(s.endDate).trim() === ""
        ? null
        : s.endDate;
    const endDate = rawEnd ? new Date(rawEnd) : null;
    if (endDate && isNaN(endDate.getTime())) {
      return { ok: false, error: "تاریخ پایان نامعتبر است." };
    }
    if (endDate && endDate.getTime() <= startDate.getTime()) {
      return { ok: false, error: "تاریخ پایان باید بعد از تاریخ شروع باشد." };
    }

    // Normalize individual entries before validating the activity as a whole.
    const timingModePatch = resolveTimingModePatch(s);
    if (!timingModePatch.ok) {
      return { ok: false, error: timingModePatch.error };
    }

    const normalizedId =
      typeof s.id === "string" && s.id.trim().length > 0 ? s.id.trim() : undefined;

    scheduleItems.push({
      ...s,
      id: normalizedId,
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
    return { ok: false, error: "حداقل یک نوبت معتبر برای ثبت نسخه لازم است." };
  }

  // Same duplicate rule as the schedules API: time + weekdays + interval.
  if (findDuplicateTimingSignature(scheduleItems) !== null) {
    return { ok: false, error: "ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد." };
  }

  return { ok: true, items: scheduleItems };
}

async function discontinueOtherMedications(
  tx: any,
  params: {
    medication: any;
    discontinueMedIds: string[];
    discontinueReason?: string;
    docName: string | null;
    rxDate: Date;
    performedBy: string;
  }
) {
  const { medication, discontinueMedIds: requestedIds, discontinueReason, docName, rxDate, performedBy } = params;
  const reasonText =
    discontinueReason || `به دستور پزشک متوقف و داروی ${formatMedName(medication)} جایگزین شد`;

  const discMeds = await tx.medication.findMany({
    where: { id: { in: requestedIds }, isActive: true },
  });
  if (!discMeds.length) return;
  const discontinueMedIds = discMeds.map((row: { id: string }) => row.id);

  await tx.medication.updateMany({
    where: { id: { in: discontinueMedIds }, isActive: true },
    data: {
      isActive: false,
      discontinuedAt: rxDate,
      discontinuedReason: reasonText,
      discontinuedBy: docName || performedBy,
      replacedById: medication.id,
    },
  });

  const endedReasonWithDoctor = docName
    ? `${reasonText} (توقف به دستور ${docName})`
    : reasonText;

  await tx.prescription.updateMany({
    where: {
      medicationId: { in: discontinueMedIds },
      isActive: true,
    },
    data: {
      isActive: false,
      endedAt: rxDate,
      endedReason: endedReasonWithDoctor,
    },
  });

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
    data: { isActive: false, groupId: null },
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
          doctorName: docName,
        }),
        reason: reasonText,
        doctorName: docName || null,
        performedBy,
        detailsJson: JSON.stringify({
          reason: reasonText,
          scheduleIds: discSchedules
            .filter((s: any) => s.medicationId === dm.id)
            .map((s: any) => s.id),
          replacedById: medication.id,
          source: "ACTIVITY_REPLACEMENT",
          prescribedAt: rxDate,
          stopDate: rxDate,
        }),
        createdAt: new Date(),
      },
    });
  }
}

// Delete the current version from use without detaching historical schedules or logs.
export async function DELETE(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (user?.role !== "ADMIN") return NextResponse.json({error:"Unauthorized"},{status:user?403:401});
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({error:"شناسه نسخه الزامی است."},{status:400});
  const removed = await prisma.$transaction(async tx => {
    const med = await tx.medication.findUnique({where:{currentPrescriptionId:id}});
    if (!med) return false;
    const changed = await tx.medication.updateMany({
      where:{id:med.id,currentPrescriptionId:id}, data:{currentPrescriptionId:null},
    });
    if (!changed.count) return false;
    const reason = "حذف نسخه جاری";
    const now = new Date();
    await tx.schedule.updateMany({
      where:{medicationId:med.id,prescriptionId:id,archivedAt:null},
      data:{archivedAt:now,isActive:false},
    });
    await tx.prescription.updateMany({
      where:{id,medicationId:med.id,isActive:true},
      data:{isActive:false,endedAt:now,endedReason:reason},
    });
    await tx.medicationHistory.create({data:{
      medicationId:med.id,medicationName:formatMedName(med),actionType:"SCHEDULE_CHANGED",
      description:reason,performedBy:user.fullName,detailsJson:JSON.stringify({prescriptionId:id}),
    }});
    return true;
  });
  return removed ? NextResponse.json({success:true}) :
    NextResponse.json({error:"نسخه جاری تغییر کرده است."},{status:409});
}
