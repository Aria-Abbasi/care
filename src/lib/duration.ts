import { toPersianDigits } from "./jalali";

export const DVT_CANCEL_REASONS = [
  "شروع اشتباه",
  "انتخاب پای اشتباه",
  "فعالیت تکراری",
  "فعالیت انجام نشد",
  "سایر",
] as const;

export type DvtCancelReason = (typeof DVT_CANCEL_REASONS)[number];

/**
 * Shared canonical Persian duration formatter based on accurate integer seconds.
 *
 * Examples:
 * - 30     -> "۳۰ ثانیه"
 * - 900    -> "۱۵ دقیقه"
 * - 3600   -> "۱ ساعت"
 * - 4500   -> "۱ ساعت و ۱۵ دقیقه"
 * - 9240   -> "۲ ساعت و ۳۴ دقیقه"
 * - 6375   -> "۱ ساعت و ۴۶ دقیقه و ۱۵ ثانیه" (or "۱ ساعت و ۴۶ دقیقه" when omitSecondsAtHour: true)
 */
export function formatDurationFa(
  totalSeconds: number | null | undefined,
  options?: { omitSecondsAtHour?: boolean; omitSecondsAtMinute?: boolean }
): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (safe === 0) return "۰ ثانیه";

  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${toPersianDigits(hours)} ساعت`);
  if (minutes > 0) parts.push(`${toPersianDigits(minutes)} دقیقه`);

  const hideSeconds =
    (options?.omitSecondsAtHour && hours > 0) ||
    (options?.omitSecondsAtMinute && (hours > 0 || minutes > 0));

  if (seconds > 0 && !hideSeconds) {
    parts.push(`${toPersianDigits(seconds)} ثانیه`);
  }

  if (parts.length === 0) {
    return `${toPersianDigits(seconds)} ثانیه`;
  }
  return parts.join(" و ");
}

/**
 * Format duration for compact KPI / chart displays (accurate totals summed in seconds first,
 * then rounded once for display without cumulative per-session rounding drift).
 */
export function formatDurationSummaryFa(totalSeconds: number | null | undefined): string {
  const safe = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (safe === 0) return "۰ دقیقه";
  if (safe < 60) return `${toPersianDigits(safe)} ثانیه`;
  const roundedMinutes = Math.round(safe / 60);
  return formatDurationFa(roundedMinutes * 60);
}

/**
 * Exact digital clock duration from recorded integer seconds:
 * - Below 1 hour (< 3600s): MM:SS (e.g. 5 -> "00:05", 754 -> "12:34", 3599 -> "59:59")
 * - 1 hour or longer (>= 3600s): HH:MM:SS (e.g. 3600 -> "01:00:00", 4510 -> "01:15:10")
 * Never rounds to whole minutes and never confuses minutes with seconds.
 */
export function formatTimerClock(totalSeconds: number | null | undefined): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/** Persian-digit version of formatTimerClock for RTL clinical reports (render inside dir="ltr"). */
export function formatTimerClockFa(totalSeconds: number | null | undefined): string {
  return toPersianDigits(formatTimerClock(totalSeconds));
}
