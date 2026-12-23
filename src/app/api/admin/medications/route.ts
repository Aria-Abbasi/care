import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildMedicationStoppedNarrative } from "@/lib/medicationHistory";
import { formatMedName, nextMedicationCode, normalizeDigits } from "@/lib/medicationCode";

/**
 * Medication master data («ثبت داروی جدید»).
 *
 * This route only introduces / edits a medication in the system and handles purchases (stockDelta).
 * Prescriptions and dose schedules («ثبت فعالیت دارو») live in ./activity/route.ts.
 */

function parseThreshold(raw: unknown) {
  const n = typeof raw === "string" && /^\d+$/.test(normalizeDigits(raw.trim()))
    ? Number(normalizeDigits(raw.trim())) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2147483647 ? n : null;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const cursor = request.nextUrl.searchParams.get("historyCursor");
    const history = await prisma.medicationHistory.findMany({
      where: user.role === "ADMIN" ? {} : { actionType: { in: ["CREATED", "SCHEDULE_CHANGED", "STOPPED", "REACTIVATED"] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      take: 101,
    });
    const page = {
      history: history.slice(0, 100),
      historyCursor: history.length > 100 ? history[99].id : null,
    };
    if (cursor) return NextResponse.json(page);

    const medications = await prisma.medication.findMany({
      include: {
        schedules: {
          where: { isActive: true, archivedAt:null },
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
      const na = parseInt(normalizeDigits(a.boxNumber), 10);
      const nb = parseInt(normalizeDigits(b.boxNumber), 10);
      if (isNaN(na) && isNaN(nb)) return 0;
      if (isNaN(na)) return 1;
      if (isNaN(nb)) return -1;
      return na - nb;
    });

    return NextResponse.json({ medications: medications.map(m => ({
      ...m,
      schedules: m.schedules.filter(s => s.prescriptionId === m.currentPrescriptionId && (s.prescriptionId || !m.prescriptions.length)),
      prescriptions: m.prescriptions.filter(r => r.id === m.currentPrescriptionId),
      archivedPrescriptions: m.prescriptions.filter(r => r.id !== m.currentPrescriptionId),
    })), ...page });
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

    const threshold = parseThreshold(lowStockThreshold);
    if (threshold === null)
      return NextResponse.json({ error: "آستانه باید عدد صحیح صفر یا بیشتر باشد." }, { status: 400 });

    // Allocate the code and write its history together. Retry only rolled-back races.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const created = await prisma.$transaction(async tx => {
          const code = await nextMedicationCode(tx);
          const medication = await tx.medication.create({
            data: {
              nameFa: String(nameFa).trim(),
              nameEn: nameEn || null,
              dosage: dosage || null,
              unit,
              boxNumber: code,
              stockCount: 0, // stock is only added through the purchase form
              lowStockThreshold: threshold,
              timeConstraints: timeConstraints ? String(timeConstraints).trim() : null, // تداخل دارویی
              doctorOrderNotes: doctorOrderNotes ? String(doctorOrderNotes).trim() : null, // توضیحات اختصاصی دارو
              isActive: true,
            },
          });

          const displayName = formatMedName(medication);
          await tx.medicationHistory.create({
            data: {
              medicationId: medication.id,
              medicationName: displayName,
              actionType: "CREATED",
              description: `داروی ${displayName} به سیستم معرفی شد.`,
              performedBy: user.fullName || "سرپرست پرونده",
              createdAt: new Date(),
            },
          });
          return medication;
        });
        return NextResponse.json({ success: true, medication: created });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) ||
            !["P2002", "P2034"].includes(error.code)) throw error;
      }
    }
    return NextResponse.json({ error: "تداخل در ثبت دارو. دوباره تلاش کنید." }, { status: 409 });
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

    const threshold = data.lowStockThreshold === undefined ? undefined : parseThreshold(data.lowStockThreshold);
    if (threshold === null)
      return NextResponse.json({ error: "آستانه باید عدد صحیح صفر یا بیشتر باشد." }, { status: 400 });
    if (data.discontinuedAt != null && (typeof data.discontinuedAt !== "string" || !Number.isFinite(Date.parse(data.discontinuedAt))))
      return NextResponse.json({ error: "تاریخ توقف نامعتبر است." }, { status: 400 });

    // Purchase / restock or explicit inventory adjustment (فرم خرید یا اصلاح موجودی دارو)
    if (stockDelta !== undefined) {
      if (
        stockDelta === null ||
        stockDelta === "" ||
        typeof stockDelta === "boolean"
      ) {
        return NextResponse.json(
          { error: "مقدار تغییر موجودی باید عدد صحیح و غیر صفر باشد" },
          { status: 400 }
        );
      }
      const deltaNum = Number(stockDelta);
      if (!Number.isSafeInteger(deltaNum) || deltaNum === 0) {
        return NextResponse.json(
          { error: "مقدار تغییر موجودی باید عدد صحیح و غیر صفر باشد" },
          { status: 400 }
        );
      }

      const rawDetails = body.restockDetails;
      if (
        rawDetails !== undefined &&
        rawDetails !== null &&
        (typeof rawDetails !== "object" || Array.isArray(rawDetails))
      ) {
        return NextResponse.json(
          { error: "جزئیات تغییر موجودی نامعتبر است" },
          { status: 400 }
        );
      }
      const details = (rawDetails && typeof rawDetails === "object" ? rawDetails : {}) as Record<string, unknown>;

      if (details.amount !== undefined && details.amount !== null && details.amount !== "") {
        if (typeof details.amount === "boolean") {
          return NextResponse.json(
            { error: "مقدار details.amount باید عدد صحیح و مطابق با stockDelta باشد" },
            { status: 400 }
          );
        }
        const detailsAmount = Number(details.amount);
        if (!Number.isSafeInteger(detailsAmount) || detailsAmount !== deltaNum) {
          return NextResponse.json(
            {
              error: `تناقض در مقدار تغییر موجودی: stockDelta (${deltaNum}) با details.amount (${String(
                details.amount
              )}) مطابقت ندارد`,
            },
            { status: 400 }
          );
        }
      }

      const rawActionType = body.actionType ?? body.inventoryAction;
      if (
        rawActionType !== undefined &&
        rawActionType !== null &&
        rawActionType !== "RESTOCKED" &&
        rawActionType !== "STOCK_ADJUSTED"
      ) {
        return NextResponse.json(
          { error: "نوع عملیات موجودی نامعتبر است" },
          { status: 400 }
        );
      }

      const actionType: "RESTOCKED" | "STOCK_ADJUSTED" =
        rawActionType === "RESTOCKED" || rawActionType === "STOCK_ADJUSTED"
          ? rawActionType
          : deltaNum < 0
          ? "STOCK_ADJUSTED"
          : "RESTOCKED";

      if (actionType === "RESTOCKED" && deltaNum < 0) {
        return NextResponse.json(
          { error: "ثبت خرید دارو فقط برای مقدار مثبت مجاز است. برای کاهش موجودی از اصلاح موجودی استفاده کنید." },
          { status: 400 }
        );
      }

      const isAdjustment = actionType === "STOCK_ADJUSTED";
      const descParts = [
        isAdjustment
          ? deltaNum < 0
            ? `کاهش/اصلاح موجودی دارو به میزان ${Math.abs(deltaNum)} عدد`
            : `افزایش/اصلاح موجودی دارو به میزان ${deltaNum} عدد`
          : `خرید و شارژ موجودی دارو به میزان ${deltaNum} عدد`,
      ];
      if (details.doctorName) descParts.push(`پزشک: ${details.doctorName}`);
      if (details.pharmacy) descParts.push(`داروخانه: ${details.pharmacy}`);
      if (details.date) descParts.push(`تاریخ: ${details.date}`);
      if (details.notes) descParts.push(`یادداشت: ${details.notes}`);

      // Any stock change must be auditable, and stock may never go negative.
      // Purchases (RESTOCKED) require an active medication; inventory corrections
      // (STOCK_ADJUSTED) are allowed for admins on both active and inactive medications.
      const result = await prisma.$transaction(async (tx) => {
        const current = await tx.medication.findUnique({ where: { id } });
        if (!current) {
          return { kind: "not_found" as const };
        }
        if (actionType === "RESTOCKED" && !current.isActive) {
          return { kind: "inactive_purchase" as const, nameFa: current.nameFa };
        }
        const expectedNext = current.stockCount + deltaNum;
        if (!Number.isSafeInteger(expectedNext)) {
          return { kind: "invalid_range" as const };
        }
        if (expectedNext < 0) {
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
        } else if (actionType === "RESTOCKED") {
          // Guarded write: a concurrent stop cannot race with an admin purchase.
          const changed = await tx.medication.updateMany({
            where: { id, isActive: true },
            data: { stockCount: { increment: deltaNum } },
          });
          if (changed.count === 0) {
            return { kind: "inactive_purchase" as const, nameFa: current.nameFa };
          }
        } else {
          const changed = await tx.medication.updateMany({
            where: { id },
            data: { stockCount: { increment: deltaNum } },
          });
          if (changed.count === 0) {
            return { kind: "not_found" as const };
          }
        }

        const updated = await tx.medication.findUniqueOrThrow({ where: { id } });

        await tx.medicationHistory.create({
          data: {
            medicationId: updated.id,
            medicationName: formatMedName(updated),
            actionType,
            description: descParts.join(" - "),
            doctorName: details.doctorName ? String(details.doctorName).trim() : null,
            performedBy: user.fullName || "سرپرست پرونده",
            detailsJson: JSON.stringify({
              ...details,
              amount: deltaNum,
              previousStock: current.stockCount,
              newStock: updated.stockCount,
              ...(isAdjustment ? { source: "ADMIN_ADJUSTMENT" } : {}),
            }),
            createdAt: new Date(),
          },
        });

        return { kind: "ok" as const, medication: updated, actionType };
      });

      if (result.kind === "not_found") {
        return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
      }
      if (result.kind === "inactive_purchase") {
        return NextResponse.json(
          {
            error: `امکان ثبت خرید برای داروی متوقف‌شده «${result.nameFa}» وجود ندارد. ابتدا دارو را مجدداً فعال کنید یا از اصلاح موجودی استفاده کنید.`,
          },
          { status: 409 }
        );
      }
      if (result.kind === "invalid_range") {
        return NextResponse.json({ error: "مقدار موجودی نهایی خارج از محدوده مجاز است" }, { status: 400 });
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

      return NextResponse.json({
        success: true,
        medication: result.medication,
        actionType: result.actionType,
      });
    }

    // Master data update and (when deactivating) the cascade stop of schedules and
    // prescriptions commit atomically, so a medication is never left half-stopped.
    const txResult = await prisma.$transaction(async (tx) => {
      const existing = await tx.medication.findUnique({ where: { id } });
      if (!existing) {
        return { kind: "not_found" as const };
      }

      // Direct isActive=true update must not bypass the canonical reactivation workflow.
      if (data.isActive === true && !existing.isActive) {
        return { kind: "use_reactivate" as const };
      }

      // Legacy rows without a code get one the first time they are edited
      const code = existing.boxNumber?.trim() ? undefined : await nextMedicationCode(tx);

      const commonData = {
        nameFa: data.nameFa !== undefined ? String(data.nameFa).trim() : undefined,
        nameEn: data.nameEn,
        dosage: data.dosage,
        unit: data.unit,
        boxNumber: code,
        lowStockThreshold: threshold,
        timeConstraints: data.timeConstraints !== undefined ? data.timeConstraints || null : undefined,
        doctorOrderNotes: data.doctorOrderNotes !== undefined ? data.doctorOrderNotes || null : undefined,
        discontinuedReason: data.discontinuedReason,
        discontinuedBy: data.discontinuedBy,
        discontinuedAt: data.discontinuedAt ? new Date(data.discontinuedAt) : undefined,
      };

      let med;
      if (data.isActive === false) {
        const stopReason =
          data.discontinuedReason || existing.discontinuedReason || "توقف دارو";
        const stopActor =
          data.discontinuedBy || existing.discontinuedBy || user.fullName || "سرپرست پرونده";

        // Atomic active -> stopped guard so concurrent requests cannot emit duplicate STOPPED history.
        const stopped = await tx.medication.updateMany({
          where: { id, isActive: true },
          data: {
            ...commonData,
            isActive: false,
            discontinuedReason: stopReason,
            discontinuedBy: stopActor,
            discontinuedAt: data.discontinuedAt ? new Date(data.discontinuedAt) : new Date(),
          },
        });

        if (stopped.count === 1) {
          med = await tx.medication.findUniqueOrThrow({ where: { id } });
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
              endedAt: med.discontinuedAt,
              endedReason: stopReason,
            },
          });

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
                stopDate: med.discontinuedAt,
              }),
              createdAt: new Date(),
            },
          });
        } else {
          // Already stopped: update master metadata without writing a duplicate STOPPED event.
          med = await tx.medication.update({
            where: { id },
            data: commonData,
          });
        }
      } else {
        med = await tx.medication.update({
          where: { id },
          data: commonData,
        });
      }

      // Keep the code-first title of auto-titled schedules in sync when the name changes
      if (med.nameFa !== existing.nameFa || code) {
        const oldTitle = formatMedName(existing);
        const newTitle = formatMedName(med);
        await tx.schedule.updateMany({
          where: { medicationId: id, isActive:true, archivedAt:null, title: { in: [oldTitle, existing.nameFa] } },
          data: { title: newTitle },
        });
      }

      return { kind: "ok" as const, medication: med };
    });

    if (txResult.kind === "not_found") {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }
    if (txResult.kind === "use_reactivate") {
      return NextResponse.json(
        {
          error:
            "برای فعال‌سازی مجدد دارو باید از مسیر رسمی فعال‌سازی مجدد (/api/admin/medications/reactivate) استفاده کنید.",
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ success: true, medication: txResult.medication });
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

    const result = await prisma.$transaction(async (tx) => {
      const stopDate = new Date();
      const stopped = await tx.medication.updateMany({
        where: { id, isActive: true },
        data: {
          isActive: false, currentPrescriptionId:null,
          discontinuedAt: stopDate,
          discontinuedReason: reason,
          discontinuedBy: user.fullName,
        },
      });

      if (stopped.count === 0) {
        const current = await tx.medication.findUnique({
          where: { id },
          select: { id: true, nameFa: true, isActive: true },
        });
        if (!current) return { kind: "not_found" as const };
        return { kind: "already_stopped" as const, nameFa: current.nameFa };
      }

      const med = await tx.medication.findUniqueOrThrow({ where: { id } });

      // Deactivate its schedules and prescriptions. Capture the active schedule
      // IDs first so the STOPPED event can carry them for a precise reactivation.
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
        data: { isActive: false, endedAt: stopDate, endedReason: reason },
      });

      const displayName = formatMedName(med);
      await tx.medicationHistory.create({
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
          createdAt: stopDate,
        },
      });

      return { kind: "ok" as const };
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

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete medication error:", error);
    return NextResponse.json({ error: "Failed to delete medication" }, { status: 500 });
  }
}
