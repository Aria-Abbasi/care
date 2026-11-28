/**
 * Medication code (کد دارو) helpers.
 *
 * Every medication gets an auto-generated sequential numeric code that is written on the box at home.
 * Caregivers may not be able to read medication names reliably, so the code is always shown BEFORE
 * the medication name, everywhere the name appears (cards, nurse timeline, schedules, reports...).
 *
 * The code is stored in the legacy `Medication.boxNumber` column.
 */

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** Convert every Persian (۰-۹) and Arabic-Indic (٠-٩) digit to its Latin (0-9) form.
 *  Codes are stored and generated in Latin digits; Persian digits are display-only. */
export function normalizeDigits(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

function toFa(s: string): string {
  return s.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

/** Latin-digit form of a stored code (handles legacy Persian/Arabic-Indic digits). */
function toEn(s: string): string {
  return normalizeDigits(s);
}

type MedLike = { nameFa: string; boxNumber?: string | null; dosage?: string | null };

/** "۱۲" for a medication code (Persian digits for display), or "" if none.
 *  Storage/generation always uses Latin digits — see nextMedicationCode. */
export function formatMedCode(code?: string | null): string {
  const c = normalizeDigits(code || "").trim();
  return c ? toFa(c) : "";
}

/** Code-first display name, e.g. "کد ۱۲ - متفورمین ۵۰۰". */
export function formatMedName(med: MedLike, opts: { withDosage?: boolean } = {}): string {
  const code = formatMedCode(med.boxNumber);
  let name = med.nameFa.trim();
  if (opts.withDosage && med.dosage?.trim()) name += ` - ${med.dosage.trim()}`;
  return code ? `کد ${code} - ${name}` : name;
}

/**
 * Next sequential code = highest numeric code + 1.
 * Existing Persian/Arabic-Indic digits are normalized to Latin first, and the
 * returned code is always Latin digits (what gets persisted and compared against
 * the unique Medication.boxNumber column). If the computed candidate is already
 * taken (legacy rows with inconsistent codes), the next free number is returned.
 */
export async function nextMedicationCode(db: {
  medication: { findMany: (args: any) => Promise<{ boxNumber: string | null }[]> };
}): Promise<string> {
  const rows = await db.medication.findMany({
    where: { boxNumber: { not: null } },
    select: { boxNumber: true },
  });
  const used = new Set<number>();
  let max = 0;
  for (const r of rows) {
    const normalized = toEn(r.boxNumber || "").trim();
    const match = normalized.match(/^\d+/); // code is the leading integer
    if (!match) continue;
    const n = parseInt(match[0], 10);
    if (isNaN(n) || n <= 0) continue;
    used.add(n);
    if (n > max) max = n;
  }
  let next = max + 1;
  while (used.has(next)) next++;
  return String(next);
}
