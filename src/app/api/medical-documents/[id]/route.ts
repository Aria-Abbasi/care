import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  cleanPreservedText,
  MEDICAL_DOC_DETAIL_INCLUDE,
  MedicalDocumentValidationError,
  parseMedicalDate,
  parseOptionalBoolParam,
  requireMedicalDocUser,
  serializeDocument,
  VALID_MEDICAL_DOC_STATUSES,
  validateExternalUrl,
  type MedicalDocumentStatus,
} from "@/lib/medicalDocuments";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, false);
  if (error) return error;

  const { id } = await context.params;
  const presentation =
    parseOptionalBoolParam(request.nextUrl.searchParams.get("presentation")) === true;

  const doc = await prisma.medicalDocument.findUnique({
    where: { id },
    include: MEDICAL_DOC_DETAIL_INCLUDE,
  });

  if (!doc) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }
  if (doc.deletedAt !== null && user.role !== "ADMIN") {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  return NextResponse.json({
    document: serializeDocument(doc, user.role, presentation),
  });
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  const existing = await prisma.medicalDocument.findUnique({
    where: { id },
    include: { bodyParts: { select: { bodyPartId: true } } },
  });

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
    const updateData: Record<string, unknown> = {
      updatedById: user.id,
    };
    const diff: Record<string, { from: unknown; to: unknown }> = {};

    const recordDiff = (field: string, fromVal: unknown, toVal: unknown) => {
      const f = fromVal instanceof Date ? fromVal.toISOString() : fromVal;
      const t = toVal instanceof Date ? toVal.toISOString() : toVal;
      if (JSON.stringify(f) !== JSON.stringify(t)) {
        diff[field] = { from: f, to: t };
      }
    };

    if ("documentDate" in body) {
      const nextDate = parseMedicalDate(
        body.documentDate as string | Date | null | undefined,
        false
      );
      if (!nextDate) {
        throw new MedicalDocumentValidationError("تاریخ سند الزامی است.", 400);
      }
      recordDiff("documentDate", existing.documentDate, nextDate);
      updateData.documentDate = nextDate;
    }

    let nextStatus = existing.status as MedicalDocumentStatus;
    if ("status" in body && body.status !== undefined) {
      const raw =
        typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
      if (!VALID_MEDICAL_DOC_STATUSES.includes(raw as MedicalDocumentStatus)) {
        throw new MedicalDocumentValidationError("وضعیت سند نامعتبر است.", 400);
      }
      nextStatus = raw as MedicalDocumentStatus;
      recordDiff("status", existing.status, nextStatus);
      updateData.status = nextStatus;
      if (nextStatus === "ARCHIVED" && existing.status !== "ARCHIVED") {
        updateData.archivedAt = new Date();
        updateData.archivedById = user.id;
      } else if (nextStatus !== "ARCHIVED" && existing.status === "ARCHIVED") {
        updateData.archivedAt = null;
        updateData.archivedById = null;
      }
    }

    if ("documentTypeId" in body) {
      const nextTypeId =
        typeof body.documentTypeId === "string" ? body.documentTypeId.trim() : "";
      if (!nextTypeId) {
        throw new MedicalDocumentValidationError("نوع سند الزامی است.", 400);
      }
      const docType = await prisma.medicalDocumentType.findUnique({
        where: { id: nextTypeId },
      });
      if (!docType) {
        throw new MedicalDocumentValidationError("نوع سند انتخاب‌شده یافت نشد.", 400);
      }
      recordDiff("documentTypeId", existing.documentTypeId, nextTypeId);
      updateData.documentTypeId = nextTypeId;
    }

    if ("doctorId" in body) {
      const nextDoctorId =
        typeof body.doctorId === "string" && body.doctorId.trim()
          ? body.doctorId.trim()
          : null;
      if (nextDoctorId) {
        const doc = await prisma.doctor.findUnique({ where: { id: nextDoctorId } });
        if (!doc) {
          throw new MedicalDocumentValidationError("پزشک انتخاب‌شده یافت نشد.", 400);
        }
      }
      recordDiff("doctorId", existing.doctorId, nextDoctorId);
      updateData.doctorId = nextDoctorId;
    }

    if ("medicalCenterId" in body) {
      const nextCenterId =
        typeof body.medicalCenterId === "string" && body.medicalCenterId.trim()
          ? body.medicalCenterId.trim()
          : null;
      if (nextCenterId) {
        const center = await prisma.medicalCenter.findUnique({
          where: { id: nextCenterId },
        });
        if (!center) {
          throw new MedicalDocumentValidationError("مرکز درمانی انتخاب‌شده یافت نشد.", 400);
        }
      }
      recordDiff("medicalCenterId", existing.medicalCenterId, nextCenterId);
      updateData.medicalCenterId = nextCenterId;
    }

    if ("description" in body) {
      const nextDesc = cleanOptionalString(body.description, 20000);
      recordDiff("description", existing.description, nextDesc);
      updateData.description = nextDesc;
    }

    if ("extractedText" in body) {
      const nextText = cleanPreservedText(body.extractedText, 100000);
      recordDiff("extractedText", existing.extractedText, nextText);
      updateData.extractedText = nextText;
    }

    if ("internalNotes" in body) {
      const nextNotes = cleanOptionalString(body.internalNotes, 20000);
      recordDiff("internalNotes", existing.internalNotes, nextNotes);
      updateData.internalNotes = nextNotes;
    }

    if ("physicalLocation" in body) {
      const nextLoc = cleanOptionalString(body.physicalLocation, 500);
      recordDiff("physicalLocation", existing.physicalLocation, nextLoc);
      updateData.physicalLocation = nextLoc;
    }

    if ("deliveredToDoctorAt" in body) {
      const nextDel = parseMedicalDate(
        body.deliveredToDoctorAt as string | Date | null | undefined,
        false
      );
      recordDiff("deliveredToDoctorAt", existing.deliveredToDoctorAt, nextDel);
      updateData.deliveredToDoctorAt = nextDel;
    }

    if ("returnedFromDoctorAt" in body) {
      const nextRet = parseMedicalDate(
        body.returnedFromDoctorAt as string | Date | null | undefined,
        false
      );
      recordDiff("returnedFromDoctorAt", existing.returnedFromDoctorAt, nextRet);
      updateData.returnedFromDoctorAt = nextRet;
    }

    if ("isPinned" in body) {
      const nextPinned = Boolean(body.isPinned);
      recordDiff("isPinned", existing.isPinned, nextPinned);
      updateData.isPinned = nextPinned;
    }

    if ("externalUrl" in body) {
      const nextUrl = validateExternalUrl(body.externalUrl as string | null | undefined);
      recordDiff("externalUrl", existing.externalUrl, nextUrl);
      updateData.externalUrl = nextUrl;
    }

    if ("hasCd" in body) {
      const val = Boolean(body.hasCd);
      recordDiff("hasCd", existing.hasCd, val);
      updateData.hasCd = val;
    }

    if ("hasFilm" in body) {
      const val = Boolean(body.hasFilm);
      recordDiff("hasFilm", existing.hasFilm, val);
      updateData.hasFilm = val;
    }

    if ("hasPrintedReport" in body) {
      const val = Boolean(body.hasPrintedReport);
      recordDiff("hasPrintedReport", existing.hasPrintedReport, val);
      updateData.hasPrintedReport = val;
    }

    if ("physicalMaterialsNote" in body) {
      const val = cleanOptionalString(body.physicalMaterialsNote, 2000);
      recordDiff("physicalMaterialsNote", existing.physicalMaterialsNote, val);
      updateData.physicalMaterialsNote = val;
    }

    let nextBodyPartIds: string[] | null = null;
    if ("bodyPartIds" in body) {
      if (!Array.isArray(body.bodyPartIds)) {
        throw new MedicalDocumentValidationError("لیست اندام‌ها باید آرایه باشد.", 400);
      }
      nextBodyPartIds = Array.from(
        new Set(
          body.bodyPartIds
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim())
        )
      );
      if (nextBodyPartIds.length > 0) {
        const found = await prisma.bodyPart.findMany({
          where: { id: { in: nextBodyPartIds } },
          select: { id: true },
        });
        if (found.length !== nextBodyPartIds.length) {
          throw new MedicalDocumentValidationError("یک یا چند اندام انتخاب‌شده معتبر نیستند.", 400);
        }
      }
      const prevIds = existing.bodyParts.map((b) => b.bodyPartId).sort();
      const sortedNext = [...nextBodyPartIds].sort();
      recordDiff("bodyPartIds", prevIds, sortedNext);
    }

    const reason = cleanOptionalString(body.reason, 500);
    const diffKeys = Object.keys(diff);

    let action = "UPDATED";
    if (diff.status) {
      action = nextStatus === "ARCHIVED" ? "ARCHIVED" : "STATUS_CHANGED";
    } else if (diffKeys.length === 1 && diffKeys[0] === "isPinned") {
      action = "PIN_CHANGED";
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (nextBodyPartIds !== null) {
        await tx.medicalDocumentBodyPart.deleteMany({ where: { documentId: id } });
        if (nextBodyPartIds.length > 0) {
          await tx.medicalDocumentBodyPart.createMany({
            data: nextBodyPartIds.map((bodyPartId) => ({
              documentId: id,
              bodyPartId,
            })),
          });
        }
      }

      const doc = await tx.medicalDocument.update({
        where: { id },
        data: {
          ...updateData,
          history: {
            create: {
              action,
              actorId: user.id,
              fromStatus: diff.status ? existing.status : null,
              toStatus: diff.status ? nextStatus : null,
              reason,
              diffJson: diffKeys.length > 0 ? JSON.stringify(diff) : null,
            },
          },
        },
        include: MEDICAL_DOC_DETAIL_INCLUDE,
      });

      return doc;
    });

    return NextResponse.json({ document: serializeDocument(updated, user.role) });
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PATCH /api/medical-documents/[id] error:", err);
    return NextResponse.json({ error: "خطا در ویرایش سند پزشکی." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "ثبت علت حذف سند الزامی است." },
      { status: 400 }
    );
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 2 || reason.length > 500) {
    return NextResponse.json(
      { error: "علت حذف باید بین ۲ تا ۵۰۰ کاراکتر باشد." },
      { status: 400 }
    );
  }

  const existing = await prisma.medicalDocument.findUnique({ where: { id } });
  if (!existing || existing.deletedAt !== null) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  await prisma.$transaction(async (tx) => {
    await tx.medicalDocument.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        deletedById: user.id,
        deleteReason: reason,
        updatedById: user.id,
      },
    });
    await tx.medicalDocumentHistory.create({
      data: {
        documentId: id,
        action: "SOFT_DELETED",
        actorId: user.id,
        fromStatus: existing.status,
        reason,
      },
    });
  });

  return NextResponse.json({ ok: true, id });
}
