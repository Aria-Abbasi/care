import moment from "jalali-moment";
import "moment-timezone";
import { HrError } from "./hrError";
import { normalizeDigits, toPersianDigitsStr } from "./hrMoney";
import { TEHRAN_TZ, isoToJalali, jalaliToISO } from "./jalali";

export const JALALI_MONTH_NAMES = [
  "فروردین",
  "اردیبهشت",
  "خرداد",
  "تیر",
  "مرداد",
  "شهریور",
  "مهر",
  "آبان",
  "آذر",
  "دی",
  "بهمن",
  "اسفند",
] as const;

export interface JalaliMonthInfo {
  /** Canonical key "jYYYY-jMM", e.g. "1404-01". */
  key: string;
  jYear: number;
  jMonth: number; // 1..12
  monthNameFa: string;
  labelFa: string; // e.g. "فروردین ۱۴۰۴"
  daysInMonth: number; // 29, 30, or 31
  isLeapYear: boolean;
  /** Inclusive Gregorian ISO start date (YYYY-MM-DD). */
  startIso: string;
  /** Inclusive Gregorian ISO end date (YYYY-MM-DD). */
  endIso: string;
  startJalali: string; // Persian digits e.g. ۱۴۰۴/۰۱/۰۱
  endJalali: string; // Persian digits e.g. ۱۴۰۴/۰۱/۳۱
}

/** Current Gregorian calendar day in Asia/Tehran as YYYY-MM-DD. */
export function tehranTodayIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TEHRAN_TZ }).format(now);
}

/** Current Jalali date in Asia/Tehran as Persian digits jYYYY/jMM/jDD. */
export function tehranTodayJalali(now: Date = new Date()): string {
  return isoToJalali(tehranTodayIso(now));
}

/** Current Jalali month in Asia/Tehran as canonical ASCII "jYYYY-jMM". */
export function tehranTodayJalaliMonth(now: Date = new Date()): string {
  const iso = tehranTodayIso(now);
  return isoToJalaliMonthKey(iso);
}

/** Validate a strict Gregorian ISO date YYYY-MM-DD (no rollover like Feb 30). */
export function isValidIsoDate(iso: string): boolean {
  if (!/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Parse a user-supplied HR date in either:
 * - Jalali format: "1404/01/15", "1404-01-15", "۱۴۰۴/۰۱/۱۵", "۱۴۰۴-۰۱-۱۵"
 * - Canonical Gregorian ISO: "2025-04-04"
 *
 * Year 1200..1599 is strictly interpreted as Jalali; year 1900..2199 as Gregorian.
 * Never confuses Persian and Gregorian calendars or silently rolls invalid days.
 */
export function parseHrDate(raw: string, fieldLabel = "تاریخ"): string {
  const s = normalizeDigits(raw.trim());
  const match = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!match) {
    throw new HrError(400, `${fieldLabel} نامعتبر است`, "INVALID_DATE");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year >= 1200 && year <= 1599) {
    const iso = jalaliToISO(year, month, day);
    if (!iso || !isValidIsoDate(iso)) {
      throw new HrError(
        400,
        `${fieldLabel} شمسی نامعتبر است`,
        "INVALID_JALALI_DATE",
      );
    }
    return iso;
  }

  if (year >= 1900 && year <= 2199) {
    const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (!isValidIsoDate(iso)) {
      throw new HrError(
        400,
        `${fieldLabel} میلادی نامعتبر است`,
        "INVALID_ISO_DATE",
      );
    }
    return iso;
  }

  throw new HrError(400, `${fieldLabel} خارج از بازه مجاز است`, "INVALID_DATE");
}

/** Convert a Gregorian ISO YYYY-MM-DD to Jalali display "۱۴۰۴/۰۱/۱۵". */
export function isoToJalaliDisplay(iso: string | null | undefined): string {
  if (!iso) return "";
  return isoToJalali(iso);
}

/** Convert a Gregorian ISO YYYY-MM-DD to ASCII Jalali "1404/01/15". */
export function isoToJalaliAscii(iso: string): string {
  return normalizeDigits(isoToJalali(iso));
}

/** Convert a Gregorian ISO YYYY-MM-DD to its canonical Jalali month key "jYYYY-jMM". */
export function isoToJalaliMonthKey(iso: string): string {
  if (!isValidIsoDate(iso)) {
    throw new HrError(400, "تاریخ نامعتبر است", "INVALID_DATE");
  }
  const jAscii = isoToJalaliAscii(iso); // "1404/01/15"
  const [jy, jm] = jAscii.split("/");
  return `${jy}-${jm}`;
}

/** Check whether a period key is a canonical Jalali month "13xx-MM" or "14xx-MM" or "15xx-MM". */
export function isJalaliMonthKey(month: string): boolean {
  return /^1[345]\d{2}-(0[1-9]|1[0-2])$/.test(month);
}

/** Check whether a period key is a legacy Gregorian month "19xx-MM" or "20xx-MM". */
export function isLegacyGregorianMonthKey(month: string): boolean {
  return /^(?:19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(month);
}

/**
 * Parse a Jalali payroll month input such as "1404-01", "1404/01", "۱۴۰۴/۱", "۱۴۰۴-۱۲"
 * into canonical ASCII "jYYYY-jMM".
 */
export function parseJalaliMonth(raw: string): string {
  const s = normalizeDigits(raw.trim());
  const match = s.match(/^(1[345]\d{2})[/-](0?[1-9]|1[0-2])$/);
  if (!match) {
    throw new HrError(
      400,
      "ماه حقوقی باید به فرمت شمسی معتبر باشد (مثلاً ۱۴۰۴/۰۱)",
      "INVALID_JALALI_MONTH",
    );
  }
  return `${match[1]}-${match[2].padStart(2, "0")}`;
}

/** Check if a Jalali year is a leap year (Esfand has 30 days). */
export function isJalaliLeapYear(jYear: number): boolean {
  return (moment as unknown as { jDaysInMonth: (y: number, m: number) => number }).jDaysInMonth(jYear, 11) === 30;
}

/** Return exact Jalali month metadata, including real 29/30/31-day length and ISO bounds. */
export function jalaliMonthInfo(rawMonth: string): JalaliMonthInfo {
  const key = parseJalaliMonth(rawMonth);
  const [yStr, mStr] = key.split("-");
  const jYear = Number(yStr);
  const jMonth = Number(mStr);
  const daysInMonth = (
    moment as unknown as { jDaysInMonth: (y: number, m: number) => number }
  ).jDaysInMonth(jYear, jMonth - 1);
  if (![29, 30, 31].includes(daysInMonth)) {
    throw new HrError(400, "طول ماه شمسی نامعتبر است", "INVALID_JALALI_MONTH");
  }
  const startIso = jalaliToISO(jYear, jMonth, 1);
  const endIso = jalaliToISO(jYear, jMonth, daysInMonth);
  if (!startIso || !endIso) {
    throw new HrError(400, "تبدیل تاریخ ماه شمسی ناموفق بود", "INVALID_JALALI_MONTH");
  }
  const monthNameFa = JALALI_MONTH_NAMES[jMonth - 1];
  const labelFa = `${monthNameFa} ${toPersianDigitsStr(String(jYear))}`;
  return {
    key,
    jYear,
    jMonth,
    monthNameFa,
    labelFa,
    daysInMonth,
    isLeapYear: isJalaliLeapYear(jYear),
    startIso,
    endIso,
    startJalali: isoToJalaliDisplay(startIso),
    endJalali: isoToJalaliDisplay(endIso),
  };
}

/** Add `delta` Jalali months to a canonical Jalali month key (handles year transitions). */
export function addJalaliMonths(jMonthKey: string, delta: number): string {
  const key = parseJalaliMonth(jMonthKey);
  const [y, m] = key.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const nextY = Math.floor(total / 12);
  const nextM = ((total % 12) + 12) % 12 + 1;
  return `${nextY}-${String(nextM).padStart(2, "0")}`;
}

/** Format a period key (Jalali "1404-01" or legacy Gregorian "2024-01") for display. */
export function formatPeriodLabel(month: string): string {
  if (isJalaliMonthKey(month)) {
    return jalaliMonthInfo(month).labelFa;
  }
  if (isLegacyGregorianMonthKey(month)) {
    return `${toPersianDigitsStr(month)} (دوره میلادی قدیمی)`;
  }
  return toPersianDigitsStr(month);
}

/** Return exact start/end Gregorian ISO bounds for either a Jalali or legacy Gregorian month. */
export function periodBounds(month: string): {
  startIso: string;
  endIso: string;
  daysInMonth: number;
  isJalali: boolean;
} {
  if (isJalaliMonthKey(month)) {
    const info = jalaliMonthInfo(month);
    return {
      startIso: info.startIso,
      endIso: info.endIso,
      daysInMonth: info.daysInMonth,
      isJalali: true,
    };
  }
  if (isLegacyGregorianMonthKey(month)) {
    const [y, m] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      startIso: `${month}-01`,
      endIso: `${month}-${String(lastDay).padStart(2, "0")}`,
      daysInMonth: lastDay,
      isJalali: false,
    };
  }
  throw new HrError(400, "دوره حقوقی نامعتبر است", "INVALID_PERIOD");
}

/**
 * Enumerate every Gregorian ISO calendar day in [startIso, endIso] inclusively
 * using pure UTC calendar arithmetic so DST shifts never skip or duplicate a day.
 */
export function enumerateIsoDays(startIso: string, endIso: string): string[] {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) {
    throw new HrError(400, "بازه تاریخ نامعتبر است", "INVALID_DATE_RANGE");
  }
  if (startIso > endIso) return [];
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  const days: string[] = [];
  while (cur <= end) {
    const dt = new Date(cur);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    days.push(`${y}-${m}-${d}`);
    cur += 86400000;
  }
  return days;
}

/** Exact inclusive count of calendar days between two Gregorian ISO dates. */
export function diffDaysInclusive(startIso: string, endIso: string): number {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) {
    throw new HrError(400, "بازه تاریخ نامعتبر است", "INVALID_DATE_RANGE");
  }
  if (startIso > endIso) return 0;
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000) + 1;
}

/** Compute completed age in years as of today in Asia/Tehran. */
export function ageFromIso(birthIso: string, now: Date = new Date()): number {
  const today = tehranTodayIso(now);
  return (
    +today.slice(0, 4) -
    +birthIso.slice(0, 4) -
    Number(today.slice(5) < birthIso.slice(5))
  );
}

/** List recent Jalali months (default: 12 months back + current month) for UI selectors. */
export function recentJalaliMonths(count = 13, now: Date = new Date()): JalaliMonthInfo[] {
  const cur = tehranTodayJalaliMonth(now);
  const result: JalaliMonthInfo[] = [];
  for (let i = 0; i < count; i++) {
    result.push(jalaliMonthInfo(addJalaliMonths(cur, -i)));
  }
  return result;
}
