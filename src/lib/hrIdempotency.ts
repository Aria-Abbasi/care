import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { HrError } from "./hrFields";

const IGNORED_KEYS = new Set(["idempotencyKey"]);

export function extractIdempotencyKey(f: FormData): string | null {
  const raw = f.get("idempotencyKey");
  if (raw == null || raw === "") return null;
  if (typeof raw !== "string") {
    throw new HrError(400, "کلید یکتای درخواست نامعتبر است", "INVALID_IDEMPOTENCY_KEY");
  }
  const key = raw.trim();
  if (!key) return null;
  if (key.length > 128 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new HrError(400, "کلید یکتای درخواست نامعتبر است", "INVALID_IDEMPOTENCY_KEY");
  }
  return key;
}

export function computePayloadHash(action: string, f: FormData): string {
  const entries: [string, string][] = [];
  for (const [k, v] of f.entries()) {
    if (IGNORED_KEYS.has(k)) continue;
    entries.push([k, typeof v === "string" ? v.trim() : ""]);
  }
  entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return createHash("sha256")
    .update(JSON.stringify({ action, entries }))
    .digest("hex");
}

export async function checkIdempotency(
  db: Prisma.TransactionClient,
  actor: string,
  action: string,
  clientKey: string | null,
  payloadHash: string,
): Promise<{ personId: string; targetId: string } | null> {
  if (!clientKey) return null;
  const scopedKey = `${actor}:${clientKey}`;
  const existing = await db.hrIdempotency.findUnique({
    where: { key: scopedKey },
  });
  if (!existing) return null;
  if (existing.action !== action || existing.payloadHash !== payloadHash) {
    throw new HrError(
      409,
      "این کلید یکتا قبلاً با اطلاعات متفاوت استفاده شده است",
      "IDEMPOTENCY_CONFLICT",
    );
  }
  return { personId: existing.personId, targetId: existing.targetId };
}

export async function recordIdempotency(
  db: Prisma.TransactionClient,
  actor: string,
  action: string,
  clientKey: string | null,
  payloadHash: string,
  personId: string,
  targetId: string,
): Promise<void> {
  if (!clientKey) return;
  const scopedKey = `${actor}:${clientKey}`;
  await db.hrIdempotency.create({
    data: {
      key: scopedKey,
      actor,
      action,
      personId,
      payloadHash,
      targetId,
    },
  });
}
