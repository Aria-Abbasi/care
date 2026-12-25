import { NextRequest, NextResponse } from "next/server";
import { timerHistory } from "@/lib/photoHistory";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role !== "ADMIN" && user.role !== "VIEWER" && user.role !== "NURSE") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "12", 10) || 12));
    const category = searchParams.get("category");

    const deleted = searchParams.get("deleted") === "1";
    if (deleted && user.role !== "ADMIN") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const side = searchParams.get("legSide");
    const whereClause = {
      photoUrl: { not: null },
      deletedAt: deleted ? { not: null } : null,
      ...(category && category !== "all" && { category }),
      ...(side && ["left", "right", "both"].includes(side) && { legSide: side }),
    };

    const [totalCount, notes] = await Promise.all([
      prisma.clinicalNote.count({ where: whereClause }),
      prisma.clinicalNote.findMany({
        where: whereClause,
        orderBy: deleted ? [{ deletedAt: "desc" }, { id: "desc" }] : [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          nurse: {
            select: {
              id: true,
              fullName: true,
              role: true,
            },
          },
        },
      }),
    ]);

    const totalPages = Math.ceil(totalCount / limit) || 1;

    if (deleted) {
      const admins = await prisma.user.findMany({
        where: { id: { in: notes.flatMap(n => n.deletedById ? [n.deletedById] : []) } },
        select: { id: true, fullName: true },
      });
      const names = new Map(admins.map(a => [a.id, a.fullName]));
      return NextResponse.json({
        deleted: notes.map(n => ({
          id: n.id, createdAt: n.createdAt, deletedAt: n.deletedAt, deleteReason: n.deleteReason,
          deletedBy: names.get(n.deletedById || "") || "نامشخص", nurseName: n.nurse.fullName,
        })),
        pagination: { page, limit, totalCount, totalPages },
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const events = await timerHistory({ timerId: { in: notes.flatMap(n => n.timerId ? [n.timerId] : []) } });
    return NextResponse.json({
      photos: notes.map((n) => ({
        id: n.id,
        category: n.category,
        legSide: n.legSide,
        taskLogId: n.taskLogId,
        timerId: n.timerId,
        execution: events.find(e => e.timerId === n.timerId && e.action !== "START")
          ?? events.find(e => e.timerId === n.timerId) ?? null,
        noteText: n.noteText,
        photoUrl: n.photoUrl,
        createdAt: n.createdAt.toISOString(),
        nurseName: n.nurse?.fullName || "پرستار",
      })),
      pagination: {
        page,
        limit,
        totalCount,
        totalPages,
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Error fetching clinical photos archive:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: user ? 403 : 401 });
  }
  const body = await request.json().catch(() => null);
  const id = body?.id;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (typeof id !== "string" || !id || !reason || reason.length > 500) {
    return NextResponse.json({ error: "شناسه و دلیل حذف (حداکثر ۵۰۰ نویسه) الزامی است." }, { status: 400 });
  }
  try {
    const result = await prisma.$transaction(async tx => {
      const active = await tx.activeTimer.findFirst({ where: { photoNoteId: id }, select: { id: true } });
      if (active) return "active";
      const change = await tx.clinicalNote.updateMany({
        where: { id, deletedAt: null, photoUrl: { not: null } },
        data: { deletedAt: new Date(), deletedById: user.id, deleteReason: reason },
      });
      return change.count ? "deleted" : "missing";
    });
    if (result === "active") return NextResponse.json({ error: "ابتدا تایمر مرتبط را پایان دهید." }, { status: 409 });
    if (result === "missing") return NextResponse.json({ error: "تصویر پیدا نشد." }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "حذف تصویر انجام نشد." }, { status: 500 });
  }
}
