import { tehranMoment, toPersianDigits } from "./jalali";

export const activityLabels: Record<string, string> = {
  medication: "دارو",
  purchase: "خرید دارو",
  blood_sugar: "قند خون",
  blood_pressure: "فشار خون",
  water_intake: "مصرف مایعات",
  urine_output: "دفع ادرار",
  bowel_movement: "کارکرد روده",
  laxative: "ملین",
  dvt_timer: "مراقبت DVT",
  dvt_measurement: "اندازه‌گیری دور پا",
  weight: "وزن",
  food_log: "تغذیه",
  medical_care: "مراقبت پزشکی",
  hygiene_care: "مراقبت بهداشتی",
  routine: "مراقبت عمومی",
  mobility: "تحرک",
  note: "یادداشت بالینی",
  photo: "عکس بالینی",
  other: "سایر فعالیت‌ها",
};

export const MEAL_TAG_LABELS: Record<string, string> = {
  fasting: "ناشتا",
  "2h_breakfast": "۲ ساعت بعد از صبحانه",
  before_lunch: "قبل از ناهار",
  "2h_lunch": "۲ ساعت بعد از ناهار",
  before_dinner: "قبل از شام",
  "2h_dinner": "۲ ساعت بعد از شام",
  random: "متفرقه",
};

export const MEAL_SLOT_LABELS: Record<string, string> = {
  BREAKFAST: "صبحانه",
  MORNING_SNACK: "میان‌وعده صبح",
  LUNCH: "ناهار",
  AFTERNOON_SNACK: "میان‌وعده عصر",
  DINNER: "شام",
  SNACK: "میان‌وعده",
  FASTING: "ناشتا",
  BEDTIME: "قبل از خواب",
};

export const NOTE_CATEGORY_LABELS: Record<string, string> = {
  dvt_leg: "پای DVT",
  skin_wound: "پوست و زخم",
  nails: "ناخن‌ها",
  incident: "رویداد / درد",
  pain: "درد",
};

export const performancePageSize = 25;

export type TimingStatus = "early" | "on_time" | "late" | null;

export interface PerformanceRow {
  id: string;
  at: number;
  actor: string;
  kind: string;
  group: string;
  subgroup: string;
  title: string;
  displayTitle: string;
  note: string;
  displayNote: string;
  result: string;
  value: string;
  valueDir: "ltr" | "rtl";
  hasPhoto: boolean;
  offSchedule: boolean;
  scheduled: boolean;
  timingMinutes: number | null;
  timingStatus: TimingStatus;
  timingLabel: string;
}

export type PerformanceData = {
  canViewPurchases: boolean;
  readings: { id: string; at: number; kind: string; values: (number | null)[] }[];
  total: number;
  counts: Record<string, number>;
  titles: string[];
  medications: { id: string; nameFa: string; dosage: string | null; boxNumber?: string | null }[];
  users: { id: string; fullName: string }[];
  rows: PerformanceRow[];
};

/** Format an absolute number of minutes in concise Persian: "۱۵ دقیقه", "۱ ساعت", "۱ ساعت و ۳۰ دقیقه". */
export function formatTimingMinutesFa(totalMinutes: number): string {
  const abs = Math.max(0, Math.round(Math.abs(totalMinutes)));
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  if (hours > 0 && minutes > 0) {
    return `${toPersianDigits(hours)} ساعت و ${toPersianDigits(minutes)} دقیقه`;
  }
  if (hours > 0) {
    return `${toPersianDigits(hours)} ساعت`;
  }
  return `${toPersianDigits(minutes)} دقیقه`;
}

/**
 * Format signed timing difference in minutes (negative = early, 0 = on-time, positive = late).
 * Examples:
 *  -15 -> "۱۵ دقیقه زودتر"
 *    0 -> "به‌موقع"
 *  +15 -> "۱۵ دقیقه تأخیر"
 *  +90 -> "۱ ساعت و ۳۰ دقیقه تأخیر"
 */
export function formatTimingDiffFa(diffMinutes: number | null | undefined): {
  status: TimingStatus;
  label: string;
} {
  if (diffMinutes === null || diffMinutes === undefined || !Number.isFinite(diffMinutes)) {
    return { status: null, label: "" };
  }
  const rounded = Math.round(diffMinutes);
  if (rounded === 0) {
    return { status: "on_time", label: "به‌موقع" };
  }
  if (rounded < 0) {
    return { status: "early", label: `${formatTimingMinutesFa(Math.abs(rounded))} زودتر` };
  }
  return { status: "late", label: `${formatTimingMinutesFa(rounded)} تأخیر` };
}

/**
 * Extract the exact historical Tehran day-start timestamp embedded in TaskLog.occurrenceKey
 * or ActiveTimer.occurrenceKey when available:
 *  - TaskLog:     [scheduleId, dayStartMs, identity]
 *  - ActiveTimer: ["schedule", scheduleId, dayStartIsoOrMs, identity, legSide]
 */
function parseOccurrenceDayStartMs(occurrenceKey: string | null | undefined): number | null {
  if (!occurrenceKey || typeof occurrenceKey !== "string") return null;
  try {
    const parsed = JSON.parse(occurrenceKey);
    if (!Array.isArray(parsed)) return null;
    if (parsed[0] === "schedule" && parsed.length >= 3) {
      const ms = typeof parsed[2] === "number" ? parsed[2] : Date.parse(String(parsed[2]));
      return Number.isFinite(ms) ? ms : null;
    }
    if (parsed.length >= 2 && typeof parsed[1] === "number" && Number.isFinite(parsed[1])) {
      return parsed[1];
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Compute exact signed scheduling timing difference in minutes (Asia/Tehran) for a performance row.
 *
 * Rules:
 * - Ad-hoc activities (scheduled === false): returns null (never invents timing).
 * - DVT activities: uses actual session start time (`startedAt`), never finish time.
 * - Other scheduled activities: uses actual execution time (`completedAt`).
 * - Uses historical `occurrenceTime` (+ `occurrenceKey` day anchor when present) and never
 *   recomputes from today's potentially modified schedule if historical occurrence is absent.
 * - Handles Tehran timezone, midnight boundaries, previous-day overdue activities, and
 *   next-day completion cleanly.
 */
export function computePerformanceTiming(input: {
  scheduled: boolean;
  kind: string;
  occurrenceTime?: string | null;
  occurrenceKey?: string | null;
  startedAt?: number | null;
  completedAt: number;
  storedOffScheduleMinutes?: number | null;
}): { minutes: number | null; status: TimingStatus; label: string } {
  if (!input.scheduled) {
    return { minutes: null, status: null, label: "" };
  }

  const isDvt = input.kind === "dvt_timer";
  const actualMs = isDvt ? input.startedAt : input.completedAt;
  if (actualMs === null || actualMs === undefined || !Number.isFinite(actualMs)) {
    return { minutes: null, status: null, label: "" };
  }

  const trimmedOcc = String(input.occurrenceTime || "").trim();
  const hasValidOccTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(trimmedOcc);

  if (!hasValidOccTime) {
    // Only fall back to an explicitly stored offScheduleMinutes for legacy non-DVT rows
    // that lack occurrenceTime; never fabricate timing from a modified current schedule.
    if (!isDvt && input.storedOffScheduleMinutes != null && Number.isFinite(input.storedOffScheduleMinutes)) {
      const diff = Math.round(input.storedOffScheduleMinutes);
      const formatted = formatTimingDiffFa(diff);
      return { minutes: diff, ...formatted };
    }
    return { minutes: null, status: null, label: "" };
  }

  const [occH, occM] = trimmedOcc.split(":").map(Number);
  const actualTehran = tehranMoment(actualMs);
  if (!actualTehran.isValid()) {
    return { minutes: null, status: null, label: "" };
  }
  const actualMinuteEpoch = Math.floor(actualMs / 60000);

  const anchoredDayStart = parseOccurrenceDayStartMs(input.occurrenceKey);
  let scheduledMs: number;

  if (anchoredDayStart !== null) {
    const dayMoment = tehranMoment(anchoredDayStart).startOf("day");
    scheduledMs = dayMoment
      .hour(occH)
      .minute(occM)
      .second(0)
      .millisecond(0)
      .valueOf();
  } else {
    // No day anchor in occurrenceKey: check same Tehran day and +/- 1 day to handle
    // midnight wrap-around (e.g., scheduled 23:30 completed 00:15 next day -> +45 min late).
    const sameDay = actualTehran
      .clone()
      .startOf("day")
      .hour(occH)
      .minute(occM)
      .second(0)
      .millisecond(0);
    const candidates = [
      sameDay.clone().subtract(1, "day").valueOf(),
      sameDay.valueOf(),
      sameDay.clone().add(1, "day").valueOf(),
    ];
    scheduledMs = candidates.reduce((best, cand) =>
      Math.abs(actualMs - cand) < Math.abs(actualMs - best) ? cand : best
    );
  }

  const scheduledMinuteEpoch = Math.floor(scheduledMs / 60000);
  const diffMinutes = actualMinuteEpoch - scheduledMinuteEpoch;
  const formatted = formatTimingDiffFa(diffMinutes);
  return { minutes: diffMinutes, ...formatted };
}
