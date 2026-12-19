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

  if (hasAttachments !== null) {
    where.attachments = hasAttachments ? { some: { deletedAt: null } } : { none: { deletedAt: null } };
  }

  const normRegNo = normalizeMedicalSearch(regNo);
  const canSearchInternal = user.role === "ADMIN" && !presentation;
  const localizedSort = !showDeleted && ["type", "doctor", "center", "regNumber", "regNumberAsc"].includes(sort);
  const orderBy: Prisma.MedicalDocumentOrderByWithRelationInput[] = [];
  if (showDeleted) orderBy.push({ deletedAt: "desc" });
  else {
    if (pinnedFirst) orderBy.push({ isPinned: "desc" });
    if (sort === "updated") orderBy.push({ updatedAt: "desc" });
    else if (sort === "oldest") orderBy.push({ documentDate: "asc" }, { createdAt: "asc" });
    else orderBy.push({ documentDate: "desc" }, { createdAt: "desc" });
  }
  orderBy.push({ id: "asc" });
  const start = (page - 1) * pageSize;
  const pageIds: string[] = [];
  let total = 0;

  // Normal browsing uses SQL pagination. Persian normalization, locale-aware
  // ordering and legacy whitespace-only values require application logic.
  if (!q && !normRegNo && !localizedSort && hasExternalUrl === null && hasTranslation === null) {
    total = await prisma.medicalDocument.count({ where });
    if (start < total) {
      const rows = await prisma.medicalDocument.findMany({
        where, orderBy, skip: start, take: pageSize, select: { id: true },
      });
      pageIds.push(...rows.map(row => row.id));
    }
  } else {
    const keys: { id: string; pinned: boolean; name: string }[] = [];
    const batchSize = 100;
    let cursor: string | undefined;
    const searching = Boolean(q);
    const partNames = new Map(searching
      ? (await prisma.bodyPart.findMany({ select: { id: true, name: true } })).map(part => [part.id, part.name])
      : []);
    while (true) {
      const rows = await prisma.medicalDocument.findMany({
        where, orderBy, take: batchSize,
        ...(cursor ? { cursor: { id: cursor as string }, skip: 1 } : {}),
        select: {
          id: true, isPinned: true, registrationNumber: true,
          externalUrl: hasExternalUrl !== null,
          extractedText: searching || hasTranslation !== null,
          description: searching, physicalLocation: searching, physicalMaterialsNote: searching,
          internalNotes: searching && canSearchInternal,
          documentType: (searching || sort === "type") && { select: { name: true } },
          doctor: (searching || sort === "doctor") && { select: { name: true, specialty: true } },
          medicalCenter: (searching || sort === "center") && { select: { name: true, city: true } },
          bodyParts: searching && { select: { bodyPartId: true } },
          attachments: searching && {
            where: { deletedAt: null },
            orderBy: MEDICAL_DOC_INCLUDE.attachments.orderBy,
            select: { originalName: true, caption: true },
          },
        },
      });
      for (const doc of rows) {
        if (hasExternalUrl !== null && Boolean(doc.externalUrl?.trim()) !== hasExternalUrl) continue;
        if (hasTranslation !== null && Boolean(doc.extractedText?.trim()) !== hasTranslation) continue;
        if (normRegNo && !normalizeMedicalSearch(doc.registrationNumber).includes(normRegNo)) continue;
        if (q && !matchesNormalizedSearch([
          doc.registrationNumber, doc.description, doc.extractedText, doc.physicalLocation,
          doc.physicalMaterialsNote, doc.documentType?.name, doc.doctor?.name, doc.doctor?.specialty,
          doc.medicalCenter?.name, doc.medicalCenter?.city,
          ...doc.bodyParts.map(bp => partNames.get(bp.bodyPartId)),
          ...doc.attachments.flatMap(a => [a.originalName, a.caption]),
          ...(canSearchInternal ? [doc.internalNotes] : []),
        ], q)) continue;
        if (localizedSort) {
          const name = sort === "type" ? doc.documentType?.name : sort === "doctor" ? doc.doctor?.name
            : sort === "center" ? doc.medicalCenter?.name : doc.registrationNumber;
          keys.push({ id: doc.id, pinned: doc.isPinned, name: name || "\uffff" });
        } else if (total >= start && pageIds.length < pageSize) pageIds.push(doc.id);
        total++;
      }
      if (rows.length < batchSize) break;
      cursor = rows[rows.length - 1].id;
    }
    if (localizedSort) {
      // Stable sort preserves the database date/id order for tied names.
      const collator = new Intl.Collator(sort.startsWith("regNumber") ? "en" : "fa");
      keys.sort((a, b) => {
        if (pinnedFirst && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return collator.compare(a.name, b.name) * (sort === "regNumber" ? -1 : 1);
      });
      pageIds.push(...keys.slice(start, start + pageSize).map(k => k.id));
    }
  }

  // Recheck visibility when hydrating a page, including concurrent soft deletes.
  // Match JS String.trim for legacy text containing only whitespace.
  const whitespace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
  const [docs, [counts]] = await Promise.all([
    prisma.medicalDocument.findMany({
      where: { ...where, id: { in: pageIds } }, include: MEDICAL_DOC_INCLUDE,
    }),
    prisma.$queryRaw<Array<Record<string, bigint>>>`
      SELECT COUNT(*) FILTER (WHERE deletedAt IS NULL) AS total,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND status='CURRENT') AS current,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND status='DOCTOR') AS doctor,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND status='ARCHIVED') AS archived,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND isPinned=1) AS pinned,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND EXISTS (
          SELECT 1 FROM MedicalDocumentAttachment a WHERE a.documentId=d.id AND a.deletedAt IS NULL
        )) AS withAttachments,
        COUNT(*) FILTER (WHERE deletedAt IS NULL AND trim(extractedText, ${whitespace}) <> '') AS withTranslation,
        COUNT(deletedAt) AS trashCount
      FROM MedicalDocument d
    `,
  ]);
  const byId = new Map(docs.map(doc => [doc.id, doc]));
  const pageItems = pageIds.flatMap(id => {
    const doc = byId.get(id);
    return doc ? [serializeDocument(doc, user.role, presentation)] : [];
  });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const stats = {
    total: Number(counts.total), current: Number(counts.current), doctor: Number(counts.doctor),
    archived: Number(counts.archived), pinned: Number(counts.pinned),
    withAttachments: Number(counts.withAttachments), withTranslation: Number(counts.withTranslation),
    ...(user.role === "ADMIN" ? { trashCount: Number(counts.trashCount) } : {}),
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
