import { type NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { isPhotoName, readImage } from "@/lib/clinicalImages";
import { prisma } from "@/lib/prisma";

const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

export async function GET(request: NextRequest, context: { params: Promise<{ filename: string }> }) {
  const user = await getUserFromRequest(request);
  if (!user) return new NextResponse(null, { status: 401, headers });
  const { filename } = await context.params;
  const missing = () => new NextResponse(null, { status: 404, headers });
  if (!isPhotoName(filename)) return missing();
  const legacy = "/uploads/" + filename;
  const note = await prisma.clinicalNote.findFirst({
    where: { photoUrl: { in: [legacy, "/api/photos/" + filename] }, deletedAt: null },
    select: { photoUrl: true },
  });
  if (!note) return missing();
  const bytes = await readImage(filename, note.photoUrl === legacy);
  if (!bytes) return missing();
  const format = filename.split(".").pop()!.toLowerCase();
  return new NextResponse(new Uint8Array(bytes), {
    headers: { ...headers, "Content-Type": "image/" + (format === "jpg" ? "jpeg" : format) },
  });
}
