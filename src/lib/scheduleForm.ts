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

import { normalizePersianText, toEnglishDigits, formatJalaliDate, isValidDate, tehranMoment, toPersianDigits } from "@/lib/jalali";

/** Interval units the form can express. */
export type ScheduleIntervalUnit = "HOURS" | "DAYS" | "WEEKS";

/** Payload-level interval unit; a one-off task is "ONCE" with value 1. */
export type ScheduleIntervalPayloadUnit = ScheduleIntervalUnit | "ONCE";

/** "RECURRING" repeats on an interval, "ONCE" runs a single time. */
export type ScheduleRepeatMode = "RECURRING" | "ONCE";

/**
 * Shared by new activity blocks, stored per row for legacy mixed groups.
 */
export type ScheduleTimingMode = "FIXED" | "MEAL_RELATIVE";

/** Direction of a meal-relative offset ("همراه با" = WITH). */
export type MealRelationDirection = "AFTER" | "BEFORE" | "WITH";

export const SCHEDULE_TIMING_MODES: ScheduleTimingMode[] = ["FIXED", "MEAL_RELATIVE"];

export const MEAL_RELATION_DIRECTIONS: MealRelationDirection[] = ["AFTER", "BEFORE", "WITH"];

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

/**
 * Match a stored or form mealSlot name against the active meal slots list.
 * Tries an exact match first, then falls back to case-insensitive matching so
 * legacy lowercase names ("breakfast", "lunch") stay compatible with uppercase
 * defaults ("BREAKFAST", "LUNCH").
 */
export function findMealSlot(
  slotName: string | null | undefined,
  slotsList: MealSlotLike[]
): MealSlotLike | undefined {
  const trimmed = String(slotName || "").trim();
  if (!trimmed) return undefined;
  const exact = slotsList.find((s) => s.name === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return slotsList.find((s) => s.name.toLowerCase() === lower);
}

/**
 * Canonicalize a mealSlot name against the available slots list so the form's
 * `<select>` value, computed time, and persisted `rulesJson.mealSlot` always
 * refer to the exact same slot. Never substitute another meal for a missing one.
 */
export function resolveMealSlotName(
  slotName: string | null | undefined,
  slotsList: MealSlotLike[]
): string {
  const matched = findMealSlot(slotName, slotsList);
  if (matched) return matched.name;
  return String(slotName || "").trim();
}

// Helper to compute meal-relative target time (clock time + readable label).
export function computeMealRelativeTargetTime(
  slotName: string,
  relation: "AFTER" | "BEFORE" | "WITH",
  offsetHours: number,
  offsetMinutes: number,
  slotsList: MealSlotLike[]
): { time: string; label: string } {
  const slot = findMealSlot(slotName, slotsList);
  const baseTime = slot?.defaultTime || "00:00";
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
  return { time: slot?.defaultTime ? timeStr : "", label };
}

/** Parsed stored `rulesJson` of a meal-relative block. */
export interface MealTimingRules {
  timingMode: "MEAL_RELATIVE";
  mealSlot: string;
  relation: MealRelationDirection;
  offsetMinutes: number;
  label?: string;
}

/**
 * Stored `rulesJson` -> this row's meal timing, or null when the row is fixed.
 * Reading from the row (never from a form-wide value) keeps a group's blocks
 * independent while editing.
 */
export function readMealTimingRules(rulesJson?: string | null): MealTimingRules | null {
  const raw = String(rulesJson || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.timingMode !== "MEAL_RELATIVE") return null;
    const relationRaw = String(parsed.relation || "AFTER").toUpperCase();
    const relation: MealRelationDirection = MEAL_RELATION_DIRECTIONS.includes(
      relationRaw as MealRelationDirection
    )
      ? (relationRaw as MealRelationDirection)
      : "AFTER";
    const mealSlot =
      typeof parsed.mealSlot === "string" && parsed.mealSlot.trim()
        ? parsed.mealSlot.trim()
        : "LUNCH";
    return {
      timingMode: "MEAL_RELATIVE",
      mealSlot,
      relation,
      offsetMinutes: Math.max(0, Math.round(Number(parsed.offsetMinutes) || 0)),
      ...(typeof parsed.label === "string" && parsed.label.trim() ? { label: parsed.label } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * This block's meal fields -> the exact `rulesJson` persisted for its own row.
 * Returns null for a fixed-time block, which clears any stale meal rules.
 */
export function mealTimingRulesFromBlock(
  block: Pick<
    ScheduleTimingBlock,
    "timingMode" | "mealSlot" | "mealOffsetRelation" | "mealOffsetHours" | "mealOffsetMinutes"
  >,
  mealSlots: MealSlotLike[] = []
): string | null {
  if (block.timingMode !== "MEAL_RELATIVE") return null;
  const resolvedMealSlot = resolveMealSlotName(block.mealSlot, mealSlots);
  const offsetMinutes = block.mealOffsetRelation === "WITH" ? 0 : Math.max(
    0,
    Math.round(block.mealOffsetHours * 60 + block.mealOffsetMinutes)
  );
  const { label } = computeMealRelativeTargetTime(
    resolvedMealSlot,
    block.mealOffsetRelation,
    block.mealOffsetHours,
    block.mealOffsetMinutes,
    mealSlots
  );
  return JSON.stringify({
    timingMode: "MEAL_RELATIVE",
    mealSlot: resolvedMealSlot,
    relation: block.mealOffsetRelation,
    offsetMinutes,
    label,
  });
}

export type TimingModePatch =
  | { ok: true; handled: boolean; rulesJson: string | null }
  | { ok: false; error: string };

/**
 * Resolve the timing mode carried by one request block.
 *
 * An explicit `rulesJson` is authoritative (and validated); otherwise an
 * explicit `timingMode` plus this block's own meal fields is turned into the
 * same stored shape. `handled === false` means the block carried no timing
 * information at all, so the caller keeps the row's stored mode instead of
 * clearing it.
 */
export function resolveTimingModePatch(source: Record<string, unknown>): TimingModePatch {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(source, key);

  if (has("rulesJson")) {
    if (
      source.rulesJson === null ||
      source.rulesJson === undefined ||
      !String(source.rulesJson).trim()
    ) {
      return { ok: true, handled: true, rulesJson: null };
    }
    const rawRules =
      typeof source.rulesJson === "string" ? source.rulesJson : JSON.stringify(source.rulesJson);
    try {
      JSON.parse(rawRules);
    } catch {
      return { ok: false, error: "تنظیمات زمان‌بندی فعالیت نامعتبر است." };
    }
    return { ok: true, handled: true, rulesJson: rawRules };
  }

  if (!has("timingMode")) {
    return { ok: true, handled: false, rulesJson: null };
  }

  const mode = String(source.timingMode ?? "").trim().toUpperCase();
  if (mode === "FIXED") {
    return { ok: true, handled: true, rulesJson: null };
  }
  if (mode !== "MEAL_RELATIVE") {
    return { ok: false, error: "نحوه زمان‌بندی نوبت نامعتبر است." };
  }

  const mealSlot = typeof source.mealSlot === "string" ? source.mealSlot.trim() : "";
  if (!mealSlot) {
    return { ok: false, error: "وعده غذایی مبنا برای نوبت وعده‌محور الزامی است." };
  }

  const relationRaw = String(source.mealOffsetRelation ?? source.relation ?? "")
    .trim()
    .toUpperCase();
  if (!MEAL_RELATION_DIRECTIONS.includes(relationRaw as MealRelationDirection))
    return { ok: false, error: "رابطه با وعده غذایی نامعتبر است." };
  const relation = relationRaw as MealRelationDirection;

  const directOffset = Number(source.offsetMinutes);
  const offsetMinutes =
    Number.isFinite(directOffset) && directOffset >= 0
      ? Math.round(directOffset)
      : Math.max(
          0,
          Math.round(
            (Number(source.mealOffsetHours) || 0) * 60 + (Number(source.mealOffsetMinutes) || 0)
          )
        );

  const label = typeof source.label === "string" && source.label.trim() ? source.label : undefined;
  return {
    ok: true,
    handled: true,
    rulesJson: JSON.stringify({
      timingMode: "MEAL_RELATIVE",
      mealSlot,
      relation,
      offsetMinutes,
      ...(label ? { label } : {}),
    }),
  };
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
  const parts = raw.split(",").map(day => {
    const key = toEnglishDigits(normalizePersianText(day)).toUpperCase();
    const index = SCHEDULE_WEEK_DAY_IDS.findIndex((id, i) =>
      normalizePersianText(id) === key || String((i + 6) % 7) === key ||
      ["SATURDAY", "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"][i] === key);
    return index < 0 ? key : SCHEDULE_WEEK_DAY_IDS[index];
  }).filter(Boolean);
  const stored = new Set(parts);
  if (SCHEDULE_WEEK_DAY_IDS.every((id) => stored.has(id))) return [...SCHEDULE_WEEK_DAY_IDS];
  return [...stored];
}

/** Valid HH:mm clock time, shared by the forms and the API. */
export const SCHEDULE_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * One timing block: exactly one clock time plus its own repeat window.
 *
 * This is the single shape shared by the schedules form and the medication
 * activity modal. Each block is persisted as its own Schedule row; rows created
 * together share a server-generated groupId.
 */
export interface ScheduleTimingBlock {
  /** Stored row id when editing an existing block, absent for a new block. */
  id?: string;
  /** This block's own timing mode: an explicit time or a meal offset. */
  timingMode: ScheduleTimingMode;
  /** Exactly one clock time per block ("HH:mm"); derived while meal-relative. */
  targetTime: string;
  /** Start date as a `YYYY-MM-DD` date input value (custom date only). */
  startDate: string;
  /** Optional end date as a `YYYY-MM-DD` date input value; "" = no end. */
  endDate: string;
  repeatMode: ScheduleRepeatMode;
  intervalUnit: ScheduleIntervalUnit;
  intervalValue: number;
  selectedDays: string[];
  /** Meal-relative fields, owned by this block only (ignored when FIXED). */
  mealSlot: string;
  mealOffsetRelation: MealRelationDirection;
  mealOffsetHours: number;
  mealOffsetMinutes: number;
}

/** Subset of a stored Schedule row needed to rebuild a timing block. */
export interface ScheduleTimingSource {
  id?: string;
  targetTime?: string | null;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  intervalUnit?: string | null;
  intervalValue?: number | string | null;
  daysOfWeek?: string | null;
  /** Per-row stored timing rules; carries this row's own timing mode. */
  rulesJson?: string | null;
}

/** A new block with sensible defaults: today, every day, daily, no end. */
export function createTimingBlock(overrides: Partial<ScheduleTimingBlock> = {}): ScheduleTimingBlock {
  return {
    timingMode: "FIXED",
    targetTime: "08:00",
    startDate: tehranDateInput(),
    endDate: "",
    repeatMode: "RECURRING",
    intervalUnit: "DAYS",
    intervalValue: 1,
    selectedDays: [...SCHEDULE_WEEK_DAY_IDS],
    mealSlot: "LUNCH",
    mealOffsetRelation: "AFTER",
    mealOffsetHours: 1,
    mealOffsetMinutes: 0,
    ...overrides,
  };
}

/** Stored Schedule row -> editable block (dates become Tehran date inputs). */
export function timingBlockFromSchedule(s: ScheduleTimingSource): ScheduleTimingBlock {
  const interval = loadIntervalFromSchedule(s.intervalUnit, s.intervalValue);
  // Each row carries its own mode in rulesJson, so a group can mix fixed and
  // meal-relative blocks without a form-wide mode.
  const meal = readMealTimingRules(s.rulesJson);
  return {
    id: s.id,
    timingMode: meal ? "MEAL_RELATIVE" : "FIXED",
    targetTime: normalizeClockTime(s.targetTime || "08:00"),
    startDate: s.startDate ? tehranDateInput(s.startDate) : tehranDateInput(),
    endDate: s.endDate ? tehranDateInput(s.endDate) : "",
    repeatMode: interval.repeatMode,
    intervalUnit: interval.unit,
    intervalValue: interval.value,
    selectedDays: loadSelectedWeekDays(s.daysOfWeek),
    mealSlot: meal?.mealSlot || "LUNCH",
    mealOffsetRelation: meal?.relation || "AFTER",
    mealOffsetHours: meal ? Math.floor(meal.offsetMinutes / 60) : 1,
    mealOffsetMinutes: meal ? meal.offsetMinutes % 60 : 0,
  };
}

/** Block -> the exact Tehran start instant, using the block's own time. */
export function timingBlockStartDate(block: Pick<ScheduleTimingBlock, "targetTime" | "startDate">): Date {
  return buildTehranDateTime(block.startDate || tehranDateInput(), block.targetTime || "08:00");
}

/** Block -> optional Tehran end-of-day instant. */
export function timingBlockEndDate(
  block: Pick<ScheduleTimingBlock, "targetTime" | "startDate" | "endDate">
): Date | null {
  return block.endDate ? buildTehranEndDateTime(block.endDate) : null;
}

export interface TimingBlockPayload {
  id?: string;
  /** This block's own mode; sent per block so the API persists it per row. */
  timingMode: ScheduleTimingMode;
  targetTime: string;
  startDate: string;
  endDate: string | null;
  intervalUnit: ScheduleIntervalPayloadUnit;
  intervalValue: number;
  daysOfWeek: string;
  /** This block's own meal rules (null for a fixed-time block). */
  rulesJson: string | null;
}

/**
 * Block -> API payload. Used by both forms so a block's time, custom start
 * date, interval, end date and its OWN timing mode are always translated the
 * same way. A meal-relative block derives its clock time from its own meal
 * fields; the meal reference slots let that derivation match the UI.
 */
export function timingBlockToPayload(
  block: ScheduleTimingBlock,
  mealSlots: MealSlotLike[] = []
): TimingBlockPayload {
  const mealTimed = block.timingMode === "MEAL_RELATIVE";
  const resolvedMealSlot = mealTimed
    ? resolveMealSlotName(block.mealSlot, mealSlots)
    : block.mealSlot;
  const mealComputation = mealTimed
    ? computeMealRelativeTargetTime(
        resolvedMealSlot,
        block.mealOffsetRelation,
        block.mealOffsetHours,
        block.mealOffsetMinutes,
        mealSlots
      )
    : null;
  const targetTime = mealComputation
    ? mealComputation.time
    : normalizeClockTime(block.targetTime);
  const { unit, value } = resolveFormInterval({
    repeatMode: block.repeatMode,
    unit: block.intervalUnit,
    value: block.intervalValue,
    mealRelative: mealTimed,
  });
  const endDate = timingBlockEndDate(block);
  return {
    ...(block.id ? { id: block.id } : {}),
    timingMode: block.timingMode,
    targetTime,
    startDate: timingBlockStartDate({ targetTime, startDate: block.startDate }).toISOString(),
    endDate: endDate ? endDate.toISOString() : null,
    intervalUnit: unit,
    intervalValue: value,
    daysOfWeek: resolveDaysOfWeek(block.selectedDays),
    rulesJson: mealTimingRulesFromBlock(block, mealSlots),
  };
}

/** Convert all slots only when the user explicitly chooses an activity mode. */
export function changeActivityMode<T extends ScheduleTimingBlock>(
  blocks: T[],
  mode: ScheduleTimingMode,
  slots: MealSlotLike[]
): T[] {
  return blocks.map((block, index) => {
    if (block.timingMode === mode) return block;
    if (mode === "FIXED") {
      const targetTime = computeMealRelativeTargetTime(
        block.mealSlot, block.mealOffsetRelation, block.mealOffsetHours, block.mealOffsetMinutes, slots
      ).time || block.targetTime;
      return { ...block, timingMode: mode, targetTime };
    }
    const mealSlot = slots[index % slots.length]?.name || "";
    const targetTime = computeMealRelativeTargetTime(
      mealSlot, block.mealOffsetRelation, block.mealOffsetHours, block.mealOffsetMinutes, slots
    ).time;
    return { ...block, timingMode: mode, mealSlot, targetTime };
  });
}

/** Summarize the effective payload, including every slot and its start date. */
export function activitySummary(blocks: ScheduleTimingBlock[], slots: MealSlotLike[]) {
  return blocks.map((block) => {
    if (!block.startDate || !block.selectedDays.length || (block.endDate && block.endDate < block.startDate))
      return "تاریخ و روزهای اجرا را بررسی کنید";
    if (block.timingMode === "MEAL_RELATIVE" && !findMealSlot(block.mealSlot, slots))
      return "وعده در دسترس نیست، یک وعده فعال انتخاب کنید";
    if (block.timingMode === "FIXED" && !SCHEDULE_TIME_REGEX.test(block.targetTime))
      return "ساعت اجرا را وارد کنید";
    const payload = timingBlockToPayload(block, slots);
    const start = payload.intervalUnit === "ONCE" ? "" : "از " + formatJalaliDate(payload.startDate) + " • ";
    const clock = payload.rulesJson ? " • ساعت " + payload.targetTime : "";
    return toPersianDigits(start + formatBlockSummary({ ...payload, mealSlots: slots }) + clock);
  });
}

/** Fields read by `formatBlockSummary`; a form block and a stored row both fit. */
export interface BlockSummarySource {
  /** Row's own timing mode; a stored rulesJson always wins when present. */
  timingMode?: string | null;
  targetTime?: string | null;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  /** "ONCE" when the block runs a single time (intervalUnit may also be "ONCE"). */
  repeatMode?: string | null;
  intervalUnit?: string | null;
  intervalValue?: number | string | null;
  /** Stored daysOfWeek string; form blocks pass selectedDays instead. */
  daysOfWeek?: string | string[] | null;
  selectedDays?: readonly string[] | null;
  /** Persisted meal rules: their stored label wins over recomputation. */
  rulesJson?: string | null;
  mealSlot?: string | null;
  mealOffsetRelation?: MealRelationDirection | null;
  mealOffsetHours?: number | string | null;
  mealOffsetMinutes?: number | string | null;
  /** Meal reference slots (label + base time) used to rebuild a meal label. */
  mealSlots?: MealSlotLike[];
}

/** "الف، ب و ج" — the Persian list form used in the one-line summary. */
function joinPersianList(items: string[]): string {
  const list = items.filter(Boolean);
  if (list.length <= 1) return list[0] || "";
  if (list.length === 2) return list[0] + " و " + list[1];
  return list.slice(0, -1).join("، ") + " و " + list[list.length - 1];
}

/**
 * Occurrences of an every-N-hours block, anchored at its own target time — the
 * exact rule the nurse timeline applies (08:00 + 6h -> 02:00/08:00/14:00/20:00).
 * Returned in ascending clock order so the summary never looks shuffled.
 */
function hourIntervalClockTimes(targetTime: string, intervalHours: number): string[] {
  const stepMinutes = intervalHours * 60;
  const [h, m] = normalizeClockTime(targetTime || "08:00").split(":").map(Number);
  const baseMinutes = (h || 0) * 60 + (m || 0);
  const firstMinutes = ((baseMinutes % stepMinutes) + stepMinutes) % stepMinutes;
  const times: string[] = [];
  for (let mins = firstMinutes; mins < 1440; mins += stepMinutes) {
    times.push(
      String(Math.floor(mins / 60)).padStart(2, "0") + ":" + String(mins % 60).padStart(2, "0")
    );
  }
  return times;
}

/**
 * Human meal phrase of a meal-relative block ("۱ ساعت بعد از ناهار").
 *
 * A persisted row carries its label inside rulesJson; using that stored text
 * (never the computed clock time) is what keeps an old row from showing a time
 * that drifted when the meal reference times changed. Form-only blocks have no
 * rulesJson yet, so their label is rebuilt from their own meal fields.
 */
function mealSummaryLabel(source: BlockSummarySource): string | null {
  const stored = readMealTimingRules(source.rulesJson);
  const relation = (stored?.relation ||
    source.mealOffsetRelation ||
    "AFTER") as MealRelationDirection;
  const mealSlot = stored?.mealSlot || source.mealSlot || "LUNCH";
  if (stored?.label) return stored.label;
  const offsetMinutes = stored
    ? stored.offsetMinutes
    : Math.max(
        0,
        Math.round(
          (Number(source.mealOffsetHours) || 0) * 60 + (Number(source.mealOffsetMinutes) || 0)
        )
      );
  const { label } = computeMealRelativeTargetTime(
    mealSlot,
    relation,
    Math.floor(offsetMinutes / 60),
    offsetMinutes % 60,
    source.mealSlots || []
  );
  return label;
}

/**
 * One-line Persian summary of a whole timing block, shared by both forms, the
 * medication cards and any other surface that must describe a block identically.
 *
 * Examples: `هر روز ساعت ۰۸:۰۰ (دائمی)`،
 * `هر ۶ ساعت: ۰۲:۰۰، ۰۸:۰۰، ۱۴:۰۰، ۲۰:۰۰ (دائمی)`،
 * `هر روز ۱ ساعت بعد از ناهار (دائمی)`،
 * `یک‌باره در ۱۴۰۵/۰۹/۱۰ ساعت ۰۸:۰۰`.
 *
 * Meal blocks describe the meal relation textually (never a computed clock
 * time), and "every N hours" blocks list their anchored times only when the
 * interval divides a day into at most four slots; otherwise the previous
 * interval phrase is kept. Everything is rendered with Persian digits.
 */
export function formatBlockSummary(source: BlockSummarySource): string {
  const storedMeal = readMealTimingRules(source.rulesJson);
  const mealTimed =
    Boolean(storedMeal) || String(source.timingMode || "").toUpperCase() === "MEAL_RELATIVE";
  const mealLabel = mealTimed ? mealSummaryLabel(source) : null;

  const rawUnit = String(source.intervalUnit || "").trim().toUpperCase();
  const once =
    String(source.repeatMode || "").trim().toUpperCase() === "ONCE" || rawUnit === "ONCE";
  const unit: ScheduleIntervalUnit =
    rawUnit === "HOURS" || rawUnit === "WEEKS" ? rawUnit : "DAYS";
  const value = once ? 1 : Math.max(1, Math.round(Number(source.intervalValue) || 1));

  // Stored rows carry daysOfWeek as a string; form blocks carry selectedDays.
  const dayIdsSource =
    typeof source.daysOfWeek === "string"
      ? source.daysOfWeek
      : Array.isArray(source.daysOfWeek)
        ? source.daysOfWeek.join(",")
        : source.selectedDays && source.selectedDays.length > 0
          ? source.selectedDays.join(",")
          : "";
  const selectedDayIds = loadSelectedWeekDays(dayIdsSource);
  const orderedDayIds = SCHEDULE_WEEK_DAY_IDS.filter((id) => selectedDayIds.includes(id));
  const allDays =
    orderedDayIds.length === SCHEDULE_WEEK_DAY_IDS.length &&
    SCHEDULE_WEEK_DAY_IDS.every((id) => selectedDayIds.includes(id));
  const daySuffix = allDays ? "" : " (روزهای " + joinPersianList(orderedDayIds) + ")";

  const fixedTime = normalizeClockTime(source.targetTime || "08:00");
  const timeClause = mealLabel ? mealLabel : "ساعت " + fixedTime;

  // A "whole day split into few slots" interval is clearer as explicit times.
  const hourTimes =
    !once && !mealTimed && unit === "HOURS" && 24 % value === 0 && 24 / value <= 4
      ? hourIntervalClockTimes(fixedTime, value)
      : null;

  let text: string;
  if (once) {
    const startStr =
      source.startDate && isValidDate(source.startDate) ? formatJalaliDate(source.startDate) : "";
    text = (startStr ? "یک‌باره در " + startStr : "یک‌باره") + " " + timeClause;
  } else if (hourTimes) {
    text = "هر " + value + " ساعت: " + hourTimes.join("، ") + daySuffix;
  } else if (unit === "HOURS") {
    // Keep the historical interval phrase when the slots cannot be listed.
    text = "هر " + value + " ساعت یک‌بار (از " + fixedTime + ")" + daySuffix;
  } else {
    const frequency =
      unit === "WEEKS"
        ? value === 1
          ? "هفتگی"
          : "هر " + value + " هفته یک‌بار"
        : value === 1
          ? "هر روز"
          : "هر " + value + " روز یک‌بار";
    if (allDays) text = frequency + " " + timeClause;
    else if (unit === "DAYS" && value === 1)
      text = "روزهای " + joinPersianList(orderedDayIds) + " " + timeClause;
    else text = frequency + daySuffix + " " + timeClause;
  }

  const endStr =
    source.endDate && isValidDate(source.endDate) ? formatJalaliDate(source.endDate) : "";
  if (endStr) text += " تا " + endStr;
  else if (!once) text += " (دائمی)";

  return toPersianDigits(text);
}

/** Minimal timing shape used by the duplicate-block rule. */
export interface TimingSignatureInput {
  targetTime: string;
  daysOfWeek?: string | null;
  intervalUnit?: string | null;
  intervalValue?: number | string | null;
}

/**
 * Canonical weekday key: "ALL" for the complete week, otherwise the selected
 * days in the canonical weekday order. Ordering the ids makes
 * "شنبه,دوشنبه" and "دوشنبه,شنبه" the same block.
 */
export function normalizeDaysOfWeekKey(daysOfWeek?: string | null): string {
  const selected = loadSelectedWeekDays(daysOfWeek);
  const ordered = SCHEDULE_WEEK_DAY_IDS.filter((id) => selected.includes(id));
  return resolveDaysOfWeek(ordered);
}

/**
 * Duplicate-block signature: one clock time + the active weekdays + the repeat
 * interval. Two blocks may share a time when their days or interval differ;
 * only a truly identical timing combination is duplicate.
 */
export function timingSignature(input: TimingSignatureInput): string {
  const time = normalizeClockTime(input.targetTime);
  const days = normalizeDaysOfWeekKey(input.daysOfWeek);
  const rawUnit = String(input.intervalUnit || "DAYS").trim().toUpperCase();
  const unit = rawUnit === "ONCE" ? "ONCE" : rawUnit || "DAYS";
  const value =
    unit === "ONCE" ? 1 : Math.max(1, Math.round(Number(input.intervalValue) || 1));
  // Subdaily intervals dividing a day share the same slots for all anchors
  // in one phase, e.g. 08:00 and 14:00 every six hours.
  const [h, m] = time.split(":").map(Number);
  const phase = unit === "HOURS" && 24 % value === 0 ? (h % value) * 60 + m : time;
  return `${phase}|${days}|${unit}:${value}`;
}

/**
 * Index of the first block whose signature repeats an earlier block, or null
 * when every timing combination is unique. Shared by both client forms and
 * both server routes so the rule cannot drift.
 */
export function findDuplicateTimingSignature(
  inputs: TimingSignatureInput[]
): number | null {
  const seen = new Set<string>();
  for (let index = 0; index < inputs.length; index++) {
    const signature = timingSignature(inputs[index]);
    if (seen.has(signature)) return index;
    seen.add(signature);
  }
  return null;
}

/** Allowed clock-time deviation (in minutes) before a medication completion is tagged off-schedule. */
export const OFF_SCHEDULE_THRESHOLD_MINUTES = 90;

/**
 * Signed minute difference between `completedAt` (in Asia/Tehran) and a
 * scheduled `HH:mm` slot on the same day. Negative = early, positive = late.
 */
export function computeOffScheduleMinutes(
  occurrenceTime: string | null | undefined,
  completedAt: Date | string | number = new Date()
): number | null {
  const trimmed = String(occurrenceTime || "").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return null;
  const [hStr, mStr] = trimmed.split(":");
  const targetMin = Number(hStr) * 60 + Number(mStr);
  const m = tehranMoment(completedAt);
  if (!m.isValid()) return null;
  const actualMin = m.hour() * 60 + m.minute();
  return actualMin - targetMin;
}

/**
 * Human-readable Persian badge text for an off-schedule medication completion,
 * e.g. "خارج از نوبت (۱ ساعت و ۴۵ دقیقه دیرتر)".
 */
export function formatOffScheduleBadge(
  offScheduleMinutes: number | null | undefined
): string {
  if (
    offScheduleMinutes === null ||
    offScheduleMinutes === undefined ||
    !Number.isFinite(offScheduleMinutes) ||
    offScheduleMinutes === 0
  ) {
    return "خارج از نوبت";
  }
  const abs = Math.abs(Math.round(offScheduleMinutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${toPersianDigits(h)} ساعت`);
  if (m > 0) parts.push(`${toPersianDigits(m)} دقیقه`);
  const duration = parts.join(" و ");
  const direction = offScheduleMinutes > 0 ? "دیرتر" : "زودتر";
  return duration ? `خارج از نوبت (${duration} ${direction})` : "خارج از نوبت";
}
