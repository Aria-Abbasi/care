import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import {
  readMedicalAttachmentFile,
  requireMedicalDocUser,
  sanitizeDownloadFilename,
} from "@/lib/medicalDocuments";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox",
} as const;

type RouteContext = { params: Promise<{ attachmentId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { error } = await requireMedicalDocUser(request, false);
  if (error) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      error.headers.set(k, v);
    }
    return error;
  }

  const { attachmentId } = await context.params;
  const attachment = await prisma.medicalDocumentAttachment.findUnique({
    where: { id: attachmentId },
    include: {
      document: { select: { deletedAt: true } },
    },
  });

  if (
    !attachment ||
    attachment.deletedAt !== null ||
    attachment.document.deletedAt !== null
  ) {
    return new NextResponse(null, { status: 404, headers: SECURITY_HEADERS });
  }

  const sp = request.nextUrl.searchParams;
  const wantThumb = sp.get("thumb") === "1" || sp.get("thumb") === "true";
  const wantDownload = sp.get("download") === "1" || sp.get("download") === "true";

  let bytes: Buffer | null;
  let contentType: string;

  if (wantThumb) {
    if (!attachment.thumbKey) {
      return new NextResponse(null, { status: 404, headers: SECURITY_HEADERS });
    }
    bytes = await readMedicalAttachmentFile(attachment.thumbKey, true);
    contentType = "image/webp";
  } else {
    bytes = await readMedicalAttachmentFile(attachment.storageKey, false);
    contentType = attachment.mimeType;
  }

  if (!bytes) {
    return new NextResponse(null, { status: 404, headers: SECURITY_HEADERS });
  }

  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    "Content-Type": contentType,
    "Content-Length": String(bytes.length),
  };

  if (wantDownload) {
    const safeName = sanitizeDownloadFilename(attachment.originalName);
    const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "") || "document";
    headers["Content-Disposition"] =
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
  }

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers,
  });
}
