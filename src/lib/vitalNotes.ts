import type { VitalLog } from "@prisma/client";
import { formatDurationFa } from "./duration";

export type CardVital = Pick<VitalLog, "type" | "valueNum" | "valueText" | "systolic" | "diastolic" | "mealTag" | "extraData">;

export function vitalMetadata(vital: CardVital): Record<string, unknown> {
  try {
    const value = JSON.parse(vital.extraData ?? "null");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Legacy records may contain plain text. */ }
  return {};
}

export function vitalSummary(vital: CardVital, taskNotes?: string | null, editedNote?: string | null) {
  const metadata = vitalMetadata(vital);
  const color = typeof metadata.color === "string" ? metadata.color.trim() : "";
  const n = vital.valueNum ?? "ثبت نشده";
  const labels: Record<string, string> = {
    blood_sugar: `قند خون: ${n} mg/dL${vital.mealTag ? ` (${vital.mealTag})` : ""}`,
    blood_pressure: `فشار خون: ${vital.systolic ?? "—"}/${vital.diastolic ?? "—"} mmHg`,
    water_intake: `مصرف مایعات: ${n} cc`,
    urine_output: `تخلیه ادرار: ${n} cc${color ? ` (${color})` : ""}`,
    weight: `وزن: ${n} kg`,
    dvt_timer: vital.valueNum == null ? "مراقبت DVT: مدت ثبت نشده" : `مراقبت DVT: ${formatDurationFa(vital.valueNum)} بالا بردن پا`,
  };
  const base = labels[vital.type] ?? "";
  const stored = taskNotes?.trim() ?? "";
  const valueText = vital.valueText?.trim() ?? "";
  // Older clients sent formatted measurements as valueText. Keep actual free text.
  const generated = /^(?:آب مصرفی [\d.]+ سی سی|تخلیه ادرار [\d.]+ سی سی(?: - .*)?|قند خون [\d.]+(?: \([^)]*\))?|فشار خون [\d.]+\/[\d.]+)$/;
  let note = typeof metadata.notes === "string" ? metadata.notes.trim() : "";
  if (typeof metadata.notes !== "string") {
    if (stored.startsWith(base + " - ") && base) note = stored.slice(base.length + 3).trim();
    else if (stored && stored !== base) {
      const oldPrefix = /^(?:قند خون: (?:[\d.]+|ثبت نشده|—|null) mg\/dL(?: \([^)]*\))?|فشار خون: (?:[\d.]+|ثبت نشده|—|null)\/(?:[\d.]+|ثبت نشده|—|null) mmHg|مصرف مایعات: (?:[\d.]+|ثبت نشده|—|null) cc|تخلیه ادرار: (?:[\d.]+|ثبت نشده|—|null) cc(?: \([^)]*\))?|وزن: (?:[\d.]+|ثبت نشده|—|null) kg)(?: - |$)/;
      note = oldPrefix.test(stored) ? stored.replace(oldPrefix, "").trim() : stored;
    }
    else if (valueText && valueText !== base && valueText !== color && !generated.test(valueText)) note = valueText;
  }
  if (editedNote !== undefined) note = editedNote?.trim() ?? "";
  // Existing DVT completion text contains side information and should be retained.
  const summary = vital.type === "dvt_timer" && editedNote === undefined && stored
    ? stored : [base, note].filter(Boolean).join(" - ");
  return { summary, note, metadata: { ...metadata, notes: note } };
}

// Strip one generated DVT label only. A genuine clinical note may itself start
// with "فشار خون:" or include a dash, and must survive a duration-only edit.
export function timerNote(raw?: string | null) {
  return (raw ?? "").trim().replace(
    /^مراقبت DVT: (?:[۰-۹0-9]+ (?:ساعت|دقیقه|ثانیه)(?: و )?)+ بالا بردن پا(?:ی (?:راست|چپ)| \(سمت نامشخص\))?(?: - |$)/,
    ""
  );
}
