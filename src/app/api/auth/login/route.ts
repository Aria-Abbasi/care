import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { comparePassword, signToken } from "@/lib/auth";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;
const MAX_TRACKED_KEYS = 2000;
const failedAttempts = new Map<string, number[]>();

function clientKey(request: NextRequest, username: string): string {
  // Only use the address overwritten by our reverse proxy, never a client-supplied chain.
  const fwd = process.env.CARE_TRUST_PROXY === "1"
    ? request.headers.get("x-real-ip")?.trim() || "local"
    : "local";
  return `${fwd}|${username.trim().toLowerCase()}`;
}

function pruneAndCheckRateLimit(key: string, now: number): number | null {
  const recent = (failedAttempts.get(key) || []).filter((ts) => now - ts < WINDOW_MS);
  if (recent.length === 0) {
    failedAttempts.delete(key);
    return null;
  }
  failedAttempts.set(key, recent);
  if (recent.length >= MAX_FAILED_ATTEMPTS) {
    const oldest = recent[0];
    return Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000));
  }
  return null;
}

function recordFailure(key: string, now: number) {
  if (failedAttempts.size >= MAX_TRACKED_KEYS && !failedAttempts.has(key)) {
    const firstKey = failedAttempts.keys().next().value;
    if (firstKey) failedAttempts.delete(firstKey);
  }
  const recent = (failedAttempts.get(key) || []).filter((ts) => now - ts < WINDOW_MS);
  recent.push(now);
  failedAttempts.set(key, recent);
}

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "درخواست نامعتبر است" },
        { status: 400 }
      );
    }

    const { username, password } = (body ?? {}) as {
      username?: unknown;
      password?: unknown;
    };

    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      !username ||
      !password
    ) {
      return NextResponse.json(
        { error: "نام کاربری و رمز عبور الزامی است" },
        { status: 400 }
      );
    }

    const now = Date.now();
    const rateKey = clientKey(request, username);
    const retryAfterSec = pruneAndCheckRateLimit(rateKey, now);
    if (retryAfterSec !== null) {
      return NextResponse.json(
        { error: "تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً چند دقیقه دیگر دوباره تلاش کنید." },
        { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
      );
    }

    const user = await prisma.user.findUnique({
      where: { username: username.trim().toLowerCase() },
    });

    if (!user || !user.isActive) {
      recordFailure(rateKey, now);
      return NextResponse.json(
        { error: "نام کاربری یا رمز عبور اشتباه است" },
        { status: 401 }
      );
    }

    const isValid = await comparePassword(password, user.passwordHash);
    if (!isValid) {
      recordFailure(rateKey, now);
      return NextResponse.json(
        { error: "نام کاربری یا رمز عبور اشتباه است" },
        { status: 401 }
      );
    }

    failedAttempts.delete(rateKey);

    const token = await signToken({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role as "ADMIN" | "NURSE" | "VIEWER",
    }, user.updatedAt);

    const response = NextResponse.json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
      },
    });

    response.cookies.set({
      name: "care_token",
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60, // 30 days
      path: "/",
    });

    return response;
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "خطا در برقراری ارتباط با سرور" },
      { status: 500 }
    );
  }
}
