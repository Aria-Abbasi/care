import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { cleanOptionalString, requireMedicalDocUser } from "@/lib/medicalDocuments";

type RouteContext = { params: Promise<{ id: string; attachmentId: string }> };

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id, attachmentId } = await context.params;
  const attachment = await prisma.medicalDocumentAttachment.findFirst({
    where: {
      id: attachmentId,
      documentId: id,
      deletedAt: null,
      document: { deletedAt: null },
    },
  });

  if (!attachment) {
    return NextResponse.json({ error: "پیوست موردنظر یافت نشد." }, { status: 404 });
  }

  let reason = "حذف پیوست توسط مدیر";
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const cleaned = cleanOptionalString(parsed.reason, 500);
      if (cleaned) reason = cleaned;
    }
  } catch {
    // Optional body
  }

  await prisma.$transaction(async (tx) => {
    await tx.medicalDocumentAttachment.update({
      where: { id: attachmentId },
      data: {
        deletedAt: new Date(),
        deletedById: user.id,
        deleteReason: reason,
      },
    });

    await tx.medicalDocument.update({
      where: { id },
      data: { updatedById: user.id },
    });

    await tx.medicalDocumentHistory.create({
      data: {
        documentId: id,
        action: "ATTACHMENT_REMOVED",
        actorId: user.id,
        reason,
        diffJson: JSON.stringify({
          attachmentId: attachment.id,
          originalName: attachment.originalName,
          sha256: attachment.sha256,
        }),
      },
    });
  });

  return NextResponse.json({ ok: true, attachmentId });
}
