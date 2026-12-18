import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  MEDICAL_DOC_DETAIL_INCLUDE,
  MedicalDocumentValidationError,
  parseMedicalDate,
  requireMedicalDocUser,
  serializeDocument,
  VALID_MEDICAL_DOC_STATUSES,
  type MedicalDocumentStatus,
} from "@/lib/medicalDocuments";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  const existing = await prisma.medicalDocument.findUnique({ where: { id } });
  if (!existing || existing.deletedAt !== null) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست JSON نامعتبر است." }, { status: 400 });
  }

  try {
    const rawStatus =
      typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
    if (!VALID_MEDICAL_DOC_STATUSES.includes(rawStatus as MedicalDocumentStatus)) {
      throw new MedicalDocumentValidationError(
        "وضعیت نامعتبر است. مقادیر مجاز: CURRENT، DOCTOR، ARCHIVED",
        400
      );
    }
    const nextStatus = rawStatus as MedicalDocumentStatus;
    const reason = cleanOptionalString(body.reason, 500);

    const updateData: Record<string, unknown> = {
      status: nextStatus,
      updatedById: user.id,
    };

    const diff: Record<string, { from: unknown; to: unknown }> = {
      status: { from: existing.status, to: nextStatus },
    };

    if ("deliveredToDoctorAt" in body) {
      const nextDel = parseMedicalDate(
        body.deliveredToDoctorAt as string | Date | null | undefined,
        false
      );
      updateData.deliveredToDoctorAt = nextDel;
      diff.deliveredToDoctorAt = {
        from: existing.deliveredToDoctorAt?.toISOString() ?? null,
        to: nextDel?.toISOString() ?? null,
      };
    }

    if ("returnedFromDoctorAt" in body) {
      const nextRet = parseMedicalDate(
        body.returnedFromDoctorAt as string | Date | null | undefined,
        false
      );
      updateData.returnedFromDoctorAt = nextRet;
      diff.returnedFromDoctorAt = {
        from: existing.returnedFromDoctorAt?.toISOString() ?? null,
        to: nextRet?.toISOString() ?? null,
      };
    }

    if (nextStatus === "ARCHIVED") {
      updateData.archivedAt = new Date();
      updateData.archivedById = user.id;
    } else if (existing.status === "ARCHIVED") {
      updateData.archivedAt = null;
      updateData.archivedById = null;
    }

    const action = nextStatus === "ARCHIVED" ? "ARCHIVED" : "STATUS_CHANGED";

    const updated = await prisma.medicalDocument.update({
      where: { id },
      data: {
        ...updateData,
        history: {
          create: {
            action,
            actorId: user.id,
            fromStatus: existing.status,
            toStatus: nextStatus,
            reason,
            diffJson: JSON.stringify(diff),
          },
        },
      },
      include: MEDICAL_DOC_DETAIL_INCLUDE,
    });

    return NextResponse.json({ document: serializeDocument(updated, user.role) });
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PATCH /api/medical-documents/[id]/status error:", err);
    return NextResponse.json({ error: "خطا در تغییر وضعیت سند پزشکی." }, { status: 500 });
  }
}
