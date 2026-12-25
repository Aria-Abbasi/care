import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { resolveTehranDateRange } from "@/lib/dvt";
import { formatJalaliDate, formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";

const READ_ROLES = new Set(["ADMIN", "VIEWER", "NURSE"]);
const WRITE_ROLES = new Set(["ADMIN", "NURSE"]);
const ALLOWED_SITES = new Set(["calf", "thigh", "ankle"]);

const SITE_LABELS_FA: Record<string, string> = {
  calf: "ساق پا",
  thigh: "ران",
  ankle: "مچ پا",
};

const LEG_LABELS_FA: Record<string, string> = {
  right: "پای راست",
  left: "پای چپ",
};

function parseExtra(raw: string | null): { legSide: string | null; site: string; notes: string | null } {
  if (!raw) return { legSide: null, site: "calf", notes: null };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const legSide =
        parsed.legSide === "right" || parsed.legSide === "left" ? parsed.legSide : null;
      const site =
        typeof parsed.site === "string" && ALLOWED_SITES.has(parsed.site) ? parsed.site : "calf";
      const notes = typeof parsed.notes === "string" && parsed.notes.trim() ? parsed.notes.trim() : null;
      return { legSide, site, notes };
    }
  } catch {
    // ignore malformed json
  }
  return { legSide: null, site: "calf", notes: null };
}

function serializeMeasurement(v: {
  id: string;
  recordedAt: Date;
  valueNum: number | null;
  valueText: string | null;
  extraData: string | null;
  nurseId: string;
  nurse?: { id: string; fullName: string } | null;
}) {
  const extra = parseExtra(v.extraData);
  return {
    id: v.id,
    recordedAt: v.recordedAt.toISOString(),
    jalaliDate: formatJalaliDate(v.recordedAt),
    jalaliDateTime: formatJalaliDateTime(v.recordedAt),
    valueCm: v.valueNum,
    valueNum: v.valueNum,
    valueText: v.valueText,
    legSide: extra.legSide,
    legSideLabelFa: extra.legSide ? LEG_LABELS_FA[extra.legSide] || extra.legSide : "نامشخص",
    site: extra.site,
    siteLabelFa: SITE_LABELS_FA[extra.site] || extra.site,
    notes: extra.notes,
    nurseId: v.nurseId,
    nurseName: v.nurse?.fullName || "نامشخص",
  };
}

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
    const rangeParam = searchParams.get("range");
    const fromParam = searchParams.get("from");
    const toParam = searchParams.get("to");
    const legSideFilter = (searchParams.get("legSide") || "all").trim().toLowerCase();
    const siteFilter = (searchParams.get("site") || "all").trim().toLowerCase();

    const spec = resolveTehranDateRange(rangeParam, fromParam, toParam, "today");

    const rows = await prisma.vitalLog.findMany({
      where: {
        type: "dvt_measurement",
        recordedAt: { gte: spec.startDate, lte: spec.endDate },
      },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      include: {
        nurse: { select: { id: true, fullName: true } },
      },
    });

    const measurements = rows
      .map(serializeMeasurement)
      .filter((m) => {
        if (legSideFilter !== "all" && m.legSide !== legSideFilter) return false;
        if (siteFilter !== "all" && m.site !== siteFilter) return false;
        return true;
      });

    // Latest measurement per legSide + site for quick clinical side-by-side comparison
    const latestByLegSite: Record<string, ReturnType<typeof serializeMeasurement>> = {};
    for (const m of measurements) {
      if (!m.legSide) continue;
      const key = `${m.legSide}_${m.site}`;
      if (!latestByLegSite[key]) {
        latestByLegSite[key] = m;
      }
    }

    return NextResponse.json(
      {
        measurements,
        latestByLegSite,
        total: measurements.length,
        range: spec.range,
        fromIso: spec.fromIso,
        toIso: spec.toIso,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("DVT measurements GET error:", error);
    return NextResponse.json({ error: "خطا در بارگذاری اندازه‌گیری‌های دور پا" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "ورود الزامی است" }, { status: 401 });
    }
    if (!WRITE_ROLES.has(user.role)) {
      return NextResponse.json(
        { error: "کاربر با نقش مشاهده‌گر اجازه ثبت اندازه‌گیری دور پا ندارد" },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
    }

    const rawVal = body.valueCm ?? body.valueNum;
    const valueCm = Number(rawVal);
    if ((typeof rawVal !== "number" && typeof rawVal !== "string") || rawVal === undefined || rawVal === null || rawVal === "" || !Number.isFinite(valueCm) || valueCm < 10 || valueCm > 120) {
      return NextResponse.json(
        { error: "اندازه دور پا باید بین ۱۰ تا ۱۲۰ سانتی‌متر باشد" },
        { status: 400 }
      );
    }
    const roundedCm = Math.round(valueCm * 10) / 10;

    const legSide = body.legSide;
    if (legSide !== "right" && legSide !== "left") {
      return NextResponse.json({ error: "سمت پا باید راست یا چپ باشد" }, { status: 400 });
    }

    const site = body.site === undefined || body.site === null || body.site === "" ? "calf" : body.site;
    if (typeof site !== "string" || !ALLOWED_SITES.has(site)) {
      return NextResponse.json(
        { error: "محل اندازه‌گیری باید یکی از ساق پا، ران یا مچ پا باشد" },
        { status: 400 }
      );
    }

    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (notes.length > 500) {
      return NextResponse.json({ error: "توضیحات بیش از حد طولانی است" }, { status: 400 });
    }

    let recordedAt = new Date();
    if (body.recordedAt !== undefined && body.recordedAt !== null && body.recordedAt !== "") {
      const parsedDate = new Date(body.recordedAt);
      if (Number.isNaN(parsedDate.getTime())) {
        return NextResponse.json({ error: "تاریخ ثبت نامعتبر است" }, { status: 400 });
      }
      if (parsedDate.getTime()>Date.now()) return NextResponse.json({error:"زمان ثبت نباید در آینده باشد"},{status:400});
      recordedAt = parsedDate;
    }

    const valueText =
      typeof body.valueText === "string" && body.valueText.trim()
        ? body.valueText.trim().slice(0, 300)
        : `دور ${SITE_LABELS_FA[site]} ${LEG_LABELS_FA[legSide]}: ${toPersianDigits(roundedCm)} سانتی‌متر${notes ? ` — ${notes}` : ""}`;

    const vital = await prisma.vitalLog.create({
      data: {
        nurseId: user.id,
        recordedAt,
        type: "dvt_measurement",
        valueNum: roundedCm,
        valueText,
        extraData: JSON.stringify({
          legSide,
          site,
          notes: notes || null,
        }),
      },
      include: {
        nurse: { select: { id: true, fullName: true } },
      },
    });

    return NextResponse.json({
      success: true,
      measurement: serializeMeasurement(vital),
      vital,
    });
  } catch (error) {
    console.error("DVT measurements POST error:", error);
    return NextResponse.json({ error: "خطا در ثبت اندازه‌گیری دور پا" }, { status: 500 });
  }
}
