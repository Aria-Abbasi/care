import type { ActiveTimer } from "@/components/nurse/SharedTimers";
import { formatJalaliDate, tehranMoment } from "@/lib/jalali";

export type DvtRange = "today" | "yesterday" | "7d" | "30d" | "all" | "custom";

export type DvtLegSide = "right" | "left" | "unknown";

export type DvtItemStatus =
  | "RUNNING"
  | "COMPLETED"
  | "CANCELLED"
  | "RECOVERED"
  | "UNDONE"
  | "STALE"
  | "INCOMPLETE_REVIEW"
  | "PHOTO_ONLY";

export type DvtItemSource = "scheduled" | "adhoc" | "manual";

export interface DvtEditHistoryEntry {
  editedAt: string;
  editedById?: string;
  editedByName?: string | null;
  previousDurationSeconds?: number | null;
  prevSeconds?: number | null;
  newDurationSeconds?: number | null;
  newSeconds?: number | null;
  previousNotes?: string | null;
  newNotes?: string | null;
  reason?: string | null;
}

export interface DvtHistoryItem {
  id: string;
  kind: "SESSION" | "PHOTO_ONLY" | "session" | "photo_only";
  sessionId?: string | null;
  timerId: string | null;
  taskLogId?: string | null;
  vitalLogId?: string | null;
  status: DvtItemStatus;
  statusLabelFa?: string;
  legSide: DvtLegSide;
  legSideLabelFa?: string;
  taskTitle: string;
  source: DvtItemSource;
  sourceLabelFa?: string;
  scheduleId: string | null;
  templateId: string | null;
  occurrenceTime: string | null;
  starterId: string | null;
  starterName: string | null;
  finisherId: string | null;
  finisherName: string | null;
  startedAt: string;
  endedAt: string | null;
  jalaliDate?: string;
  jalaliStartTime?: string;
  jalaliEndTime?: string | null;
  jalaliDateTime?: string;
  durationSeconds: number | null;
  originalDurationSeconds: number | null;
  durationLabelFa?: string | null;
  photoNoteId: string | null;
  photoUrl: string | null;
  photoDeleted: boolean;
  photoDeleteReason: string | null;
  emergencyReason: string | null;
  cancelReason: string | null;
  recoveredAt: string | null;
  recoveredById?: string | null;
  recoveredByName: string | null;
  recoveryReason: string | null;
  isLegacy: boolean;
  isManual: boolean;
  manualReason: string | null;
  needsReview: boolean;
  isEdited?: boolean;
  notes: string | null;
  editedAt: string | null;
  editHistory: DvtEditHistoryEntry[];
  canRecover?: boolean;
}

export interface DvtLegStats {
  seconds?: number;
  totalSeconds?: number;
  minutes?: number;
  formatted?: string;
  exactFormatted?: string;
  count?: number;
  sessionCount?: number;
  avgSeconds?: number;
  averageSeconds?: number;
  avgFormatted?: string;
  lastSessionAt?: string | null;
  activeTimer?: ActiveTimer | null;
}

export interface DvtDailyChartPoint {
  dateIso: string;
  jalaliDate: string;
  jalaliFullDate?: string;
  rightSeconds: number;
  leftSeconds: number;
  unknownSeconds: number;
  combinedSeconds?: number;
  uniqueSeconds?: number;
  rightMinutes: number;
  leftMinutes: number;
  unknownMinutes: number;
  combinedMinutes: number;
  uniqueMinutes: number;
  totalMinutes?: number;
  rightCount: number;
  leftCount: number;
  unknownCount: number;
  totalCount: number;
}

export interface DvtCalendarActivityDay {
  dateIso: string;
  jalaliDate: string;
  jalaliFullDate?: string;
  count?: number;
  sessionCount?: number;
  rightCount: number;
  leftCount: number;
  unknownCount?: number;
  combinedSeconds?: number;
  totalSeconds?: number;
  uniqueSeconds?: number;
  intensity?: 0 | 1 | 2 | 3 | 4;
}

export interface DvtSummaryResponse {
  range: string;
  fromIso?: string | null;
  toIso?: string | null;
  fromDate?: string;
  toDate?: string;
  rangeLabelFa?: string;
  serverTime?: string;
  activeTimers: ActiveTimer[];
  activeCount?: number;
  right: DvtLegStats;
  left: DvtLegStats;
  unknown: DvtLegStats;
  combined: DvtLegStats;
  uniquePatientSeconds: number;
  uniquePatientMinutes?: number;
  uniquePatientFormatted?: string;
  uniqueIntervalCount?: number;
  uniqueInsufficientCount: number;
  overlapSeconds?: number;
  cancelledCount: number;
  recoveredCount: number;
  undoneCount: number;
  staleCount?: number;
  incompleteReviewCount?: number;
  manualCount?: number;
  legacyCount?: number;
  emergencyCount?: number;
  photoLinkedCount?: number;
  photoOnlyCount?: number;
  frequencyPerDay: number;
  activeDaysCount?: number;
  totalDaysInRange?: number;
  avgGapSeconds: number | null;
  avgGapFormatted?: string | null;
  previousDayComparison: {
    todaySeconds: number;
    yesterdaySeconds: number;
    todayUniqueSeconds?: number;
    yesterdayUniqueSeconds?: number;
    deltaSeconds: number;
    deltaPercent?: number | null;
    trend?: "up" | "down" | "same";
    todayCount?: number;
    yesterdayCount?: number;
    todaySessions?: number;
    yesterdaySessions?: number;
    todayFormatted?: string;
    yesterdayFormatted?: string;
  };
  dailyChart: DvtDailyChartPoint[];
  calendarActivity: DvtCalendarActivityDay[];
  recentItems: DvtHistoryItem[];
}

export interface DvtUserOption {
  id: string;
  fullName: string;
  role: string;
}

export interface DvtSessionsResponse {
  items: DvtHistoryItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext?: boolean;
  hasPrev?: boolean;
  users: DvtUserOption[];
}

export interface DvtMeasurement {
  id: string;
  recordedAt: string;
  jalaliDate?: string;
  jalaliDateTime?: string;
  valueCm?: number | null;
  valueNum?: number | null;
  valueText: string | null;
  legSide: string | null;
  legSideLabelFa?: string;
  site: string;
  siteLabelFa?: string;
  notes: string | null;
  nurseId?: string;
  nurseName: string;
}

export function getLegSeconds(leg?: DvtLegStats | null): number {
  return Number(leg?.seconds ?? leg?.totalSeconds ?? 0);
}

export function getLegCount(leg?: DvtLegStats | null): number {
  return Number(leg?.count ?? leg?.sessionCount ?? 0);
}

export function getLegAvgSeconds(leg?: DvtLegStats | null): number {
  return Number(leg?.avgSeconds ?? leg?.averageSeconds ?? 0);
}

export function getLegActiveTimer(
  summary: DvtSummaryResponse | null | undefined,
  side: "right" | "left"
): ActiveTimer | null {
  if (!summary) return null;
  const direct = side === "right" ? summary.right?.activeTimer : summary.left?.activeTimer;
  if (direct) return direct;
  return summary.activeTimers?.find((t) => t.legSide === side) ?? null;
}

export function getLegLastSessionAt(
  summary: DvtSummaryResponse | null | undefined,
  side: "right" | "left" | "unknown"
): string | null {
  if (!summary) return null;
  const direct =
    side === "right"
      ? summary.right?.lastSessionAt
      : side === "left"
        ? summary.left?.lastSessionAt
        : summary.unknown?.lastSessionAt;
  if (direct) return direct;
  const found = summary.recentItems?.find(
    (item) =>
      item.legSide === side &&
      (item.status === "COMPLETED" || item.status === "RECOVERED" || item.status === "RUNNING")
  );
  return found?.startedAt ?? null;
}

export function getCalendarDaySeconds(day: DvtCalendarActivityDay): number {
  return Number(day.combinedSeconds ?? day.totalSeconds ?? 0);
}

export function getCalendarDayCount(day: DvtCalendarActivityDay): number {
  return Number(day.count ?? day.sessionCount ?? 0);
}

export function getMeasurementCm(m: DvtMeasurement): number | null {
  const value = m.valueCm ?? m.valueNum;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export const DVT_RANGE_OPTIONS: Array<{ id: DvtRange; label: string }> = [
  { id: "today", label: "امروز" },
  { id: "yesterday", label: "دیروز" },
  { id: "7d", label: "۷ روز گذشته" },
  { id: "30d", label: "۳۰ روز اخیر" },
  { id: "all", label: "کل سوابق" },
  { id: "custom", label: "بازه دلخواه" },
];

export function defaultCustomRange(): { from: string; to: string } {
  const today = tehranMoment().locale("en").format("YYYY-MM-DD");
  return { from: today, to: today };
}

const VALID_DVT_RANGES = new Set<DvtRange>(["today", "yesterday", "7d", "30d", "all", "custom"]);

export function readDvtRangeFromUrl(fallback: DvtRange = "today"): {
  range: DvtRange;
  from: string;
  to: string;
  explicit: boolean;
} {
  const def = defaultCustomRange();
  if (typeof window === "undefined") {
    return { range: fallback, from: def.from, to: def.to, explicit: false };
  }
  const sp = new URLSearchParams(window.location.search);
  const raw = (sp.get("range") || "").trim().toLowerCase() as DvtRange;
  const fromParam = (sp.get("from") || "").trim();
  const toParam = (sp.get("to") || "").trim();
  const isoOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (VALID_DVT_RANGES.has(raw)) {
    return {
      range: raw,
      from: isoOk(fromParam) ? fromParam : def.from,
      to: isoOk(toParam) ? toParam : def.to,
      explicit: true,
    };
  }
  if (isoOk(fromParam) || isoOk(toParam)) {
    const f = isoOk(fromParam) ? fromParam : toParam;
    const t = isoOk(toParam) ? toParam : fromParam;
    return { range: "custom", from: f, to: t, explicit: true };
  }
  return { range: fallback, from: def.from, to: def.to, explicit: false };
}

export function syncDvtRangeToUrl(range: DvtRange, from?: string, to?: string) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (range === "today") {
    url.searchParams.delete("range");
    url.searchParams.delete("from");
    url.searchParams.delete("to");
  } else {
    url.searchParams.set("range", range);
    if (range === "custom") {
      if (from) url.searchParams.set("from", from);
      if (to) url.searchParams.set("to", to);
    } else {
      url.searchParams.delete("from");
      url.searchParams.delete("to");
    }
  }
  const next = url.pathname + url.search + url.hash;
  const cur = window.location.pathname + window.location.search + window.location.hash;
  if (next !== cur) window.history.replaceState({}, "", next);
}

export function buildRangeParams(range: DvtRange, from?: string, to?: string): URLSearchParams {
  const params = new URLSearchParams({ range });
  if (range === "custom") {
    if (from) params.set("from", from);
    if (to) params.set("to", to);
  }
  return params;
}

export function dvtRangeLabel(range: DvtRange, from?: string, to?: string): string {
  switch (range) {
    case "today":
      return "امروز";
    case "yesterday":
      return "دیروز";
    case "7d":
      return "۷ روز گذشته";
    case "30d":
      return "۳۰ روز اخیر";
    case "all":
      return "کل سوابق";
    case "custom":
      if (from && to) {
        return `${formatJalaliDate(`${from}T12:00:00+03:30`)} تا ${formatJalaliDate(`${to}T12:00:00+03:30`)}`;
      }
      return "بازه دلخواه";
  }
}

export function dvtLegLabel(side?: string | null): string {
  if (side === "right") return "پای راست";
  if (side === "left") return "پای چپ";
  if (side === "both") return "هر دو پا";
  return "سمت نامشخص";
}

export function dvtLegBadgeClass(side?: string | null): string {
  if (side === "right") {
    return "bg-teal-100 text-teal-800 border-teal-200 dark:bg-teal-950/70 dark:text-teal-300 dark:border-teal-800";
  }
  if (side === "left") {
    return "bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800";
  }
  return "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";
}

export function dvtStatusMeta(status: string): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case "RUNNING":
      return {
        label: "فعال (در حال اجرا)",
        badgeClass:
          "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-700",
      };
    case "COMPLETED":
      return {
        label: "تکمیل‌شده",
        badgeClass:
          "bg-teal-100 text-teal-800 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800",
      };
    case "CANCELLED":
      return {
        label: "لغوشده",
        badgeClass:
          "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
      };
    case "RECOVERED":
      return {
        label: "بازیابی‌شده",
        badgeClass:
          "bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
      };
    case "UNDONE":
      return {
        label: "بازگردانی‌شده",
        badgeClass:
          "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
      };
    case "STALE":
      return {
        label: "طولانی (نیازمند تأیید)",
        badgeClass:
          "bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800",
      };
    case "INCOMPLETE_REVIEW":
      return {
        label: "ناقص (نیازمند بررسی)",
        badgeClass:
          "bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/60 dark:text-yellow-300 dark:border-yellow-800",
      };
    case "PHOTO_ONLY":
      return {
        label: "فقط تصویر",
        badgeClass:
          "bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
      };
    default:
      return {
        label: status || "نامشخص",
        badgeClass:
          "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
      };
  }
}

export function dvtSourceLabel(source?: string | null): string {
  if (source === "scheduled") return "برنامه‌ای";
  if (source === "manual") return "ثبت دستی";
  return "موردی";
}

export function dvtSiteLabel(site?: string | null): string {
  if (site === "calf") return "ساق پا";
  if (site === "thigh") return "ران";
  if (site === "ankle") return "مچ پا";
  return site || "نامشخص";
}
