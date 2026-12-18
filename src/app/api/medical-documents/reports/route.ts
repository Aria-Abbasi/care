import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

import { formatJalaliDateTime, tehranMoment, toEnglishDigits, toPersianDigits } from "@/lib/jalali";
import { prisma } from "@/lib/prisma";
import {
  matchesNormalizedSearch,
  MEDICAL_DOC_INCLUDE,
  normalizeMedicalSearch,
  parseOptionalBoolParam,
  parseTehranBoundaryDate,
  requireMedicalDocUser,
  serializeDocument,
} from "@/lib/medicalDocuments";

type ReportGroupBy = "chronological" | "doctor" | "type" | "bodyPart" | "center";
const VALID_GROUP_BY: readonly ReportGroupBy[] = [
  "chronological",
  "doctor",
  "type",
  "bodyPart",
  "center",
];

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
  const presentation = parseOptionalBoolParam(sp.get("presentation")) === true;
  const rawGroupBy = (sp.get("groupBy") || "chronological").trim();
  const groupBy: ReportGroupBy = VALID_GROUP_BY.includes(rawGroupBy as ReportGroupBy)
    ? (rawGroupBy as ReportGroupBy)
    : "chronological";

  const selectedIds = splitCsv(sp.get("ids"));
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
  const statuses = splitCsv(sp.get("status")).filter((s) => s !== "ALL");

  const hasCd = parseOptionalBoolParam(sp.get("hasCd"));
  const hasFilm = parseOptionalBoolParam(sp.get("hasFilm"));
  const hasPrintedReport = parseOptionalBoolParam(sp.get("hasPrintedReport"));
  const hasAttachments = parseOptionalBoolParam(sp.get("hasAttachments"));
  const hasExternalUrl = parseOptionalBoolParam(sp.get("hasExternalUrl"));
  const hasTranslation = parseOptionalBoolParam(sp.get("hasTranslation"));
  const pinned = parseOptionalBoolParam(sp.get("pinned") ?? sp.get("isPinned"));

  const where: Prisma.MedicalDocumentWhereInput = {
    deletedAt: null,
  };

  if (selectedIds.length > 0) {
    where.id = { in: selectedIds };
  }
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
  if (typeIds.length > 0) where.documentTypeId = { in: typeIds };
  if (doctorIds.length > 0) {
    where.doctorId =
      doctorIds.length === 1 && doctorIds[0] === "none" ? null : { in: doctorIds };
  }
  if (centerIds.length > 0) {
    where.medicalCenterId =
      centerIds.length === 1 && centerIds[0] === "none" ? null : { in: centerIds };
  }
  if (statuses.length > 0) where.status = { in: statuses };
  if (hasCd !== null) where.hasCd = hasCd;
  if (hasFilm !== null) where.hasFilm = hasFilm;
  if (hasPrintedReport !== null) where.hasPrintedReport = hasPrintedReport;
  if (pinned !== null) where.isPinned = pinned;
  if (bodyPartIds.length > 0) {
    where.bodyParts = { some: { bodyPartId: { in: bodyPartIds } } };
  }

  const rows = await prisma.medicalDocument.findMany({
    where,
    include: MEDICAL_DOC_INCLUDE,
    orderBy: [{ documentDate: "desc" }, { createdAt: "desc" }],
  });

  const normRegNo = normalizeMedicalSearch(regNo);
  const canSearchInternal = user.role === "ADMIN" && !presentation;

  const filtered = rows.filter((doc) => {
    if (hasAttachments !== null && (doc.attachments.length > 0) !== hasAttachments) return false;
    if (hasExternalUrl !== null && Boolean(doc.externalUrl?.trim()) !== hasExternalUrl) return false;
    if (hasTranslation !== null && Boolean(doc.extractedText?.trim()) !== hasTranslation) return false;
    if (normRegNo && !normalizeMedicalSearch(doc.registrationNumber).includes(normRegNo)) {
      return false;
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

  const serialized = filtered.map((doc) => serializeDocument(doc, user.role, presentation));

  const groupMap = new Map<
    string,
    { key: string; label: string; sortKey: string; documents: typeof serialized }
  >();

  const pushToGroup = (
    key: string,
    label: string,
    sortKey: string,
    doc: (typeof serialized)[number]
  ) => {
    let bucket = groupMap.get(key);
    if (!bucket) {
      bucket = { key, label, sortKey, documents: [] };
      groupMap.set(key, bucket);
    }
    bucket.documents.push(doc);
  };

  for (const doc of serialized) {
    if (groupBy === "chronological") {
      const m = tehranMoment(doc.documentDate);
      const key = toEnglishDigits(m.locale("fa").format("jYYYY-jMM"));
      const label = toPersianDigits(m.locale("fa").format("jMMMM jYYYY"));
      pushToGroup(key, label, key, doc);
    } else if (groupBy === "doctor") {
      const key = doc.doctor?.id ?? "__none__";
      const label = doc.doctor
        ? doc.doctor.specialty
          ? `${doc.doctor.name} (${doc.doctor.specialty})`
          : doc.doctor.name
        : "بدون پزشک ثبت‌شده";
      pushToGroup(key, label, doc.doctor ? doc.doctor.name : "\uffff", doc);
    } else if (groupBy === "type") {
      const key = doc.documentType?.id ?? "__none__";
      const label = doc.documentType?.name ?? "سایر";
      const order = String(doc.documentType?.sortOrder ?? 999).padStart(4, "0");
      pushToGroup(key, label, `${order}_${label}`, doc);
    } else if (groupBy === "bodyPart") {
      if (doc.bodyParts.length === 0) {
        pushToGroup("__none__", "عمومی / بدون اندام مشخص", "9999", doc);
      } else {
        for (const bp of doc.bodyParts as Array<{ id: string; name: string; sortOrder?: number }>) {
          const order = String(bp.sortOrder ?? 999).padStart(4, "0");
          pushToGroup(bp.id, bp.name, `${order}_${bp.name}`, doc);
        }
      }
    } else if (groupBy === "center") {
      const key = doc.medicalCenter?.id ?? "__none__";
      const label = doc.medicalCenter
        ? doc.medicalCenter.city
          ? `${doc.medicalCenter.name} (${doc.medicalCenter.city})`
          : doc.medicalCenter.name
        : "بدون مرکز درمانی ثبت‌شده";
      pushToGroup(key, label, doc.medicalCenter ? doc.medicalCenter.name : "\uffff", doc);
    }
  }

  const groups = Array.from(groupMap.values())
    .sort((a, b) => {
      if (groupBy === "chronological") {
        return b.sortKey.localeCompare(a.sortKey, "en");
      }
      return a.sortKey.localeCompare(b.sortKey, "fa");
    })
    .map((g) => ({
      key: g.key,
      label: g.label,
      count: g.documents.length,
      documents: g.documents,
    }));

  const uniqueDoctors = new Set(serialized.map((d) => d.doctorId).filter(Boolean)).size;
  const uniqueTypes = new Set(serialized.map((d) => d.documentTypeId).filter(Boolean)).size;
  const uniqueCenters = new Set(serialized.map((d) => d.medicalCenterId).filter(Boolean)).size;

  const now = new Date();
  const summary = {
    totalDocuments: serialized.length,
    currentCount: serialized.filter((d) => d.status === "CURRENT").length,
    doctorCount: serialized.filter((d) => d.status === "DOCTOR").length,
    archivedCount: serialized.filter((d) => d.status === "ARCHIVED").length,
    pinnedCount: serialized.filter((d) => d.isPinned).length,
    totalAttachments: serialized.reduce((sum, d) => sum + d.attachmentCount, 0),
    withTranslationCount: serialized.filter((d) => Boolean(d.extractedText?.trim())).length,
    withCdCount: serialized.filter((d) => d.hasCd).length,
    withFilmCount: serialized.filter((d) => d.hasFilm).length,
    withPrintedReportCount: serialized.filter((d) => d.hasPrintedReport).length,
    uniqueDoctors,
    uniqueTypes,
    uniqueCenters,
  };

  return NextResponse.json({
    generatedAt: now.toISOString(),
    generatedAtJalali: formatJalaliDateTime(now),
    groupBy,
    presentation: user.role !== "ADMIN" ? true : presentation,
    summary,
    groups,
    documents: serialized,
  });
}
