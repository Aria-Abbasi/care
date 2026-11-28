import moment from "jalali-moment";
import "moment-timezone";

export const TEHRAN_TZ = "Asia/Tehran";

// Helper returning a moment instance forced to Asia/Tehran timezone
export function tehranMoment(date?: string | Date | number | null): any {
  return (date ? (moment as any)(date) : (moment as any)()).tz(TEHRAN_TZ);
}

// Persian digits converter
export function toPersianDigits(n: number | string | null | undefined): string {
  if (n === null || n === undefined) return "";
  const str = String(n);
  const persianDigits = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  return str.replace(/[0-9]/g, (w) => persianDigits[+w]);
}

// Convert Persian/Arabic digits to English digits
export function toEnglishDigits(str: string | null | undefined): string {
  if (!str) return "";
  return str
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
}

const INVALID_DATE_LABEL = "—";

/** Normalize Persian/Arabic text before comparing it: removes ZWNJ/ZWJ and bidi
 *  marks (e.g. the ZWNJ in "یک‌شنبه") and unifies Arabic yeh/kaf with the Persian
 *  forms. Stored daysOfWeek values and moment's fa day names must both be passed
 *  through this before comparison — otherwise "یکشنبه" (with ZWNJ) never matches
 *  "یکشنبه" (without it). */
export function normalizePersianText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .replace(/\u064A/g, "\u06CC") // Arabic yeh -> Persian yeh
    .replace(/\u0649/g, "\u06CC") // alef maksura -> Persian yeh
    .replace(/\u0643/g, "\u06A9") // Arabic kaf -> Persian keheh
    .replace(/\s+/g, " ")
    .trim();
}

/** true when `date` is non-empty and parseable in the Tehran timezone. */
export function isValidDate(date: string | Date | number | null | undefined): boolean {
  if (date === null || date === undefined || date === "") return false;
  try {
    return tehranMoment(date).isValid();
  } catch {
    return false;
  }
}

/** Tehran moment for a valid input, otherwise null (so callers can show "—" instead
 *  of moment's "Invalid date" text). */
function safeMoment(date: string | Date | number): any | null {
  try {
    const m = tehranMoment(date);
    return m && m.isValid() ? m : null;
  } catch {
    return null;
  }
}

// Format date to Jalali YYYY/MM/DD in Tehran timezone
export function formatJalaliDate(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? toPersianDigits(m.locale("fa").format("jYYYY/jMM/jDD")) : INVALID_DATE_LABEL;
}

// Format time HH:mm in Tehran timezone
export function formatJalaliTime(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? toPersianDigits(m.locale("fa").format("HH:mm")) : INVALID_DATE_LABEL;
}

// Format datetime YYYY/MM/DD HH:mm in Tehran timezone
export function formatJalaliDateTime(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? toPersianDigits(m.locale("fa").format("jYYYY/jMM/jDD HH:mm")) : INVALID_DATE_LABEL;
}

// Format date with day name in Tehran timezone: شنبه ۲۸ شهریور ۱۴۰۵
export function formatJalaliLong(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? toPersianDigits(m.locale("fa").format("dddd jD jMMMM jYYYY")) : INVALID_DATE_LABEL;
}

// Relative time from now (e.g., ۳ ساعت پیش) in Tehran
export function formatJalaliFromNow(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? toPersianDigits(m.locale("fa").fromNow()) : INVALID_DATE_LABEL;
}

// Persian day name in Tehran timezone
export function getPersianDayName(date: string | Date | number | null | undefined): string {
  if (!date) return "";
  const m = safeMoment(date);
  return m ? m.locale("fa").format("dddd") : INVALID_DATE_LABEL;
}

// Today in Jalali YYYY/MM/DD in Tehran timezone (Persian digits, same as formatJalaliDate)
export function getJalaliToday(): string {
  return toPersianDigits(tehranMoment().locale("fa").format("jYYYY/jMM/jDD"));
}

// Check if schedule daysOfWeek matches a target date.
// Both sides are normalized (ZWNJ/ZWJ/bidi stripped, Arabic yeh/kaf mapped to
// Persian) before comparison, so "یک‌شنبه" (fa locale) also matches a stored
// "یکشنبه" and vice versa.
export function isScheduleActiveOnDay(daysOfWeek: string | null | undefined, date?: Date | string | null): boolean {
  if (!daysOfWeek || daysOfWeek === "ALL" || daysOfWeek.trim() === "") {
    return true;
  }
  const m = tehranMoment(date);
  if (!m || !m.isValid()) return false;

  const persianDay = normalizePersianText(m.locale("fa").format("dddd")); // e.g. "یک‌شنبه"
  const dayIndex = String(m.day()); // 0-6
  const englishDay = normalizePersianText(m.locale("en").format("dddd")).toUpperCase(); // e.g. "SUNDAY"

  const allowed = daysOfWeek.split(",").map((d) => normalizePersianText(d));
  return allowed.some((item) => {
    const normalized = normalizePersianText(item);
    return (
      normalized === dayIndex ||
      toEnglishDigits(normalized) === dayIndex ||
      normalized === persianDay ||
      normalized.toUpperCase() === englishDay ||
      normalized.toUpperCase() === "ALL"
    );
  });
}

/**
 * Get current Date in Tehran timezone.
 * @deprecated No callers today; kept for backwards compatibility. Prefer tehranMoment().
 */
export function getTehranNow(): Date {
  return new Date();
}

// Get start of today in Tehran timezone (as UTC Date object)
export function getTehranTodayStart(): Date {
  const m = tehranMoment().startOf("day");
  return m.toDate();
}

// Get end of today in Tehran timezone (as UTC Date object)
export function getTehranTodayEnd(): Date {
  const m = tehranMoment().endOf("day");
  return m.toDate();
}

/**
 * Get Tehran current time in "HH:mm" format (e.g. "20:48").
 * @deprecated No callers today; kept for backwards compatibility. Prefer tehranMoment().format("HH:mm").
 */
export function getTehranCurrentTime(): string {
  return tehranMoment().format("HH:mm");
}

// Human-readable Persian recurrence description
export function formatRecurrenceText(
  intervalUnit?: string | null,
  intervalValue?: number | null,
  targetTime?: string | null,
  endDate?: string | Date | null,
  startDate?: string | Date | null
): string {
  const time = targetTime ? toPersianDigits(targetTime) : "";
  let text = "";

  if (intervalUnit === "ONCE") {
    text = `یک‌باره (ساعت ${time})`;
  } else if (intervalUnit === "HOURS") {
    const val = intervalValue || 8;
    text = `هر ${toPersianDigits(val)} ساعت یک‌بار (از ${time})`;
  } else if (intervalUnit === "DAYS") {
    const val = intervalValue || 1;
    if (val === 1) {
      text = `هر روز ساعت ${time}`;
    } else {
      text = `هر ${toPersianDigits(val)} روز یک‌بار ساعت ${time}`;
    }
  } else if (intervalUnit === "WEEKS") {
    const val = intervalValue || 1;
    if (val === 1) {
      text = `هفتگی ساعت ${time}`;
    } else {
      text = `هر ${toPersianDigits(val)} هفته یک‌بار ساعت ${time}`;
    }
  } else {
    text = `روزانه ساعت ${time}`;
  }

  if (startDate) {
    const todayStr = getJalaliToday();
    const startStr = formatJalaliDate(startDate);
    // Compare in the same digit space: getJalaliToday/formatJalaliDate both return
    // Persian digits, but legacy values may still be Latin.
    if (startStr && toEnglishDigits(startStr) !== toEnglishDigits(todayStr)) {
      text = `از ${startStr} - ` + text;
    }
  }

  if (endDate) {
    // End date is a calendar boundary, not a time: show YYYY/MM/DD (no 00:00).
    const endStr = formatJalaliDate(endDate);
    if (endStr && endStr !== INVALID_DATE_LABEL) {
      text += ` تا ${endStr}`;
    }
  } else if (intervalUnit !== "ONCE") {
    // One-off schedules have no "permanent" notion.
    text += " (دائمی)";
  }

  return text;
}

