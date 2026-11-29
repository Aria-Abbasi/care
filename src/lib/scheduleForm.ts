/**
 * Shared, pure helpers for the schedule add/edit form.
 *
 * Extracted from the schedules page (P1a) so the exact same mapping rules can be
 * reused elsewhere (P1b: medications) without copy-pasting form logic.
 *
 * Nothing here talks to the API or the database: these are pure
 * form <-> payload translations plus the Tehran date/time helpers the form
 * needs.
 */

import { tehranMoment } from "@/lib/jalali";

/** Interval units the form can express. */
export type ScheduleIntervalUnit = "HOURS" | "DAYS" | "WEEKS";

/** Payload-level interval unit; a one-off task is "ONCE" with value 1. */
export type ScheduleIntervalPayloadUnit = ScheduleIntervalUnit | "ONCE";

/** "RECURRING" repeats on an interval, "ONCE" runs a single time. */
export type ScheduleRepeatMode = "RECURRING" | "ONCE";

export interface WeekDayOption {
  id: string;
  label: string;
}

/** Canonical weekday ids in the order the API/`daysOfWeek` column stores them. */
export const SCHEDULE_WEEK_DAYS: WeekDayOption[] = [
  { id: "شنبه", label: "شنبه" },
  { id: "یکشنبه", label: "۱‌شنبه" },
  { id: "دوشنبه", label: "۲‌شنبه" },
  { id: "سه‌شنبه", label: "۳‌شنبه" },
  { id: "چهارشنبه", label: "۴‌شنبه" },
  { id: "پنج‌شنبه", label: "۵‌شنبه" },
  { id: "جمعه", label: "جمعه" },
];

export const SCHEDULE_WEEK_DAY_IDS: string[] = SCHEDULE_WEEK_DAYS.map((day) => day.id);

// Pad/normalize "H:M" to a comparable "HH:mm" clock string.
export function normalizeClockTime(value: string | null | undefined): string {
  const [rawH, rawM] = String(value || "").split(":");
  const h = Math.min(23, Math.max(0, parseInt(rawH, 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(rawM, 10) || 0));
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Build a "YYYY-MM-DD" input value from a Tehran calendar date, never from the
// UTC ISO string (which can be a day off around midnight).
export function tehranDateInput(date?: Date | string | number | null): string {
  return tehranMoment(date).format("YYYY-MM-DD");
}

// Tehran moment positioned at the start of the given "YYYY-MM-DD" day. The
// object-style set applies the fields atomically, avoiding end-of-month
// overflow (e.g. setting February while "today" is the 31st).
function tehranDayStart(dateStr: string) {
  const [y, mo, d] = String(dateStr || "").split("-").map(Number);
  return tehranMoment().set({
    year: y,
    month: (mo || 1) - 1,
    date: d || 1,
    hour: 0,
    minute: 0,
    second: 0,
    millisecond: 0,
  });
}

// Combine a date input with a time in the Tehran timezone (not browser/UTC).
export function buildTehranDateTime(dateStr: string, timeStr: string): Date {
  const [h, min] = normalizeClockTime(timeStr).split(":").map(Number);
  return tehranDayStart(dateStr)
    .set({ hour: h || 0, minute: min || 0, second: 0, millisecond: 0 })
    .toDate();
}

/** The very end of the given Tehran day (23:59:59.999 local). */
export function buildTehranEndOfDay(dateStr: string): Date {
  return tehranDayStart(dateStr).endOf("day").toDate();
}

/**
 * End of a schedule. A date-only value (no clock time) must become the END of
 * that Tehran day: at 00:00 a same-day end would fall before the start time and
 * the API's `endDate > startDate` guard (POST/PATCH) would wrongly reject it.
 */
export function buildTehranEndDateTime(dateStr: string, timeStr?: string | null): Date {
  const time = String(timeStr || "").trim();
  if (!time) return buildTehranEndOfDay(dateStr);
  return buildTehranDateTime(dateStr, time);
}

export interface MealSlotLike {
  name: string;
  labelFa?: string | null;
  defaultTime?: string | null;
}

// Helper to compute meal-relative target time (clock time + readable label).
export function computeMealRelativeTargetTime(
  slotName: string,
  relation: "AFTER" | "BEFORE" | "WITH",
  offsetHours: number,
  offsetMinutes: number,
  slotsList: MealSlotLike[]
): { time: string; label: string } {
  const slot = slotsList.find((s) => s.name === slotName);
  const baseTime = slot?.defaultTime || "12:30";
  const [bH, bM] = baseTime.split(":").map(Number);
  const totalOffsetMin = offsetHours * 60 + offsetMinutes;
  let totalMin = (bH || 0) * 60 + (bM || 0);
  if (relation === "AFTER") {
    totalMin += totalOffsetMin;
  } else if (relation === "BEFORE") {
    totalMin -= totalOffsetMin;
  }
  totalMin = ((totalMin % 1440) + 1440) % 1440;
  const finalH = Math.floor(totalMin / 60);
  const finalM = totalMin % 60;
  const timeStr = `${String(finalH).padStart(2, "0")}:${String(finalM).padStart(2, "0")}`;

  const slotLabel = slot?.labelFa || slotName;
  let offsetDesc = "";
  if (offsetHours > 0) offsetDesc += `${offsetHours} ساعت `;
  if (offsetMinutes > 0) offsetDesc += `${offsetMinutes} دقیقه `;
  if (!offsetDesc) offsetDesc = "همزمان ";
  else if (relation === "AFTER") offsetDesc += "بعد از ";
  else if (relation === "BEFORE") offsetDesc += "قبل از ";

  const label = relation === "WITH" ? `همراه با ${slotLabel}` : `${offsetDesc}${slotLabel}`;
  return { time: timeStr, label };
}

export interface IntervalPreset {
  id: string;
  unit: ScheduleIntervalPayloadUnit;
  value: number;
}

/**
 * Preset chips -> payload unit/value. Kept for reuse (P1b); the compact P1a
 * form no longer renders the preset grid itself.
 */
export const INTERVAL_PRESETS: IntervalPreset[] = [
  { id: "ONCE", unit: "ONCE", value: 1 },
  { id: "HOURS_6", unit: "HOURS", value: 6 },
  { id: "HOURS_8", unit: "HOURS", value: 8 },
  { id: "HOURS_12", unit: "HOURS", value: 12 },
  { id: "DAYS_1", unit: "DAYS", value: 1 },
  { id: "DAYS_2", unit: "DAYS", value: 2 },
  { id: "WEEKS_1", unit: "WEEKS", value: 1 },
];

/**
 * Resolve a preset id (plus the custom unit/value) into the payload interval.
 * Mirrors the previous in-page resolver: ONCE and the fixed HOURS/DAYS/WEEKS
 * presets keep their value, CUSTOM uses the typed unit/value, and anything
 * unknown falls back to every-day (DAYS/1).
 */
export function resolveIntervalPreset(
  presetId: string | null | undefined,
  customUnit: ScheduleIntervalUnit = "DAYS",
  customValue: number = 1
): { unit: ScheduleIntervalPayloadUnit; value: number } {
  if (presetId === "CUSTOM") {
    return { unit: customUnit, value: Math.max(1, Math.round(Number(customValue) || 1)) };
  }
  const preset = INTERVAL_PRESETS.find((p) => p.id === presetId);
  return preset ? { unit: preset.unit, value: preset.value } : { unit: "DAYS", value: 1 };
}

/** Payload unit/value -> preset id ("CUSTOM" when no preset matches exactly). */
export function matchIntervalPreset(
  intervalUnit: string | null | undefined,
  intervalValue: number | string | null | undefined
): string {
  const unit = String(intervalUnit || "").toUpperCase();
  if (unit === "ONCE") return "ONCE";
  const value = Math.round(Number(intervalValue) || 1);
  const preset = INTERVAL_PRESETS.find((p) => p.id !== "ONCE" && p.unit === unit && p.value === value);
  return preset ? preset.id : "CUSTOM";
}

export interface IntervalFormState {
  repeatMode: ScheduleRepeatMode;
  unit: ScheduleIntervalUnit;
  value: number;
}

/**
 * Load stored `intervalUnit`/`intervalValue` into form state. The value is kept
 * as stored (no preset mapping); "ONCE" becomes the one-off repeat mode instead
 * of an interval.
 */
export function loadIntervalFromSchedule(
  intervalUnit: string | null | undefined,
  intervalValue: number | string | null | undefined
): IntervalFormState {
  const rawUnit = String(intervalUnit || "").toUpperCase();
  if (rawUnit === "ONCE") {
    return { repeatMode: "ONCE", unit: "DAYS", value: 1 };
  }
  const unit: ScheduleIntervalUnit = rawUnit === "HOURS" || rawUnit === "WEEKS" ? rawUnit : "DAYS";
  return {
    repeatMode: "RECURRING",
    unit,
    value: Math.max(1, Math.round(Number(intervalValue) || 1)),
  };
}

export interface FormIntervalInput {
  repeatMode: ScheduleRepeatMode;
  unit: ScheduleIntervalUnit;
  value: number;
  mealRelative?: boolean;
}

/**
 * Form state -> payload interval. Used by both the live preview and submit so
 * the two can never disagree.
 */
export function resolveFormInterval({
  repeatMode,
  unit,
  value,
  mealRelative,
}: FormIntervalInput): { unit: ScheduleIntervalPayloadUnit; value: number } {
  // Meal-relative tasks are driven by the meal offset, not by an interval.
  if (mealRelative) return { unit: "DAYS", value: 1 };
  if (repeatMode === "ONCE") return { unit: "ONCE", value: 1 };
  return { unit, value: Math.max(1, Math.round(Number(value) || 1)) };
}

/**
 * Selected weekday chips -> `daysOfWeek` payload. All seven days collapse to
 * the canonical "ALL"; a partial selection is sent as a comma-separated list.
 */
export function resolveDaysOfWeek(selectedDays: string[]): string {
  const selected = new Set(selectedDays);
  if (SCHEDULE_WEEK_DAY_IDS.every((id) => selected.has(id))) return "ALL";
  return selectedDays.join(",");
}

/**
 * Stored `daysOfWeek` -> selected chip ids. "ALL"/null/empty and a stored list
 * that already contains all seven days become a full selection.
 */
export function loadSelectedWeekDays(daysOfWeek: string | null | undefined): string[] {
  const raw = String(daysOfWeek || "").trim();
  if (!raw || raw.toUpperCase() === "ALL") return [...SCHEDULE_WEEK_DAY_IDS];
  const parts = raw.split(",").map((day) => day.trim()).filter(Boolean);
  const stored = new Set(parts);
  if (SCHEDULE_WEEK_DAY_IDS.every((id) => stored.has(id))) return [...SCHEDULE_WEEK_DAY_IDS];
  return parts;
}
