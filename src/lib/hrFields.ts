import { ageFromIso, parseHrDate, tehranTodayIso } from "./hrCalendar";
import { check, HrError } from "./hrError";
export { check, HrError } from "./hrError";
export {
  TOMAN_TO_RIAL,
  HR_DISPLAY_CURRENCY,
  HR_STORAGE_CURRENCY,
  normalizeDigits,
  toPersianDigitsStr,
  parseTomanToRial,
  rialToTomanExact,
  rialToTomanString,
  formatToman,
  formatRial,
} from "./hrMoney";
export {
  JALALI_MONTH_NAMES,
  tehranTodayIso,
  tehranTodayJalali,
  tehranTodayJalaliMonth,
  isValidIsoDate,
  parseHrDate,
  isoToJalaliDisplay,
  isoToJalaliAscii,
  isoToJalaliMonthKey,
  isJalaliMonthKey,
  isLegacyGregorianMonthKey,
  parseJalaliMonth,
  isJalaliLeapYear,
  jalaliMonthInfo,
  addJalaliMonths,
  formatPeriodLabel,
  periodBounds,
  enumerateIsoDays,
  diffDaysInclusive,
  ageFromIso,
  recentJalaliMonths,
} from "./hrCalendar";

export function field(f: FormData, k: string, optional = false): string {
  const s = f.get(k) ?? "";
  check(
    typeof s === "string" && s.length <= 400 && (optional || s.trim().length > 0),
    400,
    `مقدار فیلد ${k} نامعتبر یا خالی است`,
    "INVALID_FIELD",
  );
  return s.trim();
}

export function date(f: FormData, k: string, label = "تاریخ"): string {
  return parseHrDate(field(f, k), label);
}

export function today(): string {
  return tehranTodayIso();
}

export function age(birthIso: string): number {
  return ageFromIso(birthIso);
}
