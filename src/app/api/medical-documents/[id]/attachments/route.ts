import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  MedicalDocumentValidationError,
  requireMedicalDocUser,
  saveMedicalAttachment,
  serializeAttachment,
  type SavedMedicalAttachment,
} from "@/lib/medicalDocuments";

type RouteContext = { params: Promise<{ id: string }> };

function isFileLike(val: unknown): val is File {
  return (
    typeof val === "object" &&
    val !== null &&
    "arrayBuffer" in val &&
    typeof (val as File).arrayBuffer === "function" &&
    "name" in val &&
    typeof (val as File).name === "string"
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  const doc = await prisma.medicalDocument.findUnique({
    where: { id },
    select: { id: true, deletedAt: true },
  });
  if (!doc || doc.deletedAt !== null) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "فرمت ارسال فایل (multipart/form-data) نامعتبر است." }, { status: 400 });
  }

  const rawFiles = [...formData.getAll("files"), ...formData.getAll("file")].filter(isFileLike);
  if (rawFiles.length === 0) {
    return NextResponse.json({ error: "حداقل یک فایل باید انتخاب شود." }, { status: 400 });
  }
  if (rawFiles.length > 20) {
    return NextResponse.json(
      { error: "در هر نوبت حداکثر ۲۰ فایل قابل بارگذاری است." },
      { status: 400 }
    );
  }

  const captions = formData.getAll("captions").map((c) => (typeof c === "string" ? c : ""));
  const singleCaptionRaw = formData.get("caption");
  const singleCaption = typeof singleCaptionRaw === "string" ? singleCaptionRaw : null;

  const savedBatch: Array<{ saved: SavedMedicalAttachment; caption: string | null }> = [];
  try {
    for (let i = 0; i < rawFiles.length; i++) {
      const captionVal =
        captions[i] !== undefined && captions[i] !== ""
          ? cleanOptionalString(captions[i], 500)
          : rawFiles.length === 1
            ? cleanOptionalString(singleCaption, 500)
            : cleanOptionalString(singleCaption, 500);
      const saved = await saveMedicalAttachment(rawFiles[i]);
      savedBatch.push({ saved, caption: captionVal });
    }
  } catch (err) {
    await Promise.all(savedBatch.map((item) => item.saved.discard().catch(() => {})));
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Attachment save error:", err);
    return NextResponse.json({ error: "خطا در ذخیره فایل پیوست." }, { status: 500 });
  }

  try {
    const uniqueHashes = Array.from(new Set(savedBatch.map((b) => b.saved.sha256)));
    const existingWithHash = await prisma.medicalDocumentAttachment.findMany({
      where: {
        sha256: { in: uniqueHashes },
        deletedAt: null,
        document: { deletedAt: null },
      },
      select: {
        id: true,
        sha256: true,
        originalName: true,
        documentId: true,
        document: { select: { registrationNumber: true } },
      },
    });

    const dupByHash = new Map<
      string,
      Array<{ attachmentId: string; originalName: string; documentId: string; registrationNumber: string }>
    >();
    for (const row of existingWithHash) {
      const list = dupByHash.get(row.sha256) || [];
      list.push({
        attachmentId: row.id,
        originalName: row.originalName,
        documentId: row.documentId,
        registrationNumber: row.document.registrationNumber,
      });
      dupByHash.set(row.sha256, list);
    }

    const lastAtt = await prisma.medicalDocumentAttachment.findFirst({
      where: { documentId: id, deletedAt: null },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    let nextOrder = (lastAtt?.sortOrder ?? -1) + 1;

    const duplicateWarnings: Array<{
      originalName: string;
      sha256: string;
      matches: Array<{
        attachmentId: string;
        originalName: string;
        documentId: string;
        registrationNumber: string;
      }>;
    }> = [];

    const createdAttachments = await prisma.$transaction(async (tx) => {
      const rows = [];
      for (const item of savedBatch) {
        const matches = dupByHash.get(item.saved.sha256) || [];
        if (matches.length > 0) {
          duplicateWarnings.push({
            originalName: item.saved.originalName,
            sha256: item.saved.sha256,
            matches,
          });
        }

        const att = await tx.medicalDocumentAttachment.create({
          data: {
            documentId: id,
            storageKey: item.saved.storageKey,
            thumbKey: item.saved.thumbKey,
            originalName: item.saved.originalName,
            mimeType: item.saved.mimeType,
            sizeBytes: item.saved.sizeBytes,
            sha256: item.saved.sha256,
            pageCount: item.saved.pageCount,
            caption: item.caption,
            sortOrder: nextOrder++,
            uploadedById: user.id,
          },
          include: {
            uploadedBy: { select: { id: true, fullName: true } },
          },
        });
        rows.push(att);

        await tx.medicalDocumentHistory.create({
          data: {
            documentId: id,
            action: "ATTACHMENT_ADDED",
            actorId: user.id,
            diffJson: JSON.stringify({
              attachmentId: att.id,
              originalName: att.originalName,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              sha256: att.sha256,
              duplicateDetected: matches.length > 0,
            }),
          },
        });
      }

      await tx.medicalDocument.update({
        where: { id },
        data: { updatedById: user.id },
      });

      return rows;
    });

    const duplicateWarning =
      duplicateWarnings.length > 0
        ? {
            message:
              "فایل مشابهی (با اثر انگشت SHA-256 یکسان) قبلاً در بایگانی ثبت شده است؛ با این حال فایل جدید نیز با موفقیت ذخیره شد.",
            items: duplicateWarnings,
          }
        : null;

    return NextResponse.json(
      {
        attachments: createdAttachments.map(serializeAttachment),
        duplicateWarning,
        duplicateWarnings,
      },
      { status: 201 }
    );
  } catch (err) {
    await Promise.all(savedBatch.map((item) => item.saved.discard().catch(() => {})));
    console.error("POST /api/medical-documents/[id]/attachments DB error:", err);
    return NextResponse.json({ error: "خطا در ثبت اطلاعات پیوست در پایگاه داده." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  const doc = await prisma.medicalDocument.findUnique({
    where: { id },
    select: { id: true, deletedAt: true },
  });
  if (!doc || doc.deletedAt !== null) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست JSON نامعتبر است." }, { status: 400 });
  }

  try {
    const hasOrder = Array.isArray(body.order);
    const hasCaptionEdit = typeof body.attachmentId === "string" && body.attachmentId.trim() !== "";

    if (!hasOrder && !hasCaptionEdit) {
      throw new MedicalDocumentValidationError(
        "حداقل یکی از فیلدهای order یا attachmentId باید ارسال شود.",
        400
      );
    }

    await prisma.$transaction(async (tx) => {
      if (hasOrder) {
        const orderIds = (body.order as unknown[]).filter(
          (x): x is string => typeof x === "string" && x.trim().length > 0
        );
        const activeAtts = await tx.medicalDocumentAttachment.findMany({
          where: { documentId: id, deletedAt: null },
          select: { id: true },
        });
        const activeSet = new Set(activeAtts.map((a) => a.id));
        if (orderIds.some((aid) => !activeSet.has(aid))) {
          throw new MedicalDocumentValidationError(
            "یک یا چند پیوست در لیست مرتب‌سازی متعلق به این سند نیستند.",
            400
          );
        }
        for (let idx = 0; idx < orderIds.length; idx++) {
          await tx.medicalDocumentAttachment.update({
            where: { id: orderIds[idx] },
            data: { sortOrder: idx },
          });
        }
      }

      if (hasCaptionEdit) {
        const attId = (body.attachmentId as string).trim();
        const att = await tx.medicalDocumentAttachment.findFirst({
          where: { id: attId, documentId: id, deletedAt: null },
        });
        if (!att) {
          throw new MedicalDocumentValidationError("پیوست موردنظر یافت نشد.", 404);
        }
        const caption = cleanOptionalString(body.caption, 500);
        await tx.medicalDocumentAttachment.update({
          where: { id: attId },
          data: { caption },
        });
      }

      await tx.medicalDocument.update({
        where: { id },
        data: { updatedById: user.id },
      });
    });

    const attachments = await prisma.medicalDocumentAttachment.findMany({
      where: { documentId: id, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { uploadedBy: { select: { id: true, fullName: true } } },
    });

    return NextResponse.json({
      attachments: attachments.map(serializeAttachment),
    });
  } catch (err) {
    if (err instanceof MedicalDocumentValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PATCH /api/medical-documents/[id]/attachments error:", err);
    return NextResponse.json({ error: "خطا در ویرایش پیوست‌ها." }, { status: 500 });
  }
}
