import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { queryDvtHistory } from "@/lib/dvt";
import { formatDurationFa } from "@/lib/duration";
import { REVIEW_SECONDS } from "@/lib/timers";

const READ_ROLES = new Set(["ADMIN", "VIEWER", "NURSE"]);

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "ورود الزامی است" }, { status: 401 });
    }
    if (!READ_ROLES.has(user.role)) {
      return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const [history, users] = await Promise.all([
      queryDvtHistory({
        range: searchParams.get("range"),
        from: searchParams.get("from"),
        to: searchParams.get("to"),
        legSide: searchParams.get("legSide"),
        photo: searchParams.get("photo"),
        status: searchParams.get("status"),
        source: searchParams.get("source"),
        starterId: searchParams.get("starterId"),
        finisherId: searchParams.get("finisherId"),
        minDuration: searchParams.get("minDuration"),
        maxDuration: searchParams.get("maxDuration"),
        emergency: searchParams.get("emergency"),
        q: searchParams.get("q"),
        sort: searchParams.get("sort"),
        page: searchParams.get("page"),
        limit: searchParams.get("limit"),
      }),
      prisma.user.findMany({
        select: { id: true, fullName: true, role: true },
        orderBy: { fullName: "asc" },
      }),
    ]);

    return NextResponse.json(
      { ...history, users },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("DVT sessions GET error:", error);
    return NextResponse.json({ error: "خطا در بارگذاری تاریخچه مراقبت DVT" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "ورود الزامی است" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json(
        { error: "تنها مدیر سیستم اجازه ثبت دستی جلسه DVT دارد" },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const legSide = body.legSide;
    if (legSide !== "left" && legSide !== "right") {
      return NextResponse.json({ error: "سمت پا باید راست یا چپ باشد" }, { status: 400 });
    }

    const rawDuration = Number(body.durationSeconds);
    if (!Number.isInteger(rawDuration) || rawDuration < 1 || rawDuration > REVIEW_SECONDS) {
      return NextResponse.json(
        { error: "مدت زمان باید عددی صحیح بین ۱ ثانیه تا ۴ ساعت (۱۴۴۰۰ ثانیه) باشد" },
        { status: 400 }
      );
    }

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      return NextResponse.json(
        { error: "دلیل ثبت دستی الزامی است و باید حداقل ۳ کاراکتر باشد" },
        { status: 400 }
      );
    }

    if (typeof body.startedAt !== "string" || !body.startedAt.trim()) {
      return NextResponse.json({ error: "زمان شروع جلسه الزامی است" }, { status: 400 });
    }
    const startDate = new Date(body.startedAt);
    if (Number.isNaN(startDate.getTime())) {
      return NextResponse.json({ error: "زمان شروع نامعتبر است" }, { status: 400 });
    }
    if (startDate.getTime() > Date.now()) {
      return NextResponse.json({ error: "زمان شروع نمی‌تواند در آینده باشد" }, { status: 400 });
    }

    const rawTitle = typeof body.taskTitle === "string" ? body.taskTitle.trim() : "";
    if (rawTitle.length > 200) {
      return NextResponse.json({ error: "عنوان فعالیت بیش از حد طولانی است" }, { status: 400 });
    }
    const taskTitle =
      rawTitle || (legSide === "left" ? "مراقبت DVT پای چپ" : "مراقبت DVT پای راست");

    const rawNotes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (rawNotes.length > 1000) {
      return NextResponse.json({ error: "توضیحات بیش از حد طولانی است" }, { status: 400 });
    }

    const endDate = new Date(startDate.getTime() + rawDuration * 1000);
    if (endDate.getTime() > Date.now()) {
      return NextResponse.json({ error: "زمان پایان جلسه نمی‌تواند در آینده باشد" }, { status: 400 });
    }
    const durationStr = formatDurationFa(rawDuration);
    const legLabel = legSide === "left" ? "بالا بردن پای چپ" : "بالا بردن پای راست";
    const formattedNotes = rawNotes
      ? `مراقبت DVT: ${durationStr} ${legLabel} - ${rawNotes}`
      : `مراقبت DVT: ${durationStr} ${legLabel}`;

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.dvtSession.findFirst({
        where: { isManual: true, status: "COMPLETED", legSide, startedAt: startDate, durationSeconds: rawDuration },
        select: { id: true },
      });
      if (existing) return null;
      const taskLog = await tx.taskLog.create({
        data: {
          taskTitle,
          nurseId: user.id,
          startedById: user.id,
          startedAt: startDate,
          completedAt: endDate,
          durationSeconds: rawDuration,
          legSide,
          status: "DONE",
          notes: formattedNotes,
        },
      });

      const vital = await tx.vitalLog.create({
        data: {
          nurseId: user.id,
          recordedAt: endDate,
          type: "dvt_timer",
          valueNum: rawDuration,
          valueText: durationStr,
          extraData: JSON.stringify({
            taskLogId: taskLog.id,
            legSide,
            startedById: user.id,
            isManual: true,
            manualReason: reason,
          }),
        },
      });

      const session = await tx.dvtSession.create({
        data: {
          status: "COMPLETED",
          legSide,
          taskTitle,
          starterId: user.id,
          finisherId: user.id,
          startedAt: startDate,
          endedAt: endDate,
          durationSeconds: rawDuration,
          originalDurationSeconds: rawDuration,
          taskLogId: taskLog.id,
          vitalLogId: vital.id,
          isManual: true,
          manualReason: reason,
          notes: formattedNotes,
        },
      });

      return { session, taskLog, vital };
    });

    if (!result) return NextResponse.json({ error: "این جلسه قبلاً ثبت شده است" }, { status: 409 });
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      return NextResponse.json({ error: "وضعیت ثبت جلسه تغییر کرده است؛ دوباره بررسی کنید" }, { status: 409 });
    }
    console.error("DVT manual session POST error:", error);
    return NextResponse.json({ error: "خطا در ثبت دستی جلسه DVT" }, { status: 500 });
  }
}
