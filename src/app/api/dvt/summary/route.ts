import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { buildDvtSummary } from "@/lib/dvt";

const ALLOWED_ROLES = new Set(["ADMIN", "VIEWER", "NURSE"]);

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "ورود الزامی است" }, { status: 401 });
    }
    if (!ALLOWED_ROLES.has(user.role)) {
      return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const summary = await buildDvtSummary({
      range: searchParams.get("range"),
      legSide: searchParams.get("legSide"),
      status: searchParams.get("status"),
      from: searchParams.get("from"),
      to: searchParams.get("to"),
    });

    return NextResponse.json(summary, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("DVT summary API error:", error);
    return NextResponse.json({ error: "خطا در بارگذاری خلاصه مراقبت DVT" }, { status: 500 });
  }
}
