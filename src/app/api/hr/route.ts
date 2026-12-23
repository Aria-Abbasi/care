import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { change, profile } from "@/lib/hr";

export async function GET(r: NextRequest) {
  const u = await getUserFromRequest(r);
  if (!u) return new Response(null, { status: 401 });
  const p = await profile(u, r.nextUrl.searchParams.get("id") || "");
  return NextResponse.json(
    JSON.parse(
      JSON.stringify(p, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    ),
    {
      status: p ? 200 : 404,
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
export async function POST(r: NextRequest) {
  const u = await getUserFromRequest(r);
  if (!u) return new Response(null, { status: 401 });
  const origin = r.headers.get("origin");
  if (
    !origin ||
    origin !== (process.env.CARE_PUBLIC_ORIGIN || r.nextUrl.origin)
  )
    return new Response(null, { status: 403 });
  let path = "/hr?error=1";
  try {
    path = "/hr?id=" + encodeURIComponent(await change(u, await r.formData()));
  } catch {
    if (!r.headers.get("accept")?.includes("text/html"))
      return new Response(null, { status: 400 });
  }
  return new Response(null, { status: 303, headers: { Location: path } });
}
