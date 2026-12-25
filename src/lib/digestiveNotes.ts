import type { VitalLog } from "@prisma/client";
import { toPersianDigits } from "./jalali";

export type DigestiveRecord = Pick<VitalLog, "type" | "bowelGrade" | "laxativeGiven" | "extraData" | "valueText">;

const grades = new Map([
  ["partial", "جزئی"], ["1_plus", "۱ مثبت (+)"], ["2_plus", "۲ مثبت (++)"],
  ["3_plus", "۳ مثبت (+++)"], ["normal", "طبیعی"],
]);

export function isDigestive(type: string) {
  return type === "bowel_movement" || type === "laxative";
}

export function formatLaxativeAmount(metadata: Record<string, unknown>): string {
  const rawAmount = metadata.amount;
  const rawUnit = typeof metadata.unit === "string" ? metadata.unit.trim() : "";
  if (rawAmount === undefined || rawAmount === null || rawAmount === "") return "";
  const num = Number(rawAmount);
  if (Number.isFinite(num) && num >= 0) {
    return rawUnit ? `${toPersianDigits(num)} ${rawUnit}` : toPersianDigits(num);
  }
  const str = String(rawAmount).trim();
  if (!str) return "";
  return rawUnit ? `${toPersianDigits(str)} ${rawUnit}` : toPersianDigits(str);
}

export function digestiveText(vital: DigestiveRecord, input: string | null | undefined, taskNotes?: string | null) {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(vital.extraData ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed;
  } catch { /* Older records may have free text instead of JSON. */ }

  const laxative = vital.laxativeGiven?.trim();
  const amountLabel = vital.type === "laxative" ? formatLaxativeAmount(metadata) : "";
  const grade = grades.get(vital.bowelGrade ?? "") || vital.bowelGrade || "ثبت نشده";
  const label = vital.type === "laxative"
    ? "مصرف ملین: " + (laxative || "نام ثبت نشده") + (amountLabel ? ` (${amountLabel})` : "")
    : "کارکرد روده: " + grade + (laxative ? " (ملین: " + laxative + ")" : "");
  // Older edits replaced TaskLog.notes with the free text alone (including null on clear).
  const oldEdit = taskNotes !== undefined && !/^(مصرف ملین|کارکرد روده):/.test(taskNotes ?? "");
  const legacyText = vital.valueText?.trim() || "";
  const fallback = /^(مصرف ملین|کارکرد روده):/.test(legacyText)
    ? legacyText.split(" - توضیحات: ").slice(1).join(" - توضیحات: ") : legacyText;
  const previous = oldEdit ? taskNotes : typeof metadata.notes === "string"
    ? metadata.notes : fallback;
  const note = (input === undefined ? previous : input)?.trim() || "";
  const summary = label + (note ? " - توضیحات: " + note : "");
  return { summary, note, amountLabel, metadata: { ...metadata, notes: note || undefined } };
}
