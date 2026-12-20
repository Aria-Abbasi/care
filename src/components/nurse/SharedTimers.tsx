"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, MoreVertical, Timer, X, XCircle } from "lucide-react";
import { formatJalaliDateTime, toEnglishDigits, toPersianDigits } from "@/lib/jalali";
import { DVT_CANCEL_REASONS, formatDurationFa } from "@/lib/duration";
import PhotoPreview from "./PhotoPreview";

export interface ActiveTimer {
  id: string;
  startTime: string;
  starterName: string | null;
  scheduleId: string | null;
  templateId: string | null;
  emergencyReason: string | null;
  occurrenceTime: string | null;
  taskTitle: string | null;
  legSide: "left" | "right" | "unknown";
  photoUrl: string | null;
  stale: boolean;
}

export type TimerNotice = {
  kind: "success" | "warning" | "error";
  message: string;
};

export function useSharedTimers(refreshTimeline: () => void) {
  const [timers, setTimers] = useState<ActiveTimer[]>([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [offline, setOffline] = useState(false);
  const version = useRef(0);
  const previous = useRef<string[] | null>(null);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    try {
      const res = await fetch("/api/nurse/dvt-timer", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error();
      const data: { timers: ActiveTimer[]; serverTime: string } = await res.json();
      if (version.current !== current) return;
      const ids = data.timers.map(t => t.id);
      // Another device may have stopped one of the timers.
      if (previous.current?.some(id => !ids.includes(id))) refreshTimeline();
      previous.current = ids;
      setClockOffset(Date.parse(data.serverTime) - Date.now());
      setTimers(data.timers);
      setOffline(false);
    } catch {
      if (version.current === current) setOffline(true);
    }
  }, [refreshTimeline]);
  useEffect(() => {
    const sync = () => { if (!document.hidden) void refresh(); };
    sync();
    const interval = window.setInterval(sync, 10000);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("online", sync);
    return () => {
      version.current++;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("online", sync);
    };
  }, [refresh]);
  return { timers, clockOffset, offline, refresh, refreshTimeline };
}

function RunningTimer({
  timer,
  clockOffset,
  refresh,
  refreshTimeline,
  onNotify,
}: {
  timer: ActiveTimer;
  clockOffset: number;
  refresh: () => Promise<void>;
  refreshTimeline: () => void;
  onNotify?: (notice: TimerNotice) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [minutes, setMinutes] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<"STOP" | "CANCEL" | null>(null);
  const [cancelReason, setCancelReason] = useState<string>("");
  const [cancelDetail, setCancelDetail] = useState<string>("");
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuOpen]);

  const elapsed = Math.max(0, Math.floor((now + clockOffset - Date.parse(timer.startTime)) / 1000));
  const stale = timer.stale || elapsed > 14400;
  const isLongRunning = elapsed >= 300; // >= 5 minutes
  const time = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map(v => String(v).padStart(2, "0")).join(":");
  const side = timer.legSide === "left" ? "پای چپ" : timer.legSide === "right" ? "پای راست" : "سمت نامشخص";
  const title = timer.taskTitle || "مراقبت DVT";

  function openStopModal() {
    setError("");
    setMenuOpen(false);
    if (stale) {
      const value = toEnglishDigits(minutes.trim()).replace("٫", ".");
      const confirmedSeconds = Math.round(Number(value) * 60);
      if (!/^\d+(\.\d+)?$/.test(value) || confirmedSeconds < 1 || confirmedSeconds > 14400) {
        setError("مدت واقعی را به دقیقه وارد کنید (بیش از صفر تا ۲۴۰ دقیقه).");
        return;
      }
    }
    setModal("STOP");
  }

  function openCancelModal() {
    setError("");
    setMenuOpen(false);
    setCancelReason("");
    setCancelDetail("");
    setModal("CANCEL");
  }

  async function submitAction(action: "STOP" | "CANCEL") {
    if (busy) return;
    let confirmedSeconds: number | undefined;
    if (action === "STOP" && stale) {
      const value = toEnglishDigits(minutes.trim()).replace("٫", ".");
      confirmedSeconds = Math.round(Number(value) * 60);
      if (!/^\d+(\.\d+)?$/.test(value) || confirmedSeconds < 1 || confirmedSeconds > 14400) {
        setError("مدت واقعی را به دقیقه وارد کنید (بیش از صفر تا ۲۴۰ دقیقه).");
        return;
      }
    }
    if (action === "CANCEL") {
      if (!cancelReason) {
        setError("لطفاً علت لغو تایمر را انتخاب کنید.");
        return;
      }
      if (cancelReason === "سایر" && cancelDetail.trim().length < 3) {
        setError("برای گزینه «سایر»، نوشتن توضیح کوتاه الزامی است.");
        return;
      }
    }

    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/nurse/dvt-timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          timerId: timer.id,
          confirmedSeconds,
          ...(action === "CANCEL" ? { cancelReason, cancelDetail: cancelDetail.trim() || undefined } : {}),
        }),
      });
      const data = await res.json().catch(() => ({} as Record<string, any>));
      if (!res.ok) {
        setError(data.error || "تغییر تایمر انجام نشد.");
        return;
      }
      setModal(null);
      if (action === "STOP") {
        const durText = data.durationStr || formatDurationFa(confirmedSeconds ?? elapsed);
        onNotify?.({
          kind: "success",
          message: `فعالیت «${title}» (${side}) با مدت ${durText} با موفقیت ثبت شد.`,
        });
      } else {
        onNotify?.({
          kind: "warning",
          message: `تایمر «${title}» (${side}) بدون ثبت فعالیت لغو شد (دلیل: ${cancelReason}).`,
        });
      }
    } catch {
      setError("ارتباط با سرور قطع شد. وضعیت تایمر به‌روزرسانی می‌شود.");
    } finally {
      await refresh();
      refreshTimeline();
      setBusy(false);
    }
  }

  return (
    <article className="rounded-2xl border-2 border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 p-3.5 space-y-3 text-xs shadow-sm">
      <div className="flex items-start gap-3">
        {timer.photoUrl && <PhotoPreview compact src={timer.photoUrl} alt={`تصویر شروع مراقبت ${side}`} />}
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 break-words">{title}</h3>
            <span className="px-2 py-0.5 rounded-lg text-[10px] font-black bg-teal-600 text-white">
              {side}
            </span>
          </div>
          <p className="text-slate-700 dark:text-slate-300">
            شروع توسط <span className="font-bold">{timer.starterName || "نامشخص"}</span> · {formatJalaliDateTime(timer.startTime)}
          </p>
          <p className="text-slate-600 dark:text-slate-400">
            {timer.occurrenceTime ? `نوبت ${toPersianDigits(timer.occurrenceTime)}` : "موردی"}
            {!timer.photoUrl && " · بدون تصویر"}
          </p>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <div className="flex items-center gap-1">
            <span dir="ltr" className="font-mono text-lg sm:text-xl font-black text-emerald-800 dark:text-emerald-200 bg-white/80 dark:bg-slate-900/70 px-2.5 py-1 rounded-xl border border-emerald-200 dark:border-emerald-800">
              {toPersianDigits(time)}
            </span>

            {/* Separated overflow menu for destructive cancel action */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                disabled={busy}
                aria-label={`گزینه‌های بیشتر برای تایمر ${side}`}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((prev) => !prev)}
                className="min-h-11 min-w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-white/70 dark:hover:bg-slate-800/70 transition"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="absolute left-0 mt-1 w-56 rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 shadow-xl p-1.5 z-30"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={openCancelModal}
                    className="w-full min-h-11 px-3 py-2 rounded-xl text-right text-xs font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/60 flex items-center gap-2 transition"
                  >
                    <XCircle className="w-4 h-4 shrink-0" />
                    <span>لغو تایمر بدون ثبت فعالیت</span>
                  </button>
                </div>
              )}
            </div>
          </div>
          <span className="text-[10px] font-bold text-emerald-800/80 dark:text-emerald-300/80">
            {formatDurationFa(elapsed, { omitSecondsAtHour: true })}
          </span>
        </div>
      </div>

      {timer.emergencyReason && (
        <p className="text-amber-800 dark:text-amber-300 break-words bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-amber-800/60">
          دلیل شروع اضطراری بدون عکس • {timer.emergencyReason}
        </p>
      )}

      {stale && (
        <label className="block rounded-xl p-3 bg-amber-100 dark:bg-amber-950/70 text-amber-950 dark:text-amber-100 border border-amber-300 dark:border-amber-800">
          بیش از ۴ ساعت گذشته است. مدت واقعی مراقبت را به دقیقه وارد کنید:
          <input
            inputMode="decimal"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            className="mt-2 w-full rounded-lg p-2.5 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-amber-300 dark:border-amber-700"
            placeholder="حداکثر ۲۴۰ دقیقه"
          />
        </label>
      )}

      {error && !modal && (
        <p role="alert" className="text-rose-700 dark:text-rose-300 font-bold bg-rose-50 dark:bg-rose-950/50 px-3 py-2 rounded-xl border border-rose-200 dark:border-rose-800">
          {error}
        </p>
      )}

      {/* Primary unmistakable green action button */}
      <button
        type="button"
        disabled={busy}
        onClick={openStopModal}
        className="w-full min-h-12 px-4 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-black text-sm shadow-md shadow-emerald-600/25 flex items-center justify-center gap-2 transition disabled:opacity-60"
      >
        <CheckCircle2 className="w-5 h-5 shrink-0" />
        <span>پایان و ثبت فعالیت</span>
      </button>

      {/* STOP Confirmation Modal */}
      {modal === "STOP" && (
        <div
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => !busy && setModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`stop-modal-title-${timer.id}`}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-emerald-200 dark:border-emerald-800 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-5 h-5" />
                <h4 id={`stop-modal-title-${timer.id}`} className="font-black text-sm sm:text-base">
                  تأیید پایان و ثبت فعالیت DVT
                </h4>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setModal(null)}
                aria-label="بستن"
                className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex items-start gap-3 p-3 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70">
              {timer.photoUrl && <PhotoPreview compact src={timer.photoUrl} alt={`تصویر ${side}`} />}
              <div className="space-y-1 text-xs text-slate-700 dark:text-slate-200">
                <p className="font-black text-sm text-slate-900 dark:text-white">{title} · {side}</p>
                <p>شروع‌کننده: <span className="font-bold">{timer.starterName || "نامشخص"}</span></p>
                <p>زمان شروع: <span className="font-bold">{formatJalaliDateTime(timer.startTime)}</span></p>
                <p className="text-emerald-800 dark:text-emerald-300 font-black pt-0.5">
                  مدت قابل ثبت: {stale ? `${toPersianDigits(minutes)} دقیقه` : formatDurationFa(elapsed)}
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              با تأیید، این جلسه در فهرست فعالیت‌های انجام‌شده، آمار مراقبت DVT و گزارش پزشک ثبت خواهد شد.
            </p>

            {error && <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-300">{error}</p>}

            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => submitAction("STOP")}
                className="flex-1 min-h-12 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{busy ? "در حال ثبت..." : "تأیید و ثبت نهایی"}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setModal(null)}
                className="min-h-11 px-4 rounded-2xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs"
              >
                بازگشت
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CANCEL Destructive Warning Modal */}
      {modal === "CANCEL" && (
        <div
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/75 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => !busy && setModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`cancel-modal-title-${timer.id}`}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border-2 border-rose-300 dark:border-rose-800 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 border-b border-rose-100 dark:border-rose-900/50">
              <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h4 id={`cancel-modal-title-${timer.id}`} className="font-black text-sm sm:text-base">
                  لغو تایمر بدون ثبت فعالیت
                </h4>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setModal(null)}
                aria-label="بستن"
                className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 space-y-1.5">
              <p className="text-xs font-black text-rose-900 dark:text-rose-200 leading-relaxed">
                این تایمر بدون ثبت فعالیت پایان می‌یابد و مدت آن در آمار مراقبت محاسبه نخواهد شد.
              </p>
              <p className="text-xs font-bold text-rose-800 dark:text-rose-300">
                فعالیت: {title} ({side}) · مدت سپری‌شده: <span className="font-black">{formatDurationFa(elapsed)}</span>
              </p>
            </div>

            {isLongRunning && (
              <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 space-y-2">
                <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                  این تایمر بیش از ۵ دقیقه فعال بوده است. اگر مراقبت انجام شده، دکمه زیر را بزنید:
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    setModal("STOP");
                  }}
                  className="w-full min-h-11 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>نه، می‌خواهم پایان و ثبت فعالیت انجام شود</span>
                </button>
              </div>
            )}

            <fieldset className="space-y-2">
              <legend className="text-xs font-black text-slate-800 dark:text-slate-200 mb-1.5">
                علت لغو تایمر (الزامی):
              </legend>
              <div className="grid grid-cols-1 gap-1.5">
                {DVT_CANCEL_REASONS.map((reason) => (
                  <label
                    key={reason}
                    className={`min-h-11 px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-2.5 cursor-pointer transition ${
                      cancelReason === reason
                        ? "border-rose-500 bg-rose-50 dark:bg-rose-950/60 text-rose-900 dark:text-rose-100"
                        : "border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`cancel-reason-${timer.id}`}
                      value={reason}
                      checked={cancelReason === reason}
                      onChange={() => {
                        setCancelReason(reason);
                        setError("");
                      }}
                      className="accent-rose-600 w-4 h-4"
                    />
                    <span>{reason}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {cancelReason && (
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {cancelReason === "سایر" ? "توضیح علت لغو (الزامی):" : "توضیح تکمیلی (اختیاری):"}
                </label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={cancelDetail}
                  onChange={(e) => setCancelDetail(e.target.value)}
                  placeholder="توضیح کوتاه..."
                  className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
            )}

            {error && <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-300">{error}</p>}

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                disabled={busy || !cancelReason}
                onClick={() => submitAction("CANCEL")}
                className="flex-1 min-h-11 px-4 rounded-2xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-black text-xs flex items-center justify-center gap-1.5 transition"
              >
                <XCircle className="w-4 h-4" />
                <span>{busy ? "در حال لغو..." : "تأیید لغو بدون ثبت"}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setModal(null)}
                className="min-h-11 px-4 rounded-2xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs"
              >
                انصراف
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

export default function SharedTimers({
  timers,
  offline,
  refresh,
  refreshTimeline,
  clockOffset,
  onNotify,
}: ReturnType<typeof useSharedTimers> & { onNotify?: (notice: TimerNotice) => void }) {
  if (!offline && !timers.length) return null;
  return (
    <section className="space-y-2.5 text-slate-900 dark:text-slate-100">
      <h2 className="flex items-center gap-2 font-black text-sm">
        <Timer size={18} className="text-emerald-600 dark:text-emerald-400" />
        تایمرهای فعال مشترک ({toPersianDigits(timers.length)})
      </h2>
      {offline && (
        <button role="alert" onClick={refresh} className="text-xs font-bold text-amber-800 dark:text-amber-300">
          به‌روزرسانی تایمرها ناموفق بود. برای تلاش مجدد لمس کنید.
        </button>
      )}
      {timers.map(timer => (
        <RunningTimer
          key={timer.id}
          timer={timer}
          clockOffset={clockOffset}
          refresh={refresh}
          refreshTimeline={refreshTimeline}
          onNotify={onNotify}
        />
      ))}
    </section>
  );
}
