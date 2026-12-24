import { HrError } from "./hrError";

/**
 * Centralized monetary conversion layer for Care HR & Payroll.
 *
 * Canonical storage unit: integer Iranian RIAL (BigInt).
 * User-facing input/output unit: Iranian TOMAN (1 تومان = 10 ریال).
 *
 * Zero floating-point arithmetic is ever used. Historical Rial records
 * whose amount is not divisible by 10 preserve their exact Rial remainder
 * when formatted so precision is never silently truncated.
 */
export const TOMAN_TO_RIAL = 10n;
export const HR_DISPLAY_CURRENCY = "TOMAN" as const;
export const HR_STORAGE_CURRENCY = "RIAL" as const;

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

export function normalizeDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, (d) =>
    String(d.charCodeAt(0) - (d >= "۰" ? 0x06f0 : 0x0660)),
  );
}

export function toPersianDigitsStr(s: string): string {
  return s.replace(/\d/g, (d) => PERSIAN_DIGITS[+d]);
}

function groupDigits(absStr: string): string {
  return absStr.replace(/\B(?=(\d{3})+(?!\d))/g, "٬");
}

/**
 * Parse a user-supplied TOMAN string (Persian, Arabic, or ASCII digits,
 * with optional commas/Persian separators/spaces) into exact integer RIALS.
 * Rejects decimals, negative signs (unless allowNegative), or invalid digits.
 */
export function parseTomanToRial(
  raw: string,
  options: { allowZero?: boolean; allowNegative?: boolean; fieldLabel?: string } = {},
): bigint {
  const { allowZero = false, allowNegative = false, fieldLabel = "مبلغ" } = options;
  const normalized = normalizeDigits(raw.trim()).replace(/[,٬_\s\u200c]+/g, "");
  const cleaned = normalized.replace(/^−/, "-");
  const pattern = allowNegative ? /^-?\d{1,15}$/ : /^\d{1,15}$/;
  if (!pattern.test(cleaned)) {
    throw new HrError(
      400,
      `${fieldLabel} باید عدد صحیح معتبر به تومان باشد`,
      "INVALID_MONEY",
    );
  }
  const toman = BigInt(cleaned);
  if (!allowNegative && toman < 0n) {
    throw new HrError(400, `${fieldLabel} نمی‌تواند منفی باشد`, "INVALID_MONEY");
  }
  if (!allowZero && toman === 0n) {
    throw new HrError(400, `${fieldLabel} باید بزرگ‌تر از صفر باشد`, "INVALID_MONEY");
  }
  return toman * TOMAN_TO_RIAL;
}

/**
 * Exact integer decomposition of Rials into whole Toman plus remainder Rials.
 * Sign is preserved on both toman and remainderRial (JS BigInt truncates toward zero).
 */
export function rialToTomanExact(rial: bigint | number | string): {
  toman: bigint;
  remainderRial: bigint;
  rial: bigint;
} {
  const value = typeof rial === "bigint" ? rial : BigInt(rial);
  return {
    toman: value / TOMAN_TO_RIAL,
    remainderRial: value % TOMAN_TO_RIAL,
    rial: value,
  };
}

/**
 * Format stored integer Rials as human-readable Persian TOMAN.
 * Preserves exact Rial remainder if a historical record is not divisible by 10.
 */
export function formatToman(
  rial: bigint | number | string,
  options: { withUnit?: boolean; signed?: boolean } = {},
): string {
  const { withUnit = true, signed = false } = options;
  const n = typeof rial === "bigint" ? rial : BigInt(rial);
  const sign = n < 0n ? "−" : signed && n > 0n ? "+" : "";
  const abs = n < 0n ? -n : n;
  const toman = abs / TOMAN_TO_RIAL;
  const rem = abs % TOMAN_TO_RIAL;
  const tomanStr = toPersianDigitsStr(groupDigits(toman.toString()));
  if (rem !== 0n) {
    const remStr = toPersianDigitsStr(rem.toString());
    return `${sign}${tomanStr} تومان و ${remStr} ریال`;
  }
  return withUnit ? `${sign}${tomanStr} تومان` : `${sign}${tomanStr}`;
}

/**
 * Format stored integer Rials as plain ASCII Toman string for JSON / form defaults.
 * Note: For non-divisible historical rial records, returns integer toman string
 * while remainder is exposed separately via rialToTomanExact.
 */
export function rialToTomanString(rial: bigint | number | string): string {
  const { toman, remainderRial } = rialToTomanExact(rial);
  if (remainderRial === 0n) return toman.toString();
  const absRial = (typeof rial === "bigint" ? rial : BigInt(rial)) < 0n
    ? -(typeof rial === "bigint" ? rial : BigInt(rial))
    : (typeof rial === "bigint" ? rial : BigInt(rial));
  const sign = (typeof rial === "bigint" ? rial : BigInt(rial)) < 0n ? "-" : "";
  return `${sign}${absRial / 10n}.${absRial % 10n}`;
}

/**
 * Legacy helper retained for Rial-level debugging/compatibility.
 */
export function formatRial(v: bigint | number | string): string {
  const n = typeof v === "bigint" ? v : BigInt(v);
  const abs = n < 0n ? -n : n;
  return (n < 0n ? "−" : "") + toPersianDigitsStr(groupDigits(abs.toString()));
}
