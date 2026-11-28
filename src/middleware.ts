import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtVerify } from "jose";
import type { AuthUser } from "@/lib/auth";

const JWT_SECRET_VALUE = process.env.JWT_SECRET;
if (!JWT_SECRET_VALUE) {
  throw new Error("JWT_SECRET environment variable is required");
}
const JWT_SECRET = new TextEncoder().encode(JWT_SECRET_VALUE);

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Static assets, public resources, sw.js, and the health probe. Use exact
  // matches or prefix+slash so "/api/healthz" and "/uploads-evil" stay protected.
  if (
    pathname === "/_next" ||
    pathname.startsWith("/_next/") ||
    pathname === "/uploads" ||
    pathname.startsWith("/uploads/") ||
    pathname === "/api/health" ||
    pathname.startsWith("/api/health/") ||
    pathname === "/sw.js" ||
    pathname === "/favicon.ico" ||
    pathname === "/manifest.json" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/apple-touch-icon.png" ||
    /^\/(?:icon(?:-\d+)?|icon-maskable-\d+)\.png$/.test(pathname)
  ) {
    return NextResponse.next();
  }

  // Allow login/logout API routes without authentication
  if (
    pathname === "/api/auth/login" ||
    pathname.startsWith("/api/auth/login/") ||
    pathname === "/api/auth/logout" ||
    pathname.startsWith("/api/auth/logout/")
  ) {
    return NextResponse.next();
  }

  const token = request.cookies.get("care_token")?.value;

  // If user is accessing /login while already authenticated, redirect to their role home
  if (pathname === "/login" || pathname.startsWith("/login/")) {
    if (token) {
      try {
        const { payload } = await jwtVerify(token, JWT_SECRET);
        const role = payload.role as AuthUser["role"];
        const from = request.nextUrl.searchParams.get("from");

        // If a redirect destination was passed and user has access
        if (from && from.startsWith("/") && !from.startsWith("//") && !from.startsWith("/login")) {
          return NextResponse.redirect(new URL(from, request.url));
        }

        // Default home redirect by role
        if (role === "ADMIN" || role === "VIEWER") {
          return NextResponse.redirect(new URL("/dashboard", request.url));
        } else {
          return NextResponse.redirect(new URL("/nurse/timeline", request.url));
        }
      } catch {
        // Invalid or expired token, proceed to login page
        return NextResponse.next();
      }
    }
    return NextResponse.next();
  }

  // Redirect legacy /admin/* routes to flat /* routes
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    const target = pathname.replace(/^\/admin/, "") || "/dashboard";
    return NextResponse.redirect(new URL(target, request.url));
  }

  if (!token) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", pathname);
    return NextResponse.redirect(loginUrl);
  }

  try {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    const role = payload.role as AuthUser["role"];

    // Root path redirects to appropriate role home
    if (pathname === "/") {
      if (role === "ADMIN" || role === "VIEWER") {
        return NextResponse.redirect(new URL("/dashboard", request.url));
      } else {
        return NextResponse.redirect(new URL("/nurse/timeline", request.url));
      }
    }

    // Protect users management route (ADMIN only)
    if ((pathname === "/users" || pathname.startsWith("/users/")) && role !== "ADMIN") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }

    // Enforce read-only constraint for VIEWER: cannot change or mutate any data
    if (role === "VIEWER" && ["POST", "PUT", "DELETE", "PATCH"].includes(request.method)) {
      if (pathname !== "/api/auth/logout" && pathname.startsWith("/api/")) {
        return NextResponse.json(
          { error: "کاربر با دسترسی مشاهده‌کننده فقط امکان مشاهده اطلاعات را دارد و مجاز به تغییر نیست." },
          { status: 403 }
        );
      }
    }

    // Set user headers for downstream server components
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-user-id", payload.id as string);
    requestHeaders.set("x-user-role", role);
    requestHeaders.set("x-user-name", encodeURIComponent(payload.fullName as string));

    return NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
  } catch {
    // API clients must get a JSON 401, not an HTML redirect
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js).*)",
  ],
};
