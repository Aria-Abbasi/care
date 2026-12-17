import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import packageJson from "../../../../package.json";

// Never cache a liveness/database probe.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function GET() {
  const startedAt = Date.now();
  const uptimeSeconds = Math.round(process.uptime());
  const base = {
    app: "care-web",
    version: packageJson.version,
    uptime: uptimeSeconds,
    uptimeSeconds,
    timestamp: new Date().toISOString(),
  };

  try {
    await prisma.$queryRaw`SELECT timerId FROM TimerEvent LIMIT 1`;
    await prisma.$queryRaw`SELECT deletedAt FROM ClinicalNote LIMIT 1`;
    return NextResponse.json(
      {
        ...base,
        status: "ok",
        db: { status: "up", latencyMs: Date.now() - startedAt },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Health check database ping failed:", error);
    return NextResponse.json(
      {
        ...base,
        status: "error",
        db: { status: "down" },
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}
