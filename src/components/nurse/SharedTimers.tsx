"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Timer } from "lucide-react";
import { formatJalaliDateTime, toEnglishDigits, toPersianDigits } from "@/lib/jalali";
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
  legSide: "left" | "right";
  photoUrl: string | null;
  stale: boolean;
}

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
  return { timers, clockOffset, offline, refresh };
}

function RunningTimer({ timer, clockOffset, refresh }: {
  timer: ActiveTimer; clockOffset: number; refresh: () => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [minutes, setMinutes] = useState("");
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  const elapsed = Math.max(0, Math.floor((now + clockOffset - Date.parse(timer.startTime)) / 1000));
  const stale = timer.stale || elapsed > 14400;
  const time = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map(v => String(v).padStart(2, "0")).join(":");
  const side = timer.legSide === "left" ? "پای چپ" : "پای راست";

  async function finish(action: "STOP" | "CANCEL") {
    if (busy) return;
    let confirmedSeconds;
    if (stale && action === "STOP") {
      const value = toEnglishDigits(minutes.trim()).replace("٫", ".");
      confirmedSeconds = Math.round(Number(value) * 60);
      if (!/^\d+(\.\d+)?$/.test(value) || confirmedSeconds < 1 || confirmedSeconds > 14400) {
        setError("مدت واقعی را به دقیقه وارد کنید (بیش از صفر تا ۲۴۰ دقیقه).");
        return;
      }
    }
    const question = action === "CANCEL" ? "لغو بدون ثبت انجام" : "پایان و ثبت";
    if (!confirm(`${question} «${timer.taskTitle || "مراقبت DVT"}» برای ${side}؟\nشروع توسط ${timer.starterName || "نامشخص"}، ${formatJalaliDateTime(timer.startTime)}`)) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/nurse/dvt-timer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, timerId: timer.id, confirmedSeconds }),
      });
      if (!res.ok) setError((await res.json()).error || "تغییر تایمر انجام نشد.");
    } catch {
      setError("ارتباط قطع شد. وضعیت تایمر را بررسی کنید.");
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <article className="rounded-2xl border border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950 p-3 space-y-3 text-xs">
      <div className="flex items-center gap-3 flex-wrap">
        {timer.photoUrl && <PhotoPreview compact src={timer.photoUrl} alt={`تصویر شروع مراقبت ${side}`} />}
        <div className="flex-1 min-w-32 space-y-1">
          <h3 className="text-sm font-black break-words">{timer.taskTitle || "مراقبت DVT"} · {side}</h3>
          <p>شروع توسط {timer.starterName || "نامشخص"} · {formatJalaliDateTime(timer.startTime)}</p>
          <p>{timer.occurrenceTime ? `نوبت ${toPersianDigits(timer.occurrenceTime)}` : "موردی"}{!timer.photoUrl && " · بدون تصویر"}</p>
        </div>
        <span dir="ltr" className="font-mono text-xl font-bold text-teal-800 dark:text-teal-200">{toPersianDigits(time)}</span>
      </div>
      {timer.emergencyReason && <p className="text-amber-800 dark:text-amber-300 break-words">دلیل شروع اضطراری بدون عکس • {timer.emergencyReason}</p>}
      {stale && (
        <label className="block rounded-xl p-3 bg-amber-100 text-amber-950">
          بیش از ۴ ساعت گذشته است. مدت واقعی مراقبت را به دقیقه وارد کنید.
          <input inputMode="decimal" value={minutes} onChange={e => setMinutes(e.target.value)}
            className="mt-2 w-full rounded-lg p-2 bg-white text-slate-900" placeholder="حداکثر ۲۴۰ دقیقه" />
        </label>
      )}
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      <div className="flex gap-2 font-bold">
        <button disabled={busy} className="flex-1 min-h-11 rounded-xl bg-teal-700 text-white disabled:opacity-60"
          onClick={() => finish("STOP")}>پایان و ثبت</button>
        <button disabled={busy} className="px-4 rounded-xl border border-slate-400 disabled:opacity-60"
          onClick={() => finish("CANCEL")}>لغو تایمر</button>
      </div>
    </article>
  );
}

export default function SharedTimers({ timers, offline, refresh, clockOffset }: ReturnType<typeof useSharedTimers>) {
  if (!offline && !timers.length) return null;
  return (
    <section className="space-y-2 text-slate-900 dark:text-slate-100">
      <h2 className="flex items-center gap-2 font-black text-sm"><Timer size={18} />تایمرهای مشترک ({toPersianDigits(timers.length)})</h2>
      {offline && <button role="alert" onClick={refresh} className="text-xs font-bold text-amber-800 dark:text-amber-300">
        به‌روزرسانی تایمرها ناموفق بود. برای تلاش مجدد لمس کنید.
      </button>}
      {timers.map(timer => <RunningTimer key={timer.id} timer={timer} clockOffset={clockOffset} refresh={refresh} />)}
    </section>
  );
}
