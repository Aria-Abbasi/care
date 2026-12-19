import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  ensureInitialMedicalReferences,
  getMaxImageMb,
  getMaxPdfMb,
  MedicalDocumentValidationError,
  normalizeMedicalSearch,
  requireMedicalDocUser,
} from "@/lib/medicalDocuments";

type RefKind = "type" | "bodyPart" | "doctor" | "center";
const VALID_KINDS: readonly RefKind[] = ["type", "bodyPart", "doctor", "center"];

function parseKind(raw: unknown): RefKind {
  if (typeof raw !== "string" || !VALID_KINDS.includes(raw as RefKind)) {
    throw new MedicalDocumentValidationError(
      "نوع مرجع نامعتبر است. مقادیر مجاز: type، bodyPart، doctor، center",
      400
    );
  }
  return raw as RefKind;
}

function makeSlug(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii ? `${ascii}-${randomUUID().slice(0, 6)}` : `type-${randomUUID().slice(0, 8)}`;
}

export async function GET(request: NextRequest) {
  const { error } = await requireMedicalDocUser(request, false);
  if (error) return error;

  await ensureInitialMedicalReferences();

  const [types, bodyParts, doctors, centers] = await Promise.all([
    prisma.medicalDocumentType.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: {
        _count: { select: { documents: { where: { deletedAt: null } } } },
      },
    }),
    prisma.bodyPart.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: {
        _count: { select: { documents: { where: { document: { deletedAt: null } } } } },
      },
    }),
    prisma.doctor.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      include: {
        _count: { select: { documents: { where: { deletedAt: null } } } },
      },
    }),
    prisma.medicalCenter.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      include: {
        _count: { select: { documents: { where: { deletedAt: null } } } },
      },
    }),
  ]);

  return NextResponse.json({
    types,
    bodyParts,
    doctors,
    centers,
    limits: {
      maxPdfMb: getMaxPdfMb(),
      maxImageMb: getMaxImageMb(),
    },
  });
}

export async function POST(request: NextRequest) {
  const { error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست JSON نامعتبر است." }, { status: 400 });
  }

  try {
    await ensureInitialMedicalReferences();
    const kind = parseKind(body.kind);
    const name = cleanOptionalString(body.name, 120);
    if (!name) {
      throw new MedicalDocumentValidationError("نام آیتم الزامی است.", 400);
    }
    const normName = normalizeMedicalSearch(name);
    const sortOrder =
      typeof body.sortOrder === "number" && Number.isFinite(body.sortOrder)
        ? Math.trunc(body.sortOrder)
        : undefined;

    if (kind === "type") {
      const existingList = await prisma.medicalDocumentType.findMany();
      const dup = existingList.find((x) => normalizeMedicalSearch(x.name) === normName);
      if (dup) {
        return NextResponse.json(
          { error: "این نوع سند قبلاً ثبت شده است.", existing: dup },
          { status: 409 }
        );
      }
      const item = await prisma.medicalDocumentType.create({
        data: {
          name,
          slug: makeSlug(name),
          requiresBodyPart: Boolean(body.requiresBodyPart),
          sortOrder: sortOrder ?? existingList.length + 1,
          isActive: true,
        },
      });
      return NextResponse.json({ item }, { status: 201 });
    }

    if (kind === "bodyPart") {
      const existingList = await prisma.bodyPart.findMany();
      const dup = existingList.find((x) => normalizeMedicalSearch(x.name) === normName);
      if (dup) {
        return NextResponse.json(
          { error: "این اندام قبلاً ثبت شده است.", existing: dup },
          { status: 409 }
        );
      }
      const item = await prisma.bodyPart.create({
        data: {
          name,
          sortOrder: sortOrder ?? existingList.length + 1,
          isActive: true,
        },
      });
      return NextResponse.json({ item }, { status: 201 });
    }

    if (kind === "doctor") {
      const existingList = await prisma.doctor.findMany();
      const dup = existingList.find((x) => normalizeMedicalSearch(x.name) === normName);
      if (dup) {
        return NextResponse.json(
          { error: "این پزشک قبلاً ثبت شده است.", existing: dup },
          { status: 409 }
        );
      }
      const specialty = cleanOptionalString(body.specialty, 120);
      const item = await prisma.doctor.create({
        data: { name, specialty, isActive: true },
      });
      return NextResponse.json({ item }, { status: 201 });
    }

    // center
    const existingList = await prisma.medicalCenter.findMany();
    const dup = existingList.find((x) => normalizeMedicalSearch(x.name) === normName);
    if (dup) {
      return NextResponse.json(
        { error: "این مرکز درمانی قبلاً ثبت شده است.", existing: dup },
        { status: 409 }
      );
    }
    const city = cleanOptionalString(body.city, 120);
    const item = await prisma.medicalCenter.create({
      data: { name, city, isActive: true },
    });
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("POST /api/medical-documents/references error:", err);
    return NextResponse.json({ error: "خطا در ثبت آیتم مرجع." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const { error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست JSON نامعتبر است." }, { status: 400 });
  }

  try {
    const kind = parseKind(body.kind);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      throw new MedicalDocumentValidationError("شناسه آیتم الزامی است.", 400);
    }

    const hasName = "name" in body && body.name !== undefined;
    let nextName: string | undefined;
    if (hasName) {
      const cleaned = cleanOptionalString(body.name, 120);
      if (!cleaned) {
        throw new MedicalDocumentValidationError("نام آیتم نمی‌تواند خالی باشد.", 400);
      }
      nextName = cleaned;
    }

    const nextIsActive =
      "isActive" in body && body.isActive !== undefined ? Boolean(body.isActive) : undefined;
    const nextSortOrder =
      "sortOrder" in body && typeof body.sortOrder === "number" && Number.isFinite(body.sortOrder)
        ? Math.trunc(body.sortOrder)
        : undefined;

    if (kind === "type") {
      const existing = await prisma.medicalDocumentType.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: "نوع سند یافت نشد." }, { status: 404 });
      }
      if (nextName) {
        const all = await prisma.medicalDocumentType.findMany({ where: { id: { not: id } } });
        if (all.some((x) => normalizeMedicalSearch(x.name) === normalizeMedicalSearch(nextName))) {
          return NextResponse.json({ error: "نام تکراری است." }, { status: 409 });
        }
      }
      const item = await prisma.medicalDocumentType.update({
        where: { id },
        data: {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(nextIsActive !== undefined ? { isActive: nextIsActive } : {}),
          ...("requiresBodyPart" in body
            ? { requiresBodyPart: Boolean(body.requiresBodyPart) }
            : {}),
          ...(nextSortOrder !== undefined ? { sortOrder: nextSortOrder } : {}),
        },
      });
      return NextResponse.json({ item });
    }

    if (kind === "bodyPart") {
      const existing = await prisma.bodyPart.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: "اندام یافت نشد." }, { status: 404 });
      }
      if (nextName) {
        const all = await prisma.bodyPart.findMany({ where: { id: { not: id } } });
        if (all.some((x) => normalizeMedicalSearch(x.name) === normalizeMedicalSearch(nextName))) {
          return NextResponse.json({ error: "نام تکراری است." }, { status: 409 });
        }
      }
      const item = await prisma.bodyPart.update({
        where: { id },
        data: {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(nextIsActive !== undefined ? { isActive: nextIsActive } : {}),
          ...(nextSortOrder !== undefined ? { sortOrder: nextSortOrder } : {}),
        },
      });
      return NextResponse.json({ item });
    }

    if (kind === "doctor") {
      const existing = await prisma.doctor.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: "پزشک یافت نشد." }, { status: 404 });
      }
      if (nextName) {
        const all = await prisma.doctor.findMany({ where: { id: { not: id } } });
        if (all.some((x) => normalizeMedicalSearch(x.name) === normalizeMedicalSearch(nextName))) {
          return NextResponse.json({ error: "نام پزشک تکراری است." }, { status: 409 });
        }
      }
      const item = await prisma.doctor.update({
        where: { id },
        data: {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(nextIsActive !== undefined ? { isActive: nextIsActive } : {}),
          ...("specialty" in body ? { specialty: cleanOptionalString(body.specialty, 120) } : {}),
        },
      });
      return NextResponse.json({ item });
    }

    // center
    const existing = await prisma.medicalCenter.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "مرکز درمانی یافت نشد." }, { status: 404 });
    }
    if (nextName) {
      const all = await prisma.medicalCenter.findMany({ where: { id: { not: id } } });
      if (all.some((x) => normalizeMedicalSearch(x.name) === normalizeMedicalSearch(nextName))) {
        return NextResponse.json({ error: "نام مرکز درمانی تکراری است." }, { status: 409 });
      }
    }
    const item = await prisma.medicalCenter.update({
      where: { id },
      data: {
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(nextIsActive !== undefined ? { isActive: nextIsActive } : {}),
        ...("city" in body ? { city: cleanOptionalString(body.city, 120) } : {}),
      },
    });
    return NextResponse.json({ item });
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PATCH /api/medical-documents/references error:", err);
    return NextResponse.json({ error: "خطا در ویرایش آیتم مرجع." }, { status: 500 });
  }
}
