import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { formatMedName } from "@/lib/medicationCode";
import { toPersianDigits } from "@/lib/jalali";

/**
 * Record a medication purchase/restock directly from the nurse timeline's
 * untimed low-stock purchase task. Increments Medication.stockCount, writes a
 * RESTOCKED MedicationHistory entry, and logs a DONE TaskLog for the timeline.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role !== "NURSE" && user.role !== "ADMIN") {
      return NextResponse.json({ error: "عدم دسترسی" }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }
    const medicationId = typeof body?.medicationId === "string" ? body.medicationId.trim() : "";
    const amount = typeof body.amount === "string" && /^\d+$/.test(body.amount.trim()) ? Number(body.amount) : body.amount;
    const key=request.headers.get("Idempotency-Key");
    if ((key !== null && !/^[a-zA-Z0-9-]{16,80}$/.test(key)) ||
        (body.pharmacy!=null && (typeof body.pharmacy!=="string" || body.pharmacy.length>500)) ||
        (body.notes!=null && (typeof body.notes!=="string" || body.notes.length>5000))) {
      return NextResponse.json({error:"اطلاعات خرید نامعتبر است"},{status:400});
    }
    // The history row survives Undo, so replay cannot recreate a cancelled purchase.
    const purchaseId=key ? "purchase:"+user.id+":"+key : undefined;
    const pharmacy = typeof body?.pharmacy === "string" ? body.pharmacy.trim() : "";
    const notes = typeof body?.notes === "string" ? body.notes.trim() : "";

    if (!medicationId) {
      return NextResponse.json({ error: "شناسه دارو الزامی است" }, { status: 400 });
    }
    if (!Number.isInteger(amount) || amount < 1 || amount > 10000) {
      return NextResponse.json(
        { error: "تعداد خریداری‌شده باید عدد صحیح بین ۱ تا ۱۰۰۰۰ باشد" },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      if (purchaseId) {
        const prior=await tx.medicationHistory.findUnique({where:{id:purchaseId}});
        if (prior) {
          const details=JSON.parse(prior.detailsJson || "{}");
          const taskLog=await tx.taskLog.findUnique({where:{restockHistoryId:purchaseId}});
          if (!taskLog || prior.actionType!=="RESTOCKED" || prior.medicationId!==medicationId ||
              details.amount!==amount || (details.pharmacy??"")!==pharmacy || (details.notes??"")!==notes)
            return {kind:"conflict" as const};
          return {kind:"replay" as const,taskLog,medication:await tx.medication.findUniqueOrThrow({where:{id:medicationId}})};
        }
      }
      // Use an atomic active guard so a concurrent stop cannot race with restock.
      const changed = await tx.medication.updateMany({
        where: { id: medicationId, isActive: true },
        data: { stockCount: { increment: amount } },
      });
      if (changed.count === 0) {
        const existing = await tx.medication.findUnique({
          where: { id: medicationId },
          select: { id: true, nameFa: true, isActive: true },
        });
        if (!existing) {
          return { kind: "not_found" as const };
        }
        return { kind: "inactive" as const, nameFa: existing.nameFa };
      }

      const updated = await tx.medication.findUniqueOrThrow({ where: { id: medicationId } });

      const medLabel = formatMedName(updated);
      const unitLabel = updated.unit || "عدد";
      const descParts = [
        `خرید و شارژ موجودی دارو به میزان ${toPersianDigits(amount)} ${unitLabel} (موجودی جدید: ${toPersianDigits(updated.stockCount)} ${unitLabel})`,
      ];
      if (pharmacy) descParts.push(`داروخانه: ${pharmacy}`);
      if (notes) descParts.push(`یادداشت: ${notes}`);

      const history = await tx.medicationHistory.create({
        data: {
          id: purchaseId,
          medicationId: updated.id,
          medicationName: medLabel,
          actionType: "RESTOCKED",
          description: descParts.join(" - "),
          performedBy: user.fullName || user.username,
          detailsJson: JSON.stringify({
            amount, previousStock: updated.stockCount-amount, newStock: updated.stockCount,
            pharmacy: pharmacy || null,
            notes: notes || null,
            source: "NURSE_PURCHASE_TASK",
          }),
          createdAt: new Date(),
        },
      });

      const taskLog = await tx.taskLog.create({
        data: {
          restockHistoryId: history.id,
          stockDeducted: false,
          taskTitle: `خرید داروی ${medLabel}`,
          nurseId: user.id,
          status: "DONE",
          medicationId: updated.id,
          notes: descParts.join(" — "),
        },
      });

      return { kind: "ok" as const, medication: updated, taskLog };
    });

    if (result.kind === "conflict") return NextResponse.json({error:"این درخواست قبلاً ثبت یا لغو شده است. فهرست را بررسی کنید."},{status:409});
    if (result.kind === "not_found") {
      return NextResponse.json({ error: "دارو یافت نشد" }, { status: 404 });
    }
    if (result.kind === "inactive") {
      return NextResponse.json(
        { error: `امکان ثبت خرید برای داروی متوقف‌شده «${result.nameFa}» از مسیر پرستار وجود ندارد.` },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true, replayed:result.kind==="replay",
      medication: result.medication,
      taskLog: result.taskLog,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2034"].includes(error.code))
      return NextResponse.json({error:"وضعیت خرید تغییر کرده است؛ فهرست را بررسی کنید."},{status:409});
    console.error("Nurse medication restock error:", error);
    return NextResponse.json({ error: "خطا در ثبت خرید و شارژ موجودی دارو" }, { status: 500 });
  }
}
