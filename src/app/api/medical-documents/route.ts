import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  cleanPreservedText,
  ensureInitialMedicalReferences,
  generateNextRegistrationNumber,
  matchesNormalizedSearch,
  MEDICAL_DOC_DETAIL_INCLUDE,
  MEDICAL_DOC_INCLUDE,
  MedicalDocumentValidationError,
  normalizeMedicalSearch,
  parseMedicalDate,
  parseOptionalBoolParam,
  parseTehranBoundaryDate,
  requireMedicalDocUser,
  serializeDocument,
  VALID_MEDICAL_DOC_STATUSES,
  validateExternalUrl,
  withSqliteRetry,
  type MedicalDocumentStatus,
} from "@/lib/medicalDocuments";

function splitCsv(val: string | null): string[] {
  if (!val) return [];
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function GET(request: NextRequest) {
  const { user, error } = await requireMedicalDocUser(request, false);
  if (error) return error;

  const sp = request.nextUrl.searchParams;
  const deletedFlag = parseOptionalBoolParam(sp.get("deleted"));
  if (deletedFlag === true && user.role !== "ADMIN") {
    return NextResponse.json(
      { error: "فقط مدیر اجازه مشاهده سطل زباله اسناد پزشکی را دارد." },
      { status: 403 }
    );
  }

  const showDeleted = deletedFlag === true;
  const presentation = parseOptionalBoolParam(sp.get("presentation")) === true;

  const q = sp.get("q")?.trim() || "";
  const regNo = sp.get("regNo")?.trim() || "";

  const docDateFrom = parseTehranBoundaryDate(sp.get("docDateFrom"), "start");
  const docDateTo = parseTehranBoundaryDate(sp.get("docDateTo"), "end");
  const createdFrom = parseTehranBoundaryDate(sp.get("createdFrom"), "start");
  const createdTo = parseTehranBoundaryDate(sp.get("createdTo"), "end");
  const updatedFrom = parseTehranBoundaryDate(sp.get("updatedFrom"), "start");
  const updatedTo = parseTehranBoundaryDate(sp.get("updatedTo"), "end");

  const typeIds = splitCsv(sp.get("typeId") || sp.get("documentTypeId"));
  const doctorIds = splitCsv(sp.get("doctorId"));
  const centerIds = splitCsv(sp.get("centerId") || sp.get("medicalCenterId"));
  const bodyPartIds = splitCsv(sp.get("bodyPartIds") || sp.get("bodyPartId"));
  const bodyPartMode = sp.get("bodyPartMode") === "all" ? "all" : "any";
  const statuses = splitCsv(sp.get("status")).filter((s) => s !== "ALL");

  const hasCd = parseOptionalBoolParam(sp.get("hasCd"));
  const hasFilm = parseOptionalBoolParam(sp.get("hasFilm"));
  const hasPrintedReport = parseOptionalBoolParam(sp.get("hasPrintedReport"));
  const hasAttachments = parseOptionalBoolParam(sp.get("hasAttachments"));
  const hasExternalUrl = parseOptionalBoolParam(sp.get("hasExternalUrl"));
  const hasTranslation = parseOptionalBoolParam(sp.get("hasTranslation"));
  const pinned = parseOptionalBoolParam(sp.get("pinned") ?? sp.get("isPinned"));

  const sort = sp.get("sort") || "newest";
  const pinnedFirstParam = parseOptionalBoolParam(sp.get("pinnedFirst"));
  const pinnedFirst = showDeleted ? false : pinnedFirstParam !== false;

  const page = Math.max(1, Number.parseInt(sp.get("page") || "1", 10) || 1);
  const pageSize = Math.min(
    100,
    Math.max(1, Number.parseInt(sp.get("pageSize") || sp.get("limit") || "20", 10) || 20)
  );

  const where: Prisma.MedicalDocumentWhereInput = {
    deletedAt: showDeleted ? { not: null } : null,
  };

  if (docDateFrom || docDateTo) {
    where.documentDate = {
      ...(docDateFrom ? { gte: docDateFrom } : {}),
      ...(docDateTo ? { lte: docDateTo } : {}),
    };
  }
  if (createdFrom || createdTo) {
    where.createdAt = {
      ...(createdFrom ? { gte: createdFrom } : {}),
      ...(createdTo ? { lte: createdTo } : {}),
    };
  }
  if (updatedFrom || updatedTo) {
    where.updatedAt = {
      ...(updatedFrom ? { gte: updatedFrom } : {}),
      ...(updatedTo ? { lte: updatedTo } : {}),
    };
  }
  if (typeIds.length > 0) {
    where.documentTypeId = { in: typeIds };
  }
  if (doctorIds.length > 0) {
    if (doctorIds.length === 1 && doctorIds[0] === "none") {
      where.doctorId = null;
    } else {
      where.doctorId = { in: doctorIds };
    }
  }
  if (centerIds.length > 0) {
    if (centerIds.length === 1 && centerIds[0] === "none") {
      where.medicalCenterId = null;
    } else {
      where.medicalCenterId = { in: centerIds };
    }
  }
  if (statuses.length > 0) {
    where.status = { in: statuses };
  }
  if (hasCd !== null) where.hasCd = hasCd;
  if (hasFilm !== null) where.hasFilm = hasFilm;
  if (hasPrintedReport !== null) where.hasPrintedReport = hasPrintedReport;
  if (pinned !== null) where.isPinned = pinned;

  if (bodyPartIds.length > 0) {
    if (bodyPartMode === "all") {
      where.AND = bodyPartIds.map((bpId) => ({
        bodyParts: { some: { bodyPartId: bpId } },
      }));
    } else {
      where.bodyParts = { some: { bodyPartId: { in: bodyPartIds } } };
    }
  }

  const [candidates, allActiveForStats, trashCount] = await Promise.all([
    prisma.medicalDocument.findMany({
      where,
      include: MEDICAL_DOC_INCLUDE,
    }),
    prisma.medicalDocument.findMany({
      where: { deletedAt: null },
      select: {
        status: true,
        isPinned: true,
        extractedText: true,
        _count: { select: { attachments: { where: { deletedAt: null } } } },
      },
    }),
    user.role === "ADMIN"
      ? prisma.medicalDocument.count({ where: { deletedAt: { not: null } } })
      : Promise.resolve(0),
  ]);

  const normRegNo = normalizeMedicalSearch(regNo);
  const canSearchInternal = user.role === "ADMIN" && !presentation;

  let filtered = candidates.filter((doc) => {
    if (hasAttachments !== null) {
      const has = doc.attachments.length > 0;
      if (has !== hasAttachments) return false;
    }
    if (hasExternalUrl !== null) {
      const has = Boolean(doc.externalUrl && doc.externalUrl.trim());
      if (has !== hasExternalUrl) return false;
    }
    if (hasTranslation !== null) {
      const has = Boolean(doc.extractedText && doc.extractedText.trim());
      if (has !== hasTranslation) return false;
    }
    if (normRegNo) {
      const docRegNorm = normalizeMedicalSearch(doc.registrationNumber);
      if (!docRegNorm.includes(normRegNo)) return false;
    }
    if (q) {
      const haystack: Array<string | null | undefined> = [
        doc.registrationNumber,
        doc.description,
        doc.extractedText,
        doc.physicalLocation,
        doc.physicalMaterialsNote,
        doc.documentType?.name,
        doc.doctor?.name,
        doc.doctor?.specialty,
        doc.medicalCenter?.name,
        doc.medicalCenter?.city,
        ...doc.bodyParts.map((bp) => bp.bodyPart.name),
        ...doc.attachments.flatMap((a) => [a.originalName, a.caption]),
        ...(canSearchInternal ? [doc.internalNotes] : []),
      ];
      if (!matchesNormalizedSearch(haystack, q)) return false;
    }
    return true;
  });

  const faCompare = (a: string | null | undefined, b: string | null | undefined) =>
    (a || "\uffff").localeCompare(b || "\uffff", "fa");

  filtered = filtered.sort((a, b) => {
    if (showDeleted) {
      return (
        new Date(b.deletedAt || 0).getTime() - new Date(a.deletedAt || 0).getTime()
      );
    }
    if (pinnedFirst && a.isPinned !== b.isPinned) {
      return a.isPinned ? -1 : 1;
    }
    switch (sort) {
      case "oldest":
        return (
          new Date(a.documentDate).getTime() - new Date(b.documentDate).getTime() ||
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      case "regNumber":
        return b.registrationNumber.localeCompare(a.registrationNumber, "en");
      case "regNumberAsc":
        return a.registrationNumber.localeCompare(b.registrationNumber, "en");
      case "updated":
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      case "type":
        return (
          faCompare(a.documentType?.name, b.documentType?.name) ||
          new Date(b.documentDate).getTime() - new Date(a.documentDate).getTime()
        );
      case "doctor":
        return (
          faCompare(a.doctor?.name, b.doctor?.name) ||
          new Date(b.documentDate).getTime() - new Date(a.documentDate).getTime()
        );
      case "center":
        return (
          faCompare(a.medicalCenter?.name, b.medicalCenter?.name) ||
          new Date(b.documentDate).getTime() - new Date(a.documentDate).getTime()
        );
      case "newest":
      default:
        return (
          new Date(b.documentDate).getTime() - new Date(a.documentDate).getTime() ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
    }
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  const pageItems = filtered
    .slice(start, start + pageSize)
    .map((doc) => serializeDocument(doc, user.role, presentation));

  const stats = {
    total: allActiveForStats.length,
    current: allActiveForStats.filter((d) => d.status === "CURRENT").length,
    doctor: allActiveForStats.filter((d) => d.status === "DOCTOR").length,
    archived: allActiveForStats.filter((d) => d.status === "ARCHIVED").length,
    pinned: allActiveForStats.filter((d) => d.isPinned).length,
    withAttachments: allActiveForStats.filter((d) => d._count.attachments > 0).length,
    withTranslation: allActiveForStats.filter((d) => Boolean(d.extractedText?.trim())).length,
    ...(user.role === "ADMIN" ? { trashCount } : {}),
  };

  return NextResponse.json({
    documents: pageItems,
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
    },
    stats,
  });
}

export async function POST(request: NextRequest) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست JSON نامعتبر است." }, { status: 400 });
  }

  try {
    await ensureInitialMedicalReferences();

    const documentTypeId =
      typeof body.documentTypeId === "string" ? body.documentTypeId.trim() : "";
    if (!documentTypeId) {
      throw new MedicalDocumentValidationError("انتخاب نوع سند الزامی است.", 400);
    }

    const docType = await prisma.medicalDocumentType.findUnique({
      where: { id: documentTypeId },
    });
    if (!docType) {
      throw new MedicalDocumentValidationError("نوع سند انتخاب‌شده یافت نشد.", 400);
    }

    const rawStatus =
      typeof body.status === "string" && body.status.trim()
        ? body.status.trim().toUpperCase()
        : "CURRENT";
    if (!VALID_MEDICAL_DOC_STATUSES.includes(rawStatus as MedicalDocumentStatus)) {
      throw new MedicalDocumentValidationError(
        "وضعیت سند نامعتبر است. مقادیر مجاز: CURRENT، DOCTOR، ARCHIVED",
        400
      );
    }
    const status = rawStatus as MedicalDocumentStatus;

    const documentDate = parseMedicalDate(
      body.documentDate as string | Date | null | undefined,
      true
    )!;
    const deliveredToDoctorAt = parseMedicalDate(
      body.deliveredToDoctorAt as string | Date | null | undefined,
      false
    );
    const returnedFromDoctorAt = parseMedicalDate(
      body.returnedFromDoctorAt as string | Date | null | undefined,
      false
    );

    const doctorId =
      typeof body.doctorId === "string" && body.doctorId.trim() ? body.doctorId.trim() : null;
    if (doctorId) {
      const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
      if (!doctor) {
        throw new MedicalDocumentValidationError("پزشک انتخاب‌شده یافت نشد.", 400);
      }
    }

    const medicalCenterId =
      typeof body.medicalCenterId === "string" && body.medicalCenterId.trim()
        ? body.medicalCenterId.trim()
        : null;
    if (medicalCenterId) {
      const center = await prisma.medicalCenter.findUnique({ where: { id: medicalCenterId } });
      if (!center) {
        throw new MedicalDocumentValidationError("مرکز درمانی انتخاب‌شده یافت نشد.", 400);
      }
    }

    const rawBodyPartIds = Array.isArray(body.bodyPartIds) ? body.bodyPartIds : [];
    const bodyPartIds = Array.from(
      new Set(
        rawBodyPartIds
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((x) => x.trim())
      )
    );
    if (bodyPartIds.length > 0) {
      const existingParts = await prisma.bodyPart.findMany({
        where: { id: { in: bodyPartIds } },
        select: { id: true },
      });
      if (existingParts.length !== bodyPartIds.length) {
        throw new MedicalDocumentValidationError("یک یا چند اندام انتخاب‌شده معتبر نیستند.", 400);
      }
    }

    const description = cleanOptionalString(body.description, 20000);
    const extractedText = cleanPreservedText(body.extractedText, 100000);
    const internalNotes = cleanOptionalString(body.internalNotes, 20000);
    const physicalLocation = cleanOptionalString(body.physicalLocation, 500);
    const externalUrl = validateExternalUrl(body.externalUrl as string | null | undefined);
    const physicalMaterialsNote = cleanOptionalString(body.physicalMaterialsNote, 2000);

    const isPinned = Boolean(body.isPinned);
    const hasCd = Boolean(body.hasCd);
    const hasFilm = Boolean(body.hasFilm);
    const hasPrintedReport = Boolean(body.hasPrintedReport);

    const created = await withSqliteRetry(() =>
      prisma.$transaction(async (tx) => {
        const registrationNumber = await generateNextRegistrationNumber(tx);
        const now = new Date();
        const doc = await tx.medicalDocument.create({
          data: {
            registrationNumber,
            documentDate,
            status,
            documentTypeId,
            doctorId,
            medicalCenterId,
            description,
            extractedText,
            internalNotes,
            physicalLocation,
            deliveredToDoctorAt,
            returnedFromDoctorAt,
            isPinned,
            externalUrl,
            hasCd,
            hasFilm,
            hasPrintedReport,
            physicalMaterialsNote,
            createdById: user.id,
            updatedById: user.id,
            archivedAt: status === "ARCHIVED" ? now : null,
            archivedById: status === "ARCHIVED" ? user.id : null,
            ...(bodyPartIds.length > 0
              ? {
                  bodyParts: {
                    create: bodyPartIds.map((bpId) => ({ bodyPartId: bpId })),
                  },
                }
              : {}),
            history: {
              create: {
                action: "CREATED",
                actorId: user.id,
                toStatus: status,
                diffJson: JSON.stringify({
                  registrationNumber,
                  documentTypeId,
                  status,
                  bodyPartIds,
                }),
              },
            },
          },
          include: MEDICAL_DOC_DETAIL_INCLUDE,
        });
        return doc;
      })
    );

    return NextResponse.json(
      { document: serializeDocument(created, user.role) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("POST /api/medical-documents error:", err);
    return NextResponse.json({ error: "خطا در ثبت سند پزشکی." }, { status: 500 });
  }
}
