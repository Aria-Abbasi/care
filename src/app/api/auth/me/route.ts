import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";

export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) {
    const response = NextResponse.json({ user: null }, { status: 401 });
    response.cookies.delete("care_token");
    return response;
  }
  return NextResponse.json({ user });
}
