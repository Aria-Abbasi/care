import { NextResponse, type NextRequest } from "next/server";
import { verifyToken } from "@/lib/session";

function buildRedirectUrl(request: NextRequest, path: string): URL {
  const hostHeader = request.headers.get("host")?.trim();
  if (process.env.CARE_PUBLIC_ORIGIN) return new URL(path, process.env.CARE_PUBLIC_ORIGIN);
  const host = hostHeader;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const rawProto = forwardedProto || request.nextUrl.protocol.replace(/:$/, "").toLowerCase();
  const proto = rawProto === "https" ? "https" : "http";
  if (host && /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(host)) {
    return new URL(path, `${proto}://${host}`);
  }
  return new URL(path, request.url);
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const api = pathname.startsWith("/api/");
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (api && mutation && request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if ([
    "/api/health", "/api/auth/login", "/api/auth/logout", "/sw.js", "/favicon.ico",
    "/manifest.json", "/manifest.webmanifest", "/apple-touch-icon.png",
  ].includes(pathname) || /^\/icon(?:-maskable)?(?:-\d+)?\.png$/.test(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get("care_token")?.value ||
    (api && request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1]);
  const user = token ? await verifyToken(token) : null;
  const home = user?.role === "NURSE" ? "/nurse/timeline" : "/dashboard";
  const redirect = (path: string) => NextResponse.redirect(buildRedirectUrl(request, path));
  if (pathname === "/login" || pathname.startsWith("/login/")) {
    if (request.nextUrl.searchParams.get("expired") === "1") {
      const res = NextResponse.next();
      res.cookies.delete("care_token");
      return res;
    }
    if (!user) return NextResponse.next();
    const from = request.nextUrl.searchParams.get("from");
    if (from && /^\/(?!\/|login)/.test(from) && !/[\\\x00-\x1f]/.test(from)) return redirect(from);
    return redirect(home);
  }

  // Legacy URLs still refer to files in public/uploads. Never let the static
  // file server serve them directly, including percent-encoded variants.
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  if (/^\/uploads(?:\/|$)/i.test(decoded)) {
    if (!user) return new NextResponse(null, { status: 401 });
    const name = decoded.slice("/uploads/".length);
    if (!/^[a-zA-Z0-9_-]+\.(?:jpe?g|webp|png)$/i.test(name)) {
      return new NextResponse(null, { status: 404 });
    }
    return NextResponse.rewrite(new URL("/api/photos/" + name, request.url));
  }

  if (!user) {
    if (api) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const login = buildRedirectUrl(request, "/login");
    login.searchParams.set("from", pathname);
    return NextResponse.redirect(login);
  }
  const normalizedPath = decoded.replace(/\/+/g, "/");
  if (normalizedPath === "/") return redirect(home);
  if (/^\/admin(?:\/|$)/.test(normalizedPath)) {
    return redirect(normalizedPath.replace(/^\/admin\/*/, "/") || "/dashboard");
  }
  if (/^\/users(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN") return redirect("/dashboard");
  if (/^\/backups(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN") return redirect(home);
  if (/^\/api\/admin\/(?:backups|system-health)(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN") return NextResponse.json({error:"Forbidden"},{status:403});
  if (/^\/api\/admin\/performance(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN" && user.role !== "NURSE") return NextResponse.json({error:"Forbidden"},{status:403});
  if (/^\/performance(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN" && user.role !== "NURSE") {
    return redirect(home);
  }
  // Medical documents and system administration are restricted to administrators.
  if (/^\/(?:medical-documents|system-health)(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN") {
    return redirect(home);
  }
  // Administrative management screens are not exposed to NURSE users (VIEWER keeps read-only access).
  if (/^\/(?:schedules|medications|recipes|report)(?:\/|$)/.test(normalizedPath) && user.role === "NURSE") {
    return redirect(home);
  }
  if (/^\/api\/medical-documents(?:\/|$)/.test(normalizedPath) && user.role !== "ADMIN") {
    return NextResponse.json({ error: "دسترسی به اسناد پزشکی برای این نقش مجاز نیست." }, { status: 403 });
  }
  // HR & Payroll is strictly restricted to ADMIN and NURSE accounts; never VIEWER.
  if (/^\/hr(?:\/|$)/.test(normalizedPath) && user.role === "VIEWER") {
    return redirect(home);
  }
  if (/^\/api\/hr(?:\/|$)/.test(normalizedPath) && user.role === "VIEWER") {
    return NextResponse.json({ error: "دسترسی به بخش منابع انسانی برای این نقش مجاز نیست." }, { status: 403 });
  }

  // All authenticated users can manage timers. The notes endpoint checks
  // VIEWER submissions separately and only accepts the required DVT photo.
  const timerAction = request.method === "POST" &&
    ["/api/nurse/dvt-timer", "/api/nurse/notes"].includes(normalizedPath);
  if (user.role === "VIEWER" && (api || normalizedPath.startsWith("/api/")) && mutation && !timerAction) {
    return NextResponse.json({ error: "اجازهٔ تغییر اطلاعات را ندارید." }, { status: 403 });
  }
  const response = NextResponse.next();
  if (api) response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image$).*)"],
};
