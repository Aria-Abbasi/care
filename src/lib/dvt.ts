import { prisma } from "@/lib/prisma";
import { listTimers, REVIEW_SECONDS, secondsSince } from "@/lib/timers";
import { formatDurationFa, formatDurationSummaryFa } from "@/lib/duration";
import {
  formatJalaliDate,
  formatJalaliDateTime,
  formatJalaliTime,
  normalizePersianText,
  tehranMoment,
  toEnglishDigits,
  toPersianDigits,
} from "@/lib/jalali";

export type DvtRangeKey = "today" | "yesterday" | "7d" | "30d" | "all" | "custom";
export type DvtItemKind = "SESSION" | "PHOTO_ONLY";
export type DvtSourceKind = "scheduled" | "adhoc" | "manual";
export type DvtLegSideNormalized = "right" | "left" | "unknown";

export interface DvtRangeSpec {
  range: DvtRangeKey;
  fromIso: string | null;
  toIso: string | null;
  startDate: Date;
  endDate: Date;
  labelFa: string;
  dayCount: number | null;
}

export interface DvtEditHistoryEntry {
  editedAt: string;
  editedById: string;
  editedByName?: string | null;
  previousDurationSeconds?: number | null;
  newDurationSeconds?: number | null;
  previousNotes?: string | null;
  newNotes?: string | null;
  reason?: string | null;
}

export interface DvtHistoryItem {
  id: string;
  kind: DvtItemKind;
  sessionId: string | null;
  timerId: string | null;
  taskLogId: string | null;
  vitalLogId: string | null;
  photoNoteId: string | null;
  status: string;
  statusLabelFa: string;
  legSide: DvtLegSideNormalized;
  legSideLabelFa: string;
  taskTitle: string;
  source: DvtSourceKind;
  sourceLabelFa: string;
  scheduleId: string | null;
  templateId: string | null;
  occurrenceTime: string | null;
  startedAt: string;
  endedAt: string | null;
  jalaliDate: string;
  jalaliStartTime: string;
  jalaliEndTime: string | null;
  jalaliDateTime: string;
  durationSeconds: number | null;
  originalDurationSeconds: number | null;
  durationLabelFa: string | null;
  starterId: string | null;
  starterName: string;
  finisherId: string | null;
  finisherName: string | null;
  recoveredAt: string | null;
  recoveredById: string | null;
  recoveredByName: string | null;
  recoveryReason: string | null;
  emergencyReason: string | null;
  cancelReason: string | null;
  manualReason: string | null;
  notes: string | null;
  photoUrl: string | null;
  photoDeleted: boolean;
  photoDeleteReason: string | null;
  isLegacy: boolean;
  isManual: boolean;
  needsReview: boolean;
  isEdited: boolean;
  editedAt: string | null;
  editedById: string | null;
  editHistory: DvtEditHistoryEntry[];
  canRecover: boolean;
}

export interface DvtLegStats {
  seconds: number;
  totalSeconds: number;
  minutes: number;
  formatted: string;
  exactFormatted: string;
  count: number;
  sessionCount: number;
  avgSeconds: number;
  averageSeconds: number;
  avgFormatted: string;
  lastSessionAt: string | null;
  activeTimer: Awaited<ReturnType<typeof listTimers>>[number] | null;
}

export interface DvtDailyPoint {
  dateIso: string;
  jalaliDate: string;
  jalaliFullDate: string;
  rightSeconds: number;
  leftSeconds: number;
  unknownSeconds: number;
  combinedSeconds: number;
  uniqueSeconds: number;
  rightMinutes: number;
  leftMinutes: number;
  unknownMinutes: number;
  combinedMinutes: number;
  uniqueMinutes: number;
  totalMinutes: number;
  rightCount: number;
  leftCount: number;
  unknownCount: number;
  totalCount: number;
}

export interface DvtCalendarDay {
  dateIso: string;
  jalaliDate: string;
  jalaliFullDate: string;
  count: number;
  sessionCount: number;
  rightCount: number;
  leftCount: number;
  unknownCount: number;
  combinedSeconds: number;
  totalSeconds: number;
  uniqueSeconds: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface DvtPreviousDayComparison {
  todaySeconds: number;
  yesterdaySeconds: number;
  todayUniqueSeconds: number;
  yesterdayUniqueSeconds: number;
  todayCount: number;
  yesterdayCount: number;
  todaySessions: number;
  yesterdaySessions: number;
  deltaSeconds: number;
  deltaPercent: number | null;
  trend: "up" | "down" | "same";
  todayFormatted: string;
  yesterdayFormatted: string;
}

export interface DvtSummaryResponse {
  range: DvtRangeKey;
  fromIso: string | null;
  toIso: string | null;
  fromDate: string;
  toDate: string;
  rangeLabelFa: string;
  serverTime: string;
  activeTimers: Awaited<ReturnType<typeof listTimers>>;
  activeCount: number;
  right: DvtLegStats;
  left: DvtLegStats;
  unknown: DvtLegStats;
  combined: DvtLegStats;
  uniquePatientSeconds: number;
  uniquePatientMinutes: number;
  uniquePatientFormatted: string;
  uniqueIntervalCount: number;
  uniqueInsufficientCount: number;
  overlapSeconds: number;
  cancelledCount: number;
  recoveredCount: number;
  undoneCount: number;
  staleCount: number;
  incompleteReviewCount: number;
  manualCount: number;
  legacyCount: number;
  emergencyCount: number;
  photoLinkedCount: number;
  photoOnlyCount: number;
  frequencyPerDay: number;
  activeDaysCount: number;
  totalDaysInRange: number;
  avgGapSeconds: number | null;
  avgGapFormatted: string | null;
  previousDayComparison: DvtPreviousDayComparison;
  dailyChart: DvtDailyPoint[];
  calendarActivity: DvtCalendarDay[];
  recentItems: DvtHistoryItem[];
  reportSessions?: Array<{
    id: string; startedAt: string; legSide: DvtLegSideNormalized; seconds: number;
    status: string; isManual: boolean; isLegacy: boolean; startsInRange: boolean;
  }>;
}

export interface DvtHistoryQueryParams {
  range?: string | null;
  from?: string | null;
  to?: string | null;
  legSide?: string | null;
  photo?: string | null;
  status?: string | null;
  source?: string | null;
  starterId?: string | null;
  finisherId?: string | null;
  minDuration?: string | number | null;
  maxDuration?: string | number | null;
  emergency?: string | boolean | null;
  q?: string | null;
  sort?: string | null;
  page?: string | number | null;
  limit?: string | number | null;
}

export interface DvtHistoryResponse {
  items: DvtHistoryItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
  range: DvtRangeKey;
  fromIso: string | null;
  toIso: string | null;
}

export const COMPLETED_DVT_STATUSES = new Set(["COMPLETED", "RECOVERED"]);

const STATUS_LABELS_FA: Record<string, string> = {
  RUNNING: "در حال اجرا",
  COMPLETED: "تکمیل‌شده",
  CANCELLED: "لغوشده",
  RECOVERED: "بازیابی‌شده",
  UNDONE: "لغو ثبت",
  STALE: "نیازمند بررسی (طولانی)",
  INCOMPLETE_REVIEW: "نیازمند بررسی",
  PHOTO_ONLY: "فقط تصویر",
};

const LEG_LABELS_FA: Record<DvtLegSideNormalized, string> = {
  right: "پای راست",
  left: "پای چپ",
  unknown: "نامشخص (قدیمی)",
};

const SOURCE_LABELS_FA: Record<DvtSourceKind, string> = {
  scheduled: "برنامه‌ریزی‌شده",
  adhoc: "موردی",
  manual: "ثبت دستی مدیر",
};

export function normalizeLegSide(value: string | null | undefined): DvtLegSideNormalized {
  if (value === "right" || value === "left") return value;
  return "unknown";
}

export function getStatusLabelFa(status: string): string {
  return STATUS_LABELS_FA[status] || status;
}

export function getLegSideLabelFa(legSide: DvtLegSideNormalized): string {
  return LEG_LABELS_FA[legSide];
}

function parseTehranIsoDay(iso: string | null | undefined): any | null {
  if (!iso || typeof iso !== "string") return null;
  const trimmed = toEnglishDigits(iso.trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  try {
    const m = tehranMoment(`${trimmed}T12:00:00+03:30`);
    if (!m || !m.isValid()) return null;
    if (m.clone().locale("en").format("YYYY-MM-DD") !== trimmed) return null;
    return m;
  } catch {
    return null;
  }
}

function formatTehranIsoDay(date: Date): string {
  return tehranMoment(date).locale("en").format("YYYY-MM-DD");
}

function formatTehranJalaliShort(isoDay: string): string {
  const m = parseTehranIsoDay(isoDay);
  return m ? toPersianDigits(m.clone().locale("fa").format("jMM/jDD")) : "";
}

function formatTehranJalaliFull(isoDay: string): string {
  const m = parseTehranIsoDay(isoDay);
  return m ? toPersianDigits(m.clone().locale("fa").format("jYYYY/jMM/jDD")) : "";
}

function enumerateTehranDays(startIso: string, endIso: string, maxDays = 366): string[] {
  const startM = parseTehranIsoDay(startIso);
  const endM = parseTehranIsoDay(endIso);
  if (!startM || !endM) return [];
  const days: string[] = [];
  const cursor = startM.clone().startOf("day");
  const limit = endM.clone().startOf("day");
  if (cursor.isAfter(limit)) return [];
  // If range exceeds maxDays, anchor from the end so recent days are preserved
  const diffDays = limit.diff(cursor, "days") + 1;
  if (diffDays > maxDays) {
    cursor.add(diffDays - maxDays, "days");
  }
  while (!cursor.isAfter(limit)) {
    days.push(cursor.clone().locale("en").format("YYYY-MM-DD"));
    cursor.add(1, "day");
  }
  return days;
}

/**
 * Resolve a range key ("today", "yesterday", "7d", "30d", "all", "custom") and optional
 * YYYY-MM-DD from/to dates anchored strictly to Asia/Tehran startOf("day") / endOf("day").
 */
export function resolveTehranDateRange(
  range?: string | null,
  from?: string | null,
  to?: string | null,
  defaultRange: DvtRangeKey = "today"
): DvtRangeSpec {
  const nowTehran = tehranMoment();
  const todayIso = nowTehran.clone().locale("en").format("YYYY-MM-DD");

  const parsedFrom = parseTehranIsoDay(from);
  const parsedTo = parseTehranIsoDay(to);

  const normalizedRange = (range || "").trim().toLowerCase();
  const isCustom =
    normalizedRange === "custom" ||
    ((!normalizedRange || normalizedRange === "custom") && (parsedFrom !== null || parsedTo !== null));

  if (isCustom && (parsedFrom !== null || parsedTo !== null)) {
    let startM = parsedFrom ? parsedFrom.clone() : parsedTo!.clone();
    let endM = parsedTo ? parsedTo.clone() : nowTehran.clone();
    if (startM.clone().startOf("day").isAfter(endM.clone().startOf("day"))) {
      const tmp = startM;
      startM = endM;
      endM = tmp;
    }
    const fromIso = startM.clone().locale("en").format("YYYY-MM-DD");
    const toIso = endM.clone().locale("en").format("YYYY-MM-DD");
    const dayCount = endM.clone().startOf("day").diff(startM.clone().startOf("day"), "days") + 1;
    const labelFa =
      fromIso === toIso
        ? formatTehranJalaliFull(fromIso)
        : `${formatTehranJalaliFull(fromIso)} تا ${formatTehranJalaliFull(toIso)}`;
    return {
      range: "custom",
      fromIso,
      toIso,
      startDate: startM.clone().startOf("day").toDate(),
      endDate: endM.clone().endOf("day").toDate(),
      labelFa,
      dayCount,
    };
  }

  const effectiveRange: DvtRangeKey =
    normalizedRange === "today" ||
    normalizedRange === "yesterday" ||
    normalizedRange === "7d" ||
    normalizedRange === "30d" ||
    normalizedRange === "all"
      ? normalizedRange
      : defaultRange;

  if (effectiveRange === "today") {
    return {
      range: "today",
      fromIso: todayIso,
      toIso: todayIso,
      startDate: nowTehran.clone().startOf("day").toDate(),
      endDate: nowTehran.clone().endOf("day").toDate(),
      labelFa: "امروز",
      dayCount: 1,
    };
  }

  if (effectiveRange === "yesterday") {
    const yest = nowTehran.clone().subtract(1, "day");
    const yestIso = yest.clone().locale("en").format("YYYY-MM-DD");
    return {
      range: "yesterday",
      fromIso: yestIso,
      toIso: yestIso,
      startDate: yest.clone().startOf("day").toDate(),
      endDate: yest.clone().endOf("day").toDate(),
      labelFa: "دیروز",
      dayCount: 1,
    };
  }

  if (effectiveRange === "7d") {
    const startM = nowTehran.clone().subtract(6, "days");
    const fromIso = startM.clone().locale("en").format("YYYY-MM-DD");
    return {
      range: "7d",
      fromIso,
      toIso: todayIso,
      startDate: startM.clone().startOf("day").toDate(),
      endDate: nowTehran.clone().endOf("day").toDate(),
      labelFa: "۷ روز اخیر",
      dayCount: 7,
    };
  }

  if (effectiveRange === "30d") {
    const startM = nowTehran.clone().subtract(29, "days");
    const fromIso = startM.clone().locale("en").format("YYYY-MM-DD");
    return {
      range: "30d",
      fromIso,
      toIso: todayIso,
      startDate: startM.clone().startOf("day").toDate(),
      endDate: nowTehran.clone().endOf("day").toDate(),
      labelFa: "۳۰ روز اخیر",
      dayCount: 30,
    };
  }

  // "all"
  return {
    range: "all",
    fromIso: null,
    toIso: todayIso,
    startDate: new Date("2020-01-01T00:00:00.000Z"),
    endDate: nowTehran.clone().endOf("day").toDate(),
    labelFa: "کل دوره",
    dayCount: null,
  };
}

/**
 * Merges overlapping valid [startMs, endMs] intervals (where endMs > startMs)
 * and sums exact floored seconds. Never invents intervals.
 */
export function computeUniqueElapsedSeconds(
  intervals: Array<{ startMs: number; endMs: number }>
): number {
  const valid = intervals
    .filter(
      (iv) =>
        iv != null &&
        Number.isFinite(iv.startMs) &&
        Number.isFinite(iv.endMs) &&
        iv.endMs > iv.startMs
    )
    .map((iv) => ({ startMs: iv.startMs, endMs: iv.endMs }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  if (valid.length === 0) return 0;

  const merged: Array<{ startMs: number; endMs: number }> = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const curr = valid[i];
    const last = merged[merged.length - 1];
    if (curr.startMs <= last.endMs) {
      if (curr.endMs > last.endMs) {
        last.endMs = curr.endMs;
      }
    } else {
      merged.push(curr);
    }
  }

  const totalMs = merged.reduce((sum, iv) => sum + (iv.endMs - iv.startMs), 0);
  return Math.floor(totalMs / 1000);
}

interface SessionLike {
  id: string;
  timerId: string | null;
  status: string;
  legSide: string;
  taskTitle: string;
  scheduleId: string | null;
  templateId: string | null;
  occurrenceTime: string | null;
  starterId: string | null;
  finisherId: string | null;
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
  originalDurationSeconds: number | null;
  photoNoteId: string | null;
  taskLogId: string | null;
  vitalLogId: string | null;
  emergencyReason: string | null;
  cancelReason: string | null;
  recoveredAt: Date | null;
  recoveredById: string | null;
  recoveryReason: string | null;
  isLegacy: boolean;
  isManual: boolean;
  manualReason: string | null;
  needsReview: boolean;
  notes: string | null;
  editedAt: Date | null;
  editedById: string | null;
  editHistoryJson: string | null;
}

function extractValidInterval(session: {
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
}): { startMs: number; endMs: number } | null {
  if (!session.startedAt || !session.endedAt) return null;
  const startMs = session.startedAt.getTime();
  const endMs = session.endedAt.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }
  // Use the recorded duration (including edits / stale confirmation) at the
  // same whole-second precision as the timer. Keep the real start instant as
  // the anchor, never the later time at which a recovery was entered.
  const seconds = session.durationSeconds ?? Math.floor((endMs - startMs) / 1000);
  if (seconds <= 0) return null;
  const start = Math.floor(startMs / 1000) * 1000;
  return { startMs: start, endMs: start + seconds * 1000 };
}

function intervalInRange(s: SessionLike, startDate: Date, endDate: Date) {
  const interval = extractValidInterval(s);
  if (!interval) return null;
  const startMs = Math.max(interval.startMs, startDate.getTime());
  const endMs = Math.min(interval.endMs, endDate.getTime() + 1);
  return endMs > startMs ? { startMs, endMs } : null;
}

// Half-open intervals ensure a session ending at 00:00 never leaks into tomorrow.
function* splitByDay(s: SessionLike, startDate: Date, endDate: Date) {
  const interval = intervalInRange(s, startDate, endDate);
  if (!interval) {
    // Duration-only legacy rows contribute once and never invent patient intervals.
    if (s.startedAt >= startDate && s.startedAt <= endDate) {
      yield { day: formatTehranIsoDay(s.startedAt), seconds: Math.max(0, s.durationSeconds ?? 0), interval: null };
    }
    return;
  }
  let startMs = interval.startMs;
  while (startMs < interval.endMs) {
    const day = tehranMoment(new Date(startMs));
    const endMs = Math.min(interval.endMs, day.clone().endOf("day").valueOf() + 1);
    yield {
      day: day.locale("en").format("YYYY-MM-DD"),
      seconds: (endMs - startMs) / 1000,
      interval: { startMs, endMs },
    };
    startMs = endMs;
  }
}

function parseEditHistory(raw: string | null | undefined): DvtEditHistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildLegStats(
  seconds: number,
  count: number,
  lastSessionAt: string | null = null,
  activeTimer: Awaited<ReturnType<typeof listTimers>>[number] | null = null
): DvtLegStats {
  const safeSec = Math.max(0, Math.floor(seconds));
  const minutes = Math.round(safeSec / 60);
  const avgSeconds = count > 0 ? Math.round(safeSec / count) : 0;
  return {
    seconds: safeSec,
    totalSeconds: safeSec,
    minutes,
    formatted: formatDurationSummaryFa(safeSec),
    exactFormatted: formatDurationFa(safeSec),
    count,
    sessionCount: count,
    avgSeconds,
    averageSeconds: avgSeconds,
    avgFormatted: count > 0 ? formatDurationSummaryFa(avgSeconds) : "۰ دقیقه",
    lastSessionAt,
    activeTimer,
  };
}

/**
 * Load canonical DvtSession rows in [startDate, endDate] plus any orphan legacy
 * VitalLog(type="dvt_timer") rows not yet represented in DvtSession.
 */
async function loadCanonicalSessions(startDate: Date, endDate: Date): Promise<SessionLike[]> {
  const [candidates, vitals] = await Promise.all([
    prisma.dvtSession.findMany({
      where: {
        startedAt: { lte: endDate },
        OR: [
          { startedAt: { gte: startDate } },
          {
            status: { in: [...COMPLETED_DVT_STATUSES] },
            // Include edits whose updated duration extends beyond the old end.
            OR: [
              { endedAt: { gt: startDate } },
              { startedAt: { gte: new Date(startDate.getTime() - REVIEW_SECONDS * 1000) } },
            ],
          },
        ],
      },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    }),
    prisma.vitalLog.findMany({
      where: {
        type: "dvt_timer",
        recordedAt: { gte: startDate, lte: endDate },
      },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    }),
  ]);

  const sessions = candidates.filter(s => s.startedAt >= startDate || intervalInRange(s, startDate, endDate));
  if (vitals.length === 0) return sessions;

  const knownVitalIds = new Set<string>();
  const knownTimerIds = new Set<string>();
  const knownTaskLogIds = new Set<string>();

  for (const s of sessions) {
    if (s.vitalLogId) knownVitalIds.add(s.vitalLogId);
    if (s.timerId) knownTimerIds.add(s.timerId);
    if (s.taskLogId) knownTaskLogIds.add(s.taskLogId);
  }

  // Also check if any vital references a timerId/taskLogId whose DvtSession started slightly outside range
  const candidateOrphans = vitals.filter((v) => !knownVitalIds.has(v.id));
  if (candidateOrphans.length === 0) return sessions;

  const orphans = candidateOrphans.map(v => {
    let extra: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(v.extraData ?? "null");
      if (parsed && typeof parsed === "object") extra = parsed;
    } catch { /* legacy free text */ }
    const timerId = typeof extra.timerId === "string" ? extra.timerId : null;
    const taskLogId = typeof extra.taskLogId === "string" ? extra.taskLogId : null;
    return { v, extra, timerId, taskLogId };
  });
  // Even an out-of-range or undone session owns its linked vital.
  const links = await prisma.dvtSession.findMany({
    where: { OR: [
      { vitalLogId: { in: orphans.map(o => o.v.id) } },
      { timerId: { in: orphans.flatMap(o => o.timerId ? [o.timerId] : []) } },
      { taskLogId: { in: orphans.flatMap(o => o.taskLogId ? [o.taskLogId] : []) } },
    ] },
    select: { vitalLogId: true, timerId: true, taskLogId: true },
  });
  for (const link of links) {
    if (link.vitalLogId) knownVitalIds.add(link.vitalLogId);
    if (link.timerId) knownTimerIds.add(link.timerId);
    if (link.taskLogId) knownTaskLogIds.add(link.taskLogId);
  }
  const combined: SessionLike[] = [...sessions];
  for (const { v, extra, timerId, taskLogId } of orphans) {
    if (knownVitalIds.has(v.id)) continue;
    if ((timerId && knownTimerIds.has(timerId)) || (taskLogId && knownTaskLogIds.has(taskLogId))) {
      continue;
    }

    const durationSeconds = v.valueNum != null && Number.isFinite(v.valueNum) ? Math.max(0, Math.round(v.valueNum)) : null;
    if (!durationSeconds || durationSeconds <= 0) continue;

    const legSide =
      extra.legSide === "right" || extra.legSide === "left" ? extra.legSide : "unknown";
    const starterId = typeof extra.startedById === "string" ? extra.startedById : v.nurseId;

    if (timerId) knownTimerIds.add(timerId);
    if (taskLogId) knownTaskLogIds.add(taskLogId);
    combined.push({
      id: `legacy_vital_${v.id}`,
      timerId,
      status: "COMPLETED",
      legSide,
      taskTitle: "مراقبت DVT (سابقه قدیمی)",
      scheduleId: typeof extra.scheduleId === "string" ? extra.scheduleId : null,
      templateId: typeof extra.adhocTemplateId === "string" ? extra.adhocTemplateId : null,
      occurrenceTime: null,
      starterId,
      finisherId: v.nurseId,
      startedAt: v.recordedAt,
      endedAt: null, // Never invent start/end intervals for legacy VitalLog-only rows
      durationSeconds,
      originalDurationSeconds: durationSeconds,
      photoNoteId: null,
      taskLogId,
      vitalLogId: v.id,
      emergencyReason: null,
      cancelReason: null,
      recoveredAt: null,
      recoveredById: null,
      recoveryReason: null,
      isLegacy: true,
      isManual: false,
      manualReason: null,
      needsReview: false,
      notes: v.valueText || null,
      editedAt: null,
      editedById: null,
      editHistoryJson: null,
    });
  }

  return combined;
}

/**
 * Hydrate unified DvtHistoryItem list combining DvtSession rows + standalone PHOTO_ONLY ClinicalNotes.
 * Guarantees a linked photo + session ALWAYS appears as ONE unified item (never duplicated).
 */
async function buildUnifiedItems(startDate: Date, endDate: Date): Promise<{
  items: DvtHistoryItem[];
  sessions: SessionLike[];
  photoOnlyCount: number;
}> {
  const sessions = await loadCanonicalSessions(startDate, endDate);

  const referencedPhotoIds = new Set<string>();
  const userIds = new Set<string>();

  for (const s of sessions) {
    if (s.photoNoteId) referencedPhotoIds.add(s.photoNoteId);
    if (s.starterId) userIds.add(s.starterId);
    if (s.finisherId) userIds.add(s.finisherId);
    if (s.recoveredById) userIds.add(s.recoveredById);
    if (s.editedById) userIds.add(s.editedById);
  }

  // Also collect ALL DvtSession.photoNoteId globally so standalone notes never duplicate a session outside range
  const [linkedNotes, allSessionPhotoLinks, standaloneCandidateNotes] = await Promise.all([
    referencedPhotoIds.size > 0
      ? prisma.clinicalNote.findMany({
          where: { id: { in: [...referencedPhotoIds] } },
          select: {
            id: true,
            photoUrl: true,
            deletedAt: true,
            deleteReason: true,
            noteText: true,
            legSide: true,
          },
        })
      : Promise.resolve([]),
    prisma.dvtSession.findMany({
      where: { photoNoteId: { not: null } },
      select: { photoNoteId: true },
    }),
    prisma.clinicalNote.findMany({
      where: {
        category: "dvt_leg",
        photoUrl: { not: null },
        deletedAt: null,
        createdAt: { gte: startDate, lte: endDate },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        nurseId: true,
        createdAt: true,
        noteText: true,
        photoUrl: true,
        legSide: true,
        taskLogId: true,
      },
    }),
  ]);

  const allLinkedPhotoNoteIds = new Set<string>(referencedPhotoIds);
  for (const row of allSessionPhotoLinks) {
    if (row.photoNoteId) allLinkedPhotoNoteIds.add(row.photoNoteId);
  }

  // A historical task/timer reference alone is not proof that a photo
  // belongs to a canonical session. Retain its independent history item.
  const standaloneNotes = standaloneCandidateNotes.filter(n => !allLinkedPhotoNoteIds.has(n.id));

  for (const n of standaloneNotes) {
    if (n.nurseId) userIds.add(n.nurseId);
  }

  const users =
    userIds.size > 0
      ? await prisma.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, fullName: true },
        })
      : [];

  const userNameMap = new Map(users.map((u) => [u.id, u.fullName]));
  const linkedNoteMap = new Map(linkedNotes.map((n) => [n.id, n]));

  const items: DvtHistoryItem[] = [];

  for (const s of sessions) {
    const legSide = normalizeLegSide(s.legSide);
    const source: DvtSourceKind = s.isManual
      ? "manual"
      : s.scheduleId
        ? "scheduled"
        : "adhoc";

    const linkedNote = s.photoNoteId ? linkedNoteMap.get(s.photoNoteId) ?? null : null;
    const photoDeleted = Boolean(linkedNote && linkedNote.deletedAt != null);
    const photoUrl = linkedNote && !photoDeleted ? linkedNote.photoUrl : null;
    const photoDeleteReason = photoDeleted ? linkedNote?.deleteReason ?? null : null;

    const effectiveDuration =
      s.status === "RUNNING"
        ? secondsSince(s.startedAt)
        : s.durationSeconds;

    const editHistory = parseEditHistory(s.editHistoryJson);
    const isEdited = Boolean(s.editedAt || editHistory.length > 0);
    const isStaleRunning = s.status === "RUNNING" && secondsSince(s.startedAt) > REVIEW_SECONDS;

    items.push({
      id: s.id,
      kind: "SESSION",
      sessionId: s.isLegacy && s.id.startsWith("legacy_vital_") ? null : s.id,
      timerId: s.timerId,
      taskLogId: s.taskLogId,
      vitalLogId: s.vitalLogId,
      photoNoteId: s.photoNoteId,
      status: s.status,
      statusLabelFa: isStaleRunning ? STATUS_LABELS_FA.STALE : getStatusLabelFa(s.status),
      legSide,
      legSideLabelFa: getLegSideLabelFa(legSide),
      taskTitle: s.taskTitle || "مراقبت DVT",
      source,
      sourceLabelFa: SOURCE_LABELS_FA[source],
      scheduleId: s.scheduleId,
      templateId: s.templateId,
      occurrenceTime: s.occurrenceTime,
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt ? s.endedAt.toISOString() : null,
      jalaliDate: formatJalaliDate(s.startedAt),
      jalaliStartTime: formatJalaliTime(s.startedAt),
      jalaliEndTime: s.endedAt ? formatJalaliTime(s.endedAt) : null,
      jalaliDateTime: formatJalaliDateTime(s.startedAt),
      durationSeconds: effectiveDuration,
      originalDurationSeconds: s.originalDurationSeconds,
      durationLabelFa: effectiveDuration != null ? formatDurationFa(effectiveDuration) : null,
      starterId: s.starterId,
      starterName: s.starterId ? userNameMap.get(s.starterId) || "نامشخص" : "نامشخص",
      finisherId: s.finisherId,
      finisherName: s.finisherId ? userNameMap.get(s.finisherId) || "نامشخص" : null,
      recoveredAt: s.recoveredAt ? s.recoveredAt.toISOString() : null,
      recoveredById: s.recoveredById,
      recoveredByName: s.recoveredById ? userNameMap.get(s.recoveredById) || "نامشخص" : null,
      recoveryReason: s.recoveryReason,
      emergencyReason: s.emergencyReason,
      cancelReason: s.cancelReason,
      manualReason: s.manualReason,
      notes: s.notes,
      photoUrl,
      photoDeleted,
      photoDeleteReason,
      isLegacy: s.isLegacy,
      isManual: s.isManual,
      needsReview: s.needsReview || isStaleRunning || s.status === "STALE" || s.status === "INCOMPLETE_REVIEW",
      isEdited,
      editedAt: s.editedAt ? s.editedAt.toISOString() : null,
      editedById: s.editedById,
      editHistory,
      canRecover: s.status === "CANCELLED" && !s.taskLogId && !s.id.startsWith("legacy_vital_"),
    });
  }

  for (const n of standaloneNotes) {
    const legSide = normalizeLegSide(n.legSide);
    const nurseName = userNameMap.get(n.nurseId) || "نامشخص";
    items.push({
      id: `photo_${n.id}`,
      kind: "PHOTO_ONLY",
      sessionId: null,
      timerId: null,
      taskLogId: n.taskLogId,
      vitalLogId: null,
      photoNoteId: n.id,
      status: "PHOTO_ONLY",
      statusLabelFa: STATUS_LABELS_FA.PHOTO_ONLY,
      legSide,
      legSideLabelFa: getLegSideLabelFa(legSide),
      taskTitle: legSide === "left" ? "تصویر پای چپ" : legSide === "right" ? "تصویر پای راست" : "تصویر بالینی پا",
      source: "adhoc",
      sourceLabelFa: SOURCE_LABELS_FA.adhoc,
      scheduleId: null,
      templateId: null,
      occurrenceTime: null,
      startedAt: n.createdAt.toISOString(),
      endedAt: null,
      jalaliDate: formatJalaliDate(n.createdAt),
      jalaliStartTime: formatJalaliTime(n.createdAt),
      jalaliEndTime: null,
      jalaliDateTime: formatJalaliDateTime(n.createdAt),
      durationSeconds: null,
      originalDurationSeconds: null,
      durationLabelFa: null,
      starterId: n.nurseId,
      starterName: nurseName,
      finisherId: null,
      finisherName: null,
      recoveredAt: null,
      recoveredById: null,
      recoveredByName: null,
      recoveryReason: null,
      emergencyReason: null,
      cancelReason: null,
      manualReason: null,
      notes: n.noteText || null,
      photoUrl: n.photoUrl,
      photoDeleted: false,
      photoDeleteReason: null,
      isLegacy: false,
      isManual: false,
      needsReview: false,
      isEdited: false,
      editedAt: null,
      editedById: null,
      editHistory: [],
      canRecover: false,
    });
  }

  items.sort((a, b) => {
    const diff = new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
    return diff !== 0 ? diff : b.id.localeCompare(a.id);
  });

  return { items, sessions, photoOnlyCount: standaloneNotes.length };
}

function calendarIntensity(count: number, combinedSeconds: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || combinedSeconds <= 0) return 0;
  if (combinedSeconds < 1800) return 1;
  if (combinedSeconds < 3600) return 2;
  if (combinedSeconds < 7200) return 3;
  return 4;
}

/**
 * Build comprehensive DVT summary analytics from canonical DvtSession records + active timers.
 */
export async function buildDvtSummary(params: {
  range?: string | null;
  from?: string | null;
  to?: string | null;
  legSide?: string | null;
  status?: string | null;
  includeReport?: boolean;
} = {}): Promise<DvtSummaryResponse> {
  const spec = resolveTehranDateRange(params.range, params.from, params.to, "today");

  const todaySpec = resolveTehranDateRange("today");
  const yesterdaySpec = resolveTehranDateRange("yesterday");

  const [unified, allTimers, comparisons] = await Promise.all([
    buildUnifiedItems(spec.startDate, spec.endDate),
    listTimers(),
    loadCanonicalSessions(yesterdaySpec.startDate, todaySpec.endDate),
  ]);

  const side = params.legSide?.trim().toLowerCase();
  const status = params.status?.trim().toUpperCase();
  const matchesSide = (value: string) => !side || side === "all" ||
    (side === "both" ? normalizeLegSide(value) !== "unknown" : side === normalizeLegSide(value));
  const matches = (row: SessionLike | DvtHistoryItem) => {
    if (!matchesSide(row.legSide)) return false;
    if (!status || status === "ALL") return true;
    if (status === "LEGACY") return row.isLegacy;
    const stale = row.status === "STALE" ||
      (row.status === "RUNNING" && secondsSince(new Date(row.startedAt)) > REVIEW_SECONDS);
    if (status === "STALE") return stale;
    if (status === "REVIEW") return stale || row.needsReview || row.status === "INCOMPLETE_REVIEW";
    return row.status === status;
  };
  const sessions = unified.sessions.filter(matches);
  const items = unified.items.filter(matches);
  const photoOnlyCount = items.filter(item => item.kind === "PHOTO_ONLY").length;
  const prevCompSessions = comparisons.filter(matches);
  const activeTimers = allTimers.filter(t => matchesSide(t.legSide) &&
    (!status || status === "ALL" || status === "RUNNING" || (t.stale && ["STALE", "REVIEW"].includes(status))));

  let rightSeconds = 0;
  let rightCount = 0;
  let leftSeconds = 0;
  let leftCount = 0;
  let unknownSeconds = 0;
  let unknownCount = 0;

  let cancelledCount = 0;
  let recoveredCount = 0;
  let undoneCount = 0;
  let staleCount = 0;
  let incompleteReviewCount = 0;
  let manualCount = 0;
  let legacyCount = 0;
  let emergencyCount = 0;
  let photoLinkedCount = 0;

  const validIntervals: Array<{ startMs: number; endMs: number }> = [];
  let validIntervalDurationSum = 0;
  let uniqueInsufficientCount = 0;

  const completedSessions: SessionLike[] = [];
  const reportSessions: DvtSummaryResponse["reportSessions"] = params.includeReport ? [] : undefined;

  // Bucket per Tehran calendar day
  const dayBuckets = new Map<
    string,
    {
      rightSeconds: number;
      leftSeconds: number;
      unknownSeconds: number;
      rightCount: number;
      leftCount: number;
      unknownCount: number;
      intervals: Array<{ startMs: number; endMs: number }>;
    }
  >();

  for (const s of sessions) {
    if (s.status === "CANCELLED") cancelledCount++;
    if (s.status === "RECOVERED") recoveredCount++;
    if (s.status === "UNDONE") undoneCount++;
    if (s.status === "STALE" || (s.status === "RUNNING" && secondsSince(s.startedAt) > REVIEW_SECONDS)) {
      staleCount++;
    }
    if (s.status === "INCOMPLETE_REVIEW" || s.needsReview) incompleteReviewCount++;
    if (s.isManual) manualCount++;
    if (s.isLegacy) legacyCount++;
    if (s.emergencyReason) emergencyCount++;
    if (s.photoNoteId) photoLinkedCount++;

    if (!COMPLETED_DVT_STATUSES.has(s.status)) continue;

    const leg = normalizeLegSide(s.legSide);
    const startsInRange = s.startedAt >= spec.startDate && s.startedAt <= spec.endDate;
    if (startsInRange) completedSessions.push(s);
    const iv = intervalInRange(s, spec.startDate, spec.endDate);
    if (iv) {
      validIntervals.push(iv);
      validIntervalDurationSum += (iv.endMs - iv.startMs) / 1000;
    } else {
      uniqueInsufficientCount++;
    }

    // Every overlapping day receives its duration, only the start day receives a count.
    const startDay = formatTehranIsoDay(s.startedAt);
    let sec = 0;
    for (const part of splitByDay(s, spec.startDate, spec.endDate)) {
      const bucket = dayBuckets.get(part.day) ?? {
        rightSeconds: 0, leftSeconds: 0, unknownSeconds: 0,
        rightCount: 0, leftCount: 0, unknownCount: 0,
        intervals: [],
      };
      bucket[`${leg}Seconds`] += part.seconds;
      if (part.day === startDay) bucket[`${leg}Count`]++;
      if (part.interval) bucket.intervals.push(part.interval);
      dayBuckets.set(part.day, bucket);
      sec += part.seconds;
    }
    reportSessions?.push({
      id: s.id, startedAt: s.startedAt.toISOString(), legSide: leg, seconds: sec,
      status: s.status, isManual: s.isManual, isLegacy: s.isLegacy, startsInRange,
    });
    if (leg === "right") {
      rightSeconds += sec;
      if (startsInRange) rightCount++;
    } else if (leg === "left") {
      leftSeconds += sec;
      if (startsInRange) leftCount++;
    } else {
      unknownSeconds += sec;
      if (startsInRange) unknownCount++;
    }
  }

  const combinedSeconds = rightSeconds + leftSeconds + unknownSeconds;
  const combinedCount = rightCount + leftCount + unknownCount;
  const uniquePatientSeconds = computeUniqueElapsedSeconds(validIntervals);
  const overlapSeconds = Math.max(0, validIntervalDurationSum - uniquePatientSeconds);

  // Build dailyChart covering EVERY day in range including zero-activity days (no 14-day truncation)
  const chartToIso: string = spec.toIso || formatTehranIsoDay(new Date());
  let chartFromIso: string;

  if (spec.fromIso) {
    chartFromIso = spec.fromIso;
  } else if (sessions.length > 0) {
    let earliest = sessions[0].startedAt;
    for (const s of sessions) {
      if (s.startedAt.getTime() < earliest.getTime()) earliest = s.startedAt;
    }
    chartFromIso = formatTehranIsoDay(earliest);
  } else {
    chartFromIso = tehranMoment().subtract(6, "days").locale("en").format("YYYY-MM-DD");
  }

  const allDays = enumerateTehranDays(chartFromIso, chartToIso, 366);
  const dailyChart: DvtDailyPoint[] = allDays.map((dateIso) => {
    const b = dayBuckets.get(dateIso);
    const rSec = b?.rightSeconds ?? 0;
    const lSec = b?.leftSeconds ?? 0;
    const uSec = b?.unknownSeconds ?? 0;
    const cSec = rSec + lSec + uSec;
    const uniqSec = b ? computeUniqueElapsedSeconds(b.intervals) : 0;
    const rCnt = b?.rightCount ?? 0;
    const lCnt = b?.leftCount ?? 0;
    const uCnt = b?.unknownCount ?? 0;
    const combinedMinutes = Math.round(cSec / 60);

    return {
      dateIso,
      jalaliDate: formatTehranJalaliShort(dateIso),
      jalaliFullDate: formatTehranJalaliFull(dateIso),
      rightSeconds: rSec,
      leftSeconds: lSec,
      unknownSeconds: uSec,
      combinedSeconds: cSec,
      uniqueSeconds: uniqSec,
      rightMinutes: Math.round(rSec / 60),
      leftMinutes: Math.round(lSec / 60),
      unknownMinutes: Math.round(uSec / 60),
      combinedMinutes,
      uniqueMinutes: Math.round(uniqSec / 60),
      totalMinutes: combinedMinutes,
      rightCount: rCnt,
      leftCount: lCnt,
      unknownCount: uCnt,
      totalCount: rCnt + lCnt + uCnt,
    };
  });

  const calendarActivity: DvtCalendarDay[] = dailyChart.map((d) => ({
    dateIso: d.dateIso,
    jalaliDate: d.jalaliDate,
    jalaliFullDate: d.jalaliFullDate,
    count: d.totalCount,
    sessionCount: d.totalCount,
    rightCount: d.rightCount,
    leftCount: d.leftCount,
    unknownCount: d.unknownCount,
    combinedSeconds: d.combinedSeconds,
    totalSeconds: d.combinedSeconds,
    uniqueSeconds: d.uniqueSeconds,
    intensity: calendarIntensity(d.totalCount, d.combinedSeconds),
  }));

  const totalDaysInRange = Math.max(1, spec.dayCount ?? (
    parseTehranIsoDay(chartToIso).startOf("day").diff(parseTehranIsoDay(chartFromIso).startOf("day"), "days") + 1
  ));
  const activeDaysCount = dayBuckets.size;
  const frequencyPerDay = Math.round((combinedCount / totalDaysInRange) * 10) / 10;

  // Average gap between consecutive completed sessions' start times
  let avgGapSeconds: number | null = null;
  let lastRightAt: string | null = null;
  let lastLeftAt: string | null = null;
  let lastUnknownAt: string | null = null;
  let lastCombinedAt: string | null = null;
  if (completedSessions.length > 0) {
    const newestFirst = [...completedSessions].sort(
      (a, b) => b.startedAt.getTime() - a.startedAt.getTime()
    );
    lastCombinedAt = newestFirst[0].startedAt.toISOString();
    for (const cs of newestFirst) {
      const leg = normalizeLegSide(cs.legSide);
      if (leg === "right" && !lastRightAt) lastRightAt = cs.startedAt.toISOString();
      else if (leg === "left" && !lastLeftAt) lastLeftAt = cs.startedAt.toISOString();
      else if (leg === "unknown" && !lastUnknownAt) lastUnknownAt = cs.startedAt.toISOString();
    }
  }
  if (completedSessions.length >= 2) {
    const chronological = [...completedSessions].sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime()
    );
    let totalGapSec = 0;
    for (let i = 1; i < chronological.length; i++) {
      totalGapSec += Math.max(
        0,
        Math.floor(
          (chronological[i].startedAt.getTime() - chronological[i - 1].startedAt.getTime()) / 1000
        )
      );
    }
    avgGapSeconds = Math.round(totalGapSec / (chronological.length - 1));
  }

  // Previous day comparison (Tehran today vs yesterday)
  const todayIsoKey = todaySpec.fromIso!;
  const yesterdayIsoKey = yesterdaySpec.fromIso!;
  let todaySeconds = 0;
  let todayCount = 0;
  let yesterdaySeconds = 0;
  let yesterdayCount = 0;
  const todayIntervals: Array<{ startMs: number; endMs: number }> = [];
  const yesterdayIntervals: Array<{ startMs: number; endMs: number }> = [];

  for (const s of prevCompSessions) {
    if (!COMPLETED_DVT_STATUSES.has(s.status)) continue;
    for (const part of splitByDay(s, yesterdaySpec.startDate, todaySpec.endDate)) {
      if (part.day === todayIsoKey) {
        todaySeconds += part.seconds;
        if (formatTehranIsoDay(s.startedAt) === todayIsoKey) todayCount++;
        if (part.interval) todayIntervals.push(part.interval);
      } else if (part.day === yesterdayIsoKey) {
        yesterdaySeconds += part.seconds;
        if (formatTehranIsoDay(s.startedAt) === yesterdayIsoKey) yesterdayCount++;
        if (part.interval) yesterdayIntervals.push(part.interval);
      }
    }
  }

  const deltaSeconds = todaySeconds - yesterdaySeconds;
  const deltaPercent =
    yesterdaySeconds > 0 ? Math.round((deltaSeconds / yesterdaySeconds) * 100) : null;
  const previousDayComparison: DvtPreviousDayComparison = {
    todaySeconds,
    yesterdaySeconds,
    todayUniqueSeconds: computeUniqueElapsedSeconds(todayIntervals),
    yesterdayUniqueSeconds: computeUniqueElapsedSeconds(yesterdayIntervals),
    todayCount,
    yesterdayCount,
    todaySessions: todayCount,
    yesterdaySessions: yesterdayCount,
    deltaSeconds,
    deltaPercent,
    trend: deltaSeconds > 0 ? "up" : deltaSeconds < 0 ? "down" : "same",
    todayFormatted: formatDurationSummaryFa(todaySeconds),
    yesterdayFormatted: formatDurationSummaryFa(yesterdaySeconds),
  };

  const rightActiveTimer = activeTimers.find((t) => t.legSide === "right") ?? null;
  const leftActiveTimer = activeTimers.find((t) => t.legSide === "left") ?? null;

  return {
    range: spec.range,
    fromIso: spec.fromIso,
    toIso: spec.toIso,
    fromDate: spec.startDate.toISOString(),
    toDate: spec.endDate.toISOString(),
    rangeLabelFa: spec.labelFa,
    serverTime: new Date().toISOString(),
    activeTimers,
    activeCount: activeTimers.length,
    right: buildLegStats(rightSeconds, rightCount, lastRightAt, rightActiveTimer),
    left: buildLegStats(leftSeconds, leftCount, lastLeftAt, leftActiveTimer),
    unknown: buildLegStats(unknownSeconds, unknownCount, lastUnknownAt, null),
    combined: buildLegStats(combinedSeconds, combinedCount, lastCombinedAt, activeTimers[0] ?? null),
    uniquePatientSeconds,
    uniquePatientMinutes: Math.round(uniquePatientSeconds / 60),
    uniquePatientFormatted: formatDurationSummaryFa(uniquePatientSeconds),
    uniqueIntervalCount: validIntervals.length,
    uniqueInsufficientCount,
    overlapSeconds,
    cancelledCount,
    recoveredCount,
    undoneCount,
    staleCount,
    incompleteReviewCount,
    manualCount,
    legacyCount,
    emergencyCount,
    photoLinkedCount,
    photoOnlyCount,
    frequencyPerDay,
    activeDaysCount,
    totalDaysInRange,
    avgGapSeconds,
    avgGapFormatted: avgGapSeconds != null ? formatDurationSummaryFa(avgGapSeconds) : null,
    previousDayComparison,
    dailyChart,
    calendarActivity,
    recentItems: items.slice(0, 5),
    reportSessions,
  };
}

function parseOptionalNonNegInt(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

/**
 * Query unified DVT history (DvtSession + standalone PHOTO_ONLY ClinicalNote)
 * with full server-side filtering, Persian-normalized search, sorting, and pagination.
 */
export async function queryDvtHistory(params: DvtHistoryQueryParams = {}): Promise<DvtHistoryResponse> {
  const spec = resolveTehranDateRange(params.range, params.from, params.to, "today");
  const { items: rawItems } = await buildUnifiedItems(spec.startDate, spec.endDate);

  const legSideFilter = (params.legSide || "all").trim().toLowerCase();
  const photoFilter = (params.photo || "all").trim().toLowerCase();
  const statusFilter = (params.status || "all").trim().toLowerCase();
  const sourceFilter = (params.source || "all").trim().toLowerCase();
  const starterId = params.starterId?.trim() || null;
  const finisherId = params.finisherId?.trim() || null;
  const minDuration = parseOptionalNonNegInt(params.minDuration);
  const maxDuration = parseOptionalNonNegInt(params.maxDuration);
  const emergencyOnly =
    params.emergency === true ||
    params.emergency === "true" ||
    params.emergency === "1";

  const normalizedQuery = params.q
    ? normalizePersianText(toEnglishDigits(params.q)).toLowerCase()
    : "";

  let filtered = rawItems.filter((item) => {
    // legSide filter
    if (legSideFilter && legSideFilter !== "all") {
      if (legSideFilter === "both") {
        if (item.legSide !== "right" && item.legSide !== "left") return false;
      } else if (item.legSide !== legSideFilter) {
        return false;
      }
    }

    // photo filter
    if (photoFilter && photoFilter !== "all") {
      if (photoFilter === "with") {
        if (!item.photoUrl) return false;
      } else if (photoFilter === "without") {
        if (item.kind !== "SESSION" || Boolean(item.photoUrl)) return false;
      } else if (photoFilter === "only") {
        if (item.kind !== "PHOTO_ONLY") return false;
      }
    }

    // status filter
    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "completed") {
        if (item.status !== "COMPLETED") return false;
      } else if (statusFilter === "running") {
        if (item.status !== "RUNNING") return false;
      } else if (statusFilter === "cancelled") {
        if (item.status !== "CANCELLED") return false;
      } else if (statusFilter === "recovered") {
        if (item.status !== "RECOVERED") return false;
      } else if (statusFilter === "undone") {
        if (item.status !== "UNDONE") return false;
      } else if (statusFilter === "stale") {
        const isStale =
          item.status === "STALE" ||
          (item.status === "RUNNING" && secondsSince(new Date(item.startedAt)) > REVIEW_SECONDS);
        if (!isStale) return false;
      } else if (statusFilter === "legacy") {
        if (!item.isLegacy) return false;
      } else if (statusFilter === "review") {
        if (!item.needsReview && item.status !== "INCOMPLETE_REVIEW" && item.status !== "STALE") {
          return false;
        }
      } else if (item.status.toLowerCase() !== statusFilter) {
        return false;
      }
    }

    // source filter
    if (sourceFilter && sourceFilter !== "all") {
      if (item.source !== sourceFilter) return false;
    }

    // actor filters
    if (starterId && item.starterId !== starterId) return false;
    if (finisherId && item.finisherId !== finisherId) return false;

    // duration filters
    if (minDuration !== null) {
      if (item.durationSeconds === null || item.durationSeconds < minDuration) return false;
    }
    if (maxDuration !== null) {
      if (item.durationSeconds === null || item.durationSeconds > maxDuration) return false;
    }

    // emergency filter
    if (emergencyOnly && !item.emergencyReason) return false;

    // Persian-normalized search query
    if (normalizedQuery) {
      const haystack = normalizePersianText(
        toEnglishDigits(
          [
            item.taskTitle,
            item.notes,
            item.emergencyReason,
            item.cancelReason,
            item.manualReason,
            item.recoveryReason,
            item.starterName,
            item.finisherName,
          ]
            .filter(Boolean)
            .join(" ")
        )
      ).toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }

    return true;
  });

  // Sort
  const sort = (params.sort || "newest").trim();
  filtered = [...filtered].sort((a, b) => {
    const aStart = new Date(a.startedAt).getTime();
    const bStart = new Date(b.startedAt).getTime();
    if (sort === "oldest") {
      return aStart - bStart || a.id.localeCompare(b.id);
    }
    if (sort === "longest") {
      const aDur = a.durationSeconds ?? -1;
      const bDur = b.durationSeconds ?? -1;
      return bDur - aDur || bStart - aStart;
    }
    if (sort === "shortest") {
      const aDur = a.durationSeconds ?? Number.MAX_SAFE_INTEGER;
      const bDur = b.durationSeconds ?? Number.MAX_SAFE_INTEGER;
      return aDur - bDur || bStart - aStart;
    }
    if (sort === "startTime") {
      return bStart - aStart || b.id.localeCompare(a.id);
    }
    if (sort === "endTime") {
      const aEnd = a.endedAt ? new Date(a.endedAt).getTime() : -1;
      const bEnd = b.endedAt ? new Date(b.endedAt).getTime() : -1;
      return bEnd - aEnd || bStart - aStart;
    }
    // default "newest"
    return bStart - aStart || b.id.localeCompare(a.id);
  });

  // Pagination (limit capped at 50)
  const rawPage = Number(params.page ?? 1);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const rawLimit = Number(params.limit ?? 20);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, Math.floor(rawLimit)) : 20;

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * limit;
  const pagedItems = filtered.slice(offset, offset + limit);

  return {
    items: pagedItems,
    total,
    page: safePage,
    limit,
    totalPages,
    hasNext: safePage < totalPages,
    hasPrev: safePage > 1,
    range: spec.range,
    fromIso: spec.fromIso,
    toIso: spec.toIso,
  };
}
