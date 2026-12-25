import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getAdminSystemHealth } from "@/lib/systemHealth";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const PRIVATE_NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
};

export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "دوباره وارد شوید." }, { status: 401, headers: PRIVATE_NO_STORE });
  }
  if (user.role !== "ADMIN") {
    return NextResponse.json({ error: "فقط مدیر به اطلاعات سلامت سرور دسترسی دارد." }, { status: 403, headers: PRIVATE_NO_STORE });
  }

  try {
    const data = await getAdminSystemHealth(user.id);
    return NextResponse.json(data, { status: 200, headers: PRIVATE_NO_STORE });
  } catch (error) {
    console.error("Admin system health read failed:", error);
    return NextResponse.json(
      { error: "خواندن وضعیت سلامت سامانه با خطا مواجه شد." },
      { status: 500, headers: PRIVATE_NO_STORE }
    );
  }
}
