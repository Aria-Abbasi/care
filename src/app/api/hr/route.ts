import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { change, HrError, profile, revealBankAccount } from "@/lib/hr";

const NO_STORE = { "Cache-Control": "private, no-store" };

function validHostHeader(value: string | null | undefined): string | null {
  const host = value?.split(",")[0]?.trim();
  if (!host) return null;
  if (!/^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(host)) return null;
  return host;
}

function expectedOrigin(r: NextRequest): string {
  const configured = process.env.CARE_PUBLIC_ORIGIN?.trim();
  if (configured) {
    return new URL(configured).origin;
  }
  const forwardedHost = validHostHeader(r.headers.get("x-forwarded-host"));
  const directHost = validHostHeader(r.headers.get("host"));
  const host =
    process.env.CARE_TRUST_PROXY === "1"
      ? forwardedHost || directHost
      : directHost || forwardedHost;
  const forwardedProto = r.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const rawProto =
    forwardedProto || r.nextUrl.protocol.replace(/:$/, "").toLowerCase();
  const proto = rawProto === "https" ? "https" : "http";
  if (host) return `${proto}://${host}`;
  return r.nextUrl.origin;
}

function jsonBigInt(data: unknown, status = 200) {
  return NextResponse.json(
    JSON.parse(
      JSON.stringify(data, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    ),
    { status, headers: NO_STORE },
  );
}

export async function GET(r: NextRequest) {
  const u = await getUserFromRequest(r);
  if (!u) return new Response(null, { status: 401, headers: NO_STORE });
  if (u.role === "VIEWER") {
    return NextResponse.json(
      { error: "دسترسی به بخش منابع انسانی برای این نقش مجاز نیست" },
      { status: 403, headers: NO_STORE },
    );
  }
  const previewMonth = r.nextUrl.searchParams.get("previewMonth") || undefined;
  const p = await profile(
    u,
    r.nextUrl.searchParams.get("id") || "",
    previewMonth,
  );
  return jsonBigInt(p, p ? 200 : 404);
}

export async function POST(r: NextRequest) {
  const u = await getUserFromRequest(r);
  if (!u) return new Response(null, { status: 401, headers: NO_STORE });
  if (u.role === "VIEWER") {
    return NextResponse.json(
      { error: "دسترسی به بخش منابع انسانی برای این نقش مجاز نیست" },
      { status: 403, headers: NO_STORE },
    );
  }
  const origin = r.headers.get("origin");
  if (!origin || origin !== expectedOrigin(r)) {
    return new Response(null, { status: 403, headers: NO_STORE });
  }

  let path = "/hr?error=1";
  let form: FormData | null = null;
  const wantsHtml = Boolean(r.headers.get("accept")?.includes("text/html"));

  try {
    form = await r.formData();
    const headerIdem = r.headers.get("idempotency-key")?.trim();
    if (headerIdem && !form.get("idempotencyKey")) {
      form.set("idempotencyKey", headerIdem);
    }

    const action = String(form.get("action") || "").trim();
    if (action === "revealBank") {
      const personId = String(form.get("personId") || "").trim();
      const accountId = String(form.get("target") || "").trim();
      const revealed = await revealBankAccount(u, personId, accountId);
      return jsonBigInt(revealed, 200);
    }

    const personId = await change(u, form);
    if (!wantsHtml) {
      return jsonBigInt({ ok: true, personId }, 200);
    }
    path = "/hr?id=" + encodeURIComponent(personId);
  } catch (e) {
    const status = e instanceof HrError ? e.status : 400;
    const message =
      e instanceof HrError
        ? e.message
        : "ثبت نشد. اطلاعات، دسترسی و وضعیت پرونده را بررسی کنید.";
    const code = e instanceof HrError ? e.code : "INVALID_HR_OPERATION";

    if (!wantsHtml) {
      return NextResponse.json({ error: message, code }, { status, headers: NO_STORE });
    }
    const rawId = form?.get("personId");
    const params = new URLSearchParams();
    if (typeof rawId === "string" && /^[a-zA-Z0-9_-]+$/.test(rawId)) {
      params.set("id", rawId);
    }
    params.set("error", "1");
    params.set("msg", message);
    path = "/hr?" + params.toString();
  }
  return new Response(null, { status: 303, headers: { Location: path, ...NO_STORE } });
}
