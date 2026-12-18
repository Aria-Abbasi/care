import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  cleanOptionalString,
  MEDICAL_DOC_DETAIL_INCLUDE,
  requireMedicalDocUser,
  serializeDocument,
} from "@/lib/medicalDocuments";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const { user, error } = await requireMedicalDocUser(request, true);
  if (error) return error;

  const { id } = await context.params;
  const existing = await prisma.medicalDocument.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "سند پزشکی یافت نشد." }, { status: 404 });
  }

  let reason: string | null = null;
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      reason = cleanOptionalString(parsed.reason, 500);
    }
  } catch {
    // Optional body
  }

  const wasDeleted = existing.deletedAt !== null;
  const wasArchived = existing.status === "ARCHIVED";

  if (!wasDeleted && !wasArchived) {
    return NextResponse.json(
      { error: "این سند حذف یا بایگانی نشده است." },
      { status: 409 }
    );
  }

  const nextStatus = wasArchived ? "CURRENT" : existing.status;

  const restored = await prisma.medicalDocument.update({
    where: { id },
    data: {
      deletedAt: null,
      deletedById: null,
      deleteReason: null,
      status: nextStatus,
      ...(wasArchived ? { archivedAt: null, archivedById: null } : {}),
      updatedById: user.id,
      history: {
        create: {
          action: "RESTORED",
          actorId: user.id,
          fromStatus: existing.status,
          toStatus: nextStatus,
          reason,
          diffJson: JSON.stringify({
            restoredFromTrash: wasDeleted,
            restoredFromArchive: wasArchived,
          }),
        },
      },
    },
    include: MEDICAL_DOC_DETAIL_INCLUDE,
  });

  return NextResponse.json({ document: serializeDocument(restored, user.role) });
}
