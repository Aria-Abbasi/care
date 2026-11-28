import { NextResponse } from "next/server";

export async function POST() {
  // Idempotent: always succeeds and always clears the cookie, token or not
  const response = NextResponse.json({ success: true });
  response.cookies.set({
    name: "care_token",
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    expires: new Date(0),
    maxAge: 0,
    path: "/",
  });
  return response;
}
