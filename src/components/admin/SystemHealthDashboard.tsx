"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Database,
  DatabaseBackup,
  HardDrive,
  HelpCircle,
  MemoryStick,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";
import type { AdminSystemHealthPayload, ResourceWarning } from "@/lib/systemHealth";

const POLL_INTERVAL_MS = 45_000;

function formatBytesFa(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "در دسترس نیست";
  }
  const fmt = (val: number) => toPersianDigits(val >= 100 ? Math.round(val).toString() : val.toFixed(1).replace(/\.0$/, ""));
  if (bytes < 1024) return `${toPersianDigits(Math.round(bytes))} بایت`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${fmt(kb)} کیلوبایت`;
  const mb = kb / 1024;
  if (mb < 1024) return `${fmt(mb)} مگابایت`;
  const gb = mb / 1024;
  return `${fmt(gb)} گیگابایت`;
}

function formatPercentFa(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "در دسترس نیست";
  return `${toPersianDigits(pct.toFixed(pct % 1 === 0 ? 0 : 1))}٪`;
}

function formatDurationFa(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "در دسترس نیست";
  }
  const s = Math.floor(seconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${toPersianDigits(days)} روز و ${toPersianDigits(hours)} ساعت`;
  if (hours > 0) return `${toPersianDigits(hours)} ساعت و ${toPersianDigits(mins)} دقیقه`;
  return `${toPersianDigits(Math.max(1, mins))} دقیقه`;
}

function formatTimestampFa(iso: string | null | undefined): string {
  if (!iso) return "ثبت نشده";
  return formatJalaliDateTime(iso);
}

function statusMeta(status: AdminSystemHealthPayload["overallStatus"]) {
  switch (status) {
    case "ok":
      return {
        label: "سالم",
        badgeClass: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800",
        Icon: CheckCircle2,
      };
    case "warning":
      return {
        label: "نیازمند توجه",
        badgeClass: "bg-amber-100 text-amber-950 dark:bg-amber-900/50 dark:text-amber-200 border-amber-200 dark:border-amber-800",
        Icon: AlertTriangle,
      };
    case "critical":
      return {
        label: "بحرانی",
        badgeClass: "bg-rose-100 text-rose-950 dark:bg-rose-900/50 dark:text-rose-200 border-rose-200 dark:border-rose-800",
        Icon: AlertCircle,
      };
    default:
      return {
        label: "اطلاعات در دسترس نیست",
        badgeClass: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700",
        Icon: HelpCircle,
      };
  }
}

function barTone(pct: number | null | undefined, warnAt = 80, critAt = 90): string {
  if (pct === null || pct === undefined) return "bg-slate-300 dark:bg-slate-700";
  if (pct >= critAt) return "bg-rose-600 dark:bg-rose-500";
  if (pct >= warnAt) return "bg-amber-500 dark:bg-amber-400";
  return "bg-emerald-600 dark:bg-emerald-500";
}

function warningStyle(sev: ResourceWarning["severity"]) {
  if (sev === "emergency") {
    return {
      label: "اضطراری",
      box: "bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-100",
      pill: "bg-rose-600 text-white",
      Icon: AlertCircle,
    };
  }
  if (sev === "critical") {
    return {
      label: "بحرانی",
      box: "bg-rose-50/80 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-950 dark:text-rose-100",
      pill: "bg-rose-600 text-white",
      Icon: AlertCircle,
    };
  }
  return {
    label: "نیازمند توجه",
    box: "bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100",
    pill: "bg-amber-600 text-white",
    Icon: AlertTriangle,
  };
}

function BoolPill({ ok, trueLabel = "فعال", falseLabel = "خطا", unknownLabel = "در دسترس نیست" }: {
  ok: boolean | null | undefined;
  trueLabel?: string;
  falseLabel?: string;
  unknownLabel?: string;
}) {
  if (ok === true) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2.5 py-0.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {trueLabel}
      </span>
    );
  }
  if (ok === false) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-2.5 py-0.5 text-xs font-bold text-rose-800 dark:text-rose-300">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {falseLabel}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-0.5 text-xs font-bold text-slate-600 dark:text-slate-300">
      <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {unknownLabel}
    </span>
  );
}

function maintLabel(status: string | null | undefined): string {
  switch (status) {
    case "ok": return "سالم";
    case "warning": return "نیازمند توجه";
    case "critical": return "بحرانی";
    case "emergency": return "اضطراری";
    default: return "در دسترس نیست";
  }
}

export default function SystemHealthDashboard({ initialData }: { initialData: AdminSystemHealthPayload }) {
  const [data, setData] = useState<AdminSystemHealthPayload>(initialData);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const fetchHealth = useCallback(async (isManual = false) => {
    if (inFlightRef.current && !isManual) return;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current = true;
    setRefreshing(true);

    try {
      const res = await fetch("/api/admin/system-health", {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const next: AdminSystemHealthPayload = await res.json();
      setData(next);
      setRefreshError(null);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setRefreshError("به‌روزرسانی موقتاً ناموفق بود؛ آخرین اطلاعات معتبر نمایش داده می‌شود.");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        inFlightRef.current = false;
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    let timerId: number | null = null;

    const startPolling = () => {
      if (timerId !== null) window.clearInterval(timerId);
      timerId = window.setInterval(() => {
        if (document.visibilityState === "visible") {
          void fetchHealth(false);
        }
      }, POLL_INTERVAL_MS);
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void fetchHealth(false);
        startPolling();
      } else if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    if (document.visibilityState === "visible") {
      startPolling();
    }
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (timerId !== null) window.clearInterval(timerId);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [fetchHealth]);

  const overall = statusMeta(data.overallStatus);
  const OverallIcon = overall.Icon;
  const host = data.host;
  const storage = data.storageBreakdown;
  const infra = data.infrastructure;

  const swapDisabled = host !== null && host.swap.totalBytes === 0;

  return (
    <div className="space-y-5 max-w-7xl mx-auto pb-20 md:pb-2">
      {/* Header & Section 1 — وضعیت کلی سامانه */}
      <section aria-labelledby="health-overview-heading" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 id="health-overview-heading" className="text-lg sm:text-[21px] font-black text-slate-900 dark:text-slate-100">
                سلامت سامانه و سرور
              </h1>
              <span
                data-testid="overall-status-badge"
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-extrabold ${overall.badgeClass}`}
              >
                <OverallIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                {overall.label}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              آخرین به‌روزرسانی: <span className="font-semibold text-slate-700 dark:text-slate-300">{formatTimestampFa(data.generatedAt)}</span>
              {data.monitoring.collectedAt && (
                <>
                  {" · "}پایش سرور: <span className="font-semibold text-slate-700 dark:text-slate-300">{formatTimestampFa(data.monitoring.collectedAt)}</span>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchHealth(true)}
            disabled={refreshing}
            data-testid="refresh-health-btn"
            className="inline-flex items-center gap-2 min-h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            {refreshing ? "در حال بررسی..." : "به‌روزرسانی"}
          </button>
        </div>

        {refreshError && (
          <div role="status" className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-3.5 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{refreshError}</span>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 p-3 min-w-0">
            <p className="text-xs text-slate-500 dark:text-slate-400">نسخهٔ برنامه</p>
            <p dir="ltr" className="mt-1 text-base font-black text-slate-900 dark:text-slate-100 text-right">
              v{data.application.version}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              آخرین استقرار: {formatTimestampFa(infra?.lastDeployAt)}
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 p-3 min-w-0">
            <p className="text-xs text-slate-500 dark:text-slate-400">زمان فعالیت برنامه</p>
            <p className="mt-1 text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
              {formatDurationFa(data.application.uptimeSeconds)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              آپتایم سرور میزبان: {formatDurationFa(host?.uptimeSeconds)}
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 p-3 min-w-0">
            <p className="text-xs text-slate-500 dark:text-slate-400">پایگاه داده</p>
            <div className="mt-1.5">
              <BoolPill ok={data.database.accessible} trueLabel="سالم" falseLabel="قطع" />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              تأخیر پاسخ: {data.database.latencyMs !== null ? `${toPersianDigits(data.database.latencyMs)} میلی‌ثانیه` : "در دسترس نیست"}
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 p-3 min-w-0">
            <p className="text-xs text-slate-500 dark:text-slate-400">آمادگی منابع انسانی</p>
            <div className="mt-1.5">
              <BoolPill ok={data.database.hrReady} trueLabel="آماده" falseLabel="ناقص" />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              کلید بانکی: {data.database.bankKeyVerified ? "تأییدشده" : "نیازمند بررسی"}
            </p>
          </div>
        </div>
      </section>

      {/* Resource Warnings */}
      {data.warnings.length > 0 && (
        <section aria-labelledby="health-warnings-heading" className="space-y-2" data-testid="warnings-section">
          <h2 id="health-warnings-heading" className="text-sm font-black text-slate-800 dark:text-slate-200 px-1">
            هشدارها و موارد نیازمند توجه ({toPersianDigits(data.warnings.length)})
          </h2>
          <div className="space-y-2">
            {data.warnings.map((w) => {
              const st = warningStyle(w.severity);
              const WIcon = st.Icon;
              return (
                <div
                  key={w.id}
                  data-testid={`warning-${w.id}`}
                  className={`rounded-2xl border p-3.5 flex items-start gap-3 ${st.box}`}
                >
                  <WIcon className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${st.pill}`}>
                        {st.label}
                      </span>
                      <p className="text-sm font-extrabold">{w.title}</p>
                    </div>
                    <p className="text-xs opacity-90 leading-relaxed">{w.detail}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Section 2 — منابع سرور (میزبان) */}
      <section aria-labelledby="host-resources-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <Server className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <h2 id="host-resources-heading" className="text-base font-black text-slate-900 dark:text-slate-100">
              منابع سرور میزبان
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {data.monitoring.source === "host_collector"
              ? data.monitoring.stale
                ? "اسنپ‌شات میزبان (قدیمی)"
                : "اندازه‌گیری مستقیم از سرور میزبان"
              : "پایشگر میزبان در دسترس نیست"}
          </span>
        </div>

        {!host ? (
          <div
            data-testid="monitoring-unavailable-card"
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 text-sm text-slate-600 dark:text-slate-300 flex items-start gap-3"
          >
            <HelpCircle className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-bold text-slate-800 dark:text-slate-100">اطلاعات منابع سرور میزبان در دسترس نیست</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                سرویس اصلی مراقبت و پایگاه داده بدون وابستگی به این بخش فعال است. برای نمایش دقیق CPU، رم، Swap و دیسک، جمع‌آورندهٔ پایش سرور باید فعال باشد.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {/* CPU */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <Cpu className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
                  پردازنده (CPU)
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                  {formatPercentFa(host.cpu.utilizationPercent)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="درصد مصرف پردازنده"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={host.cpu.utilizationPercent ?? undefined}
                className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all ${barTone(host.cpu.sustainedPercent ?? host.cpu.utilizationPercent, 80, 92)}`}
                  style={{ width: `${Math.min(100, Math.max(0, host.cpu.utilizationPercent ?? 0))}%` }}
                />
              </div>
              <dl className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between gap-2">
                  <dt>تعداد هسته منطقی</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {host.cpu.cores !== null ? `${toPersianDigits(host.cpu.cores)} هسته` : "در دسترس نیست"}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>میانگین پایدار</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {formatPercentFa(host.cpu.sustainedPercent)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>بار ۱ و ۵ دقیقه‌ای</dt>
                  <dd dir="ltr" className="font-bold text-slate-700 dark:text-slate-200">
                    {host.cpu.load1m !== null && host.cpu.load5m !== null
                      ? `${toPersianDigits(host.cpu.load1m.toFixed(2))} / ${toPersianDigits(host.cpu.load5m.toFixed(2))}`
                      : "—"}
                  </dd>
                </div>
              </dl>
            </div>

            {/* RAM */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <MemoryStick className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" aria-hidden="true" />
                  حافظهٔ رم (RAM)
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                  {formatPercentFa(host.memory.usedPercent)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="درصد مصرف حافظه رم"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={host.memory.usedPercent ?? undefined}
                className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all ${barTone(host.memory.usedPercent, 85, 92)}`}
                  style={{ width: `${Math.min(100, Math.max(0, host.memory.usedPercent ?? 0))}%` }}
                />
              </div>
              <dl className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between gap-2">
                  <dt>کل حافظهٔ فیزیکی</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">{formatBytesFa(host.memory.totalBytes)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>در حال استفاده</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">{formatBytesFa(host.memory.usedBytes)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>در دسترس واقعی</dt>
                  <dd className="font-bold text-emerald-700 dark:text-emerald-400">{formatBytesFa(host.memory.availableBytes)}</dd>
                </div>
              </dl>
            </div>

            {/* Disk */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <HardDrive className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                  فضای دیسک اصلی
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                  {formatPercentFa(host.disk.usedPercent)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="درصد مصرف دیسک اصلی"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={host.disk.usedPercent ?? undefined}
                className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all ${barTone(host.disk.usedPercent, 80, 90)}`}
                  style={{ width: `${Math.min(100, Math.max(0, host.disk.usedPercent ?? 0))}%` }}
                />
              </div>
              <dl className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between gap-2">
                  <dt>ظرفیت کل</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">{formatBytesFa(host.disk.totalBytes)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>مصرف‌شده / آزاد</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {formatBytesFa(host.disk.usedBytes)} / {formatBytesFa(host.disk.availableBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>مصرف Inode</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">{formatPercentFa(host.disk.inodesUsedPercent)}</dd>
                </div>
              </dl>
            </div>

            {/* Swap */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <Activity className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                  حافظهٔ Swap
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                  {swapDisabled ? "غیرفعال" : formatPercentFa(host.swap.usedPercent)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="درصد مصرف حافظه Swap"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={swapDisabled ? 0 : (host.swap.usedPercent ?? undefined)}
                className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all ${swapDisabled ? "bg-slate-300 dark:bg-slate-700" : barTone(host.swap.usedPercent, 75, 85)}`}
                  style={{ width: `${swapDisabled ? 0 : Math.min(100, Math.max(0, host.swap.usedPercent ?? 0))}%` }}
                />
              </div>
              <dl className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <div className="flex justify-between gap-2">
                  <dt>ظرفیت کل Swap</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {swapDisabled ? "بدون Swap" : formatBytesFa(host.swap.totalBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>میزان استفاده‌شده</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {swapDisabled ? "—" : formatBytesFa(host.swap.usedBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>فضای آزاد Swap</dt>
                  <dd className="font-bold text-slate-700 dark:text-slate-200">
                    {swapDisabled ? "—" : formatBytesFa(host.swap.freeBytes)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </section>

      {/* Sections 3, 4, 5 — Storage Breakdown, DB Health, Backup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Section 3 — فضای ذخیره‌سازی برنامه */}
        <section aria-labelledby="app-storage-heading" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 id="app-storage-heading" className="text-base font-black text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
              <HardDrive className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" aria-hidden="true" />
              فضای ذخیره‌سازی برنامه
            </h2>
            {storage?.measuredAt && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                اندازه‌گیری: {formatTimestampFa(storage.measuredAt)}
              </span>
            )}
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">پایگاه دادهٔ اصلی</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.databaseBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">فایل‌های WAL / SHM پایگاه داده</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.databaseWalBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">تصاویر بالینی و پیوست‌ها</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.clinicalUploadsBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">اسناد پزشکی</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.medicalDocumentsBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">سایر فایل‌های دادهٔ برنامه</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.otherAppDataBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">فضای پشتیبان‌ها</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.backupsBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">فضای واقعی Docker روی دیسک</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.dockerStorageBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">ژورنال سیستم‌عامل</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">{formatBytesFa(storage?.journalBytes)}</dd>
            </div>
          </dl>
        </section>

        {/* Section 4 — سلامت پایگاه داده */}
        <section aria-labelledby="db-health-heading" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3 min-w-0">
          <h2 id="db-health-heading" className="text-base font-black text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
            <Database className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
            سلامت پایگاه داده و دسترسی ذخیره‌سازی
          </h2>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">دسترس‌پذیری پایگاه داده</dt>
              <dd><BoolPill ok={data.database.accessible} trueLabel="متصل" falseLabel="قطع" /></dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">تأخیر کوئری</dt>
              <dd className="font-bold text-slate-900 dark:text-slate-100">
                {data.database.latencyMs !== null ? `${toPersianDigits(data.database.latencyMs)} میلی‌ثانیه` : "در دسترس نیست"}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">آخرین بررسی یکپارچگی (دوره‌ای)</dt>
              <dd className="text-left">
                <BoolPill
                  ok={data.database.integrityStatus === "ok" ? true : data.database.integrityStatus === "error" ? false : null}
                  trueLabel="سالم"
                  falseLabel="خطا"
                  unknownLabel="ثبت نشده"
                />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">زمان آخرین بررسی یکپارچگی</dt>
              <dd className="font-bold text-slate-700 dark:text-slate-200 text-xs sm:text-sm">
                {formatTimestampFa(data.database.integrityCheckedAt)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">آمادگی ساختار و منابع انسانی</dt>
              <dd><BoolPill ok={data.database.schemaReady && data.database.hrReady} trueLabel="آماده" falseLabel="ناقص" /></dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">قابلیت نوشتن فایل‌ها و تصاویر</dt>
              <dd><BoolPill ok={data.database.uploadsWritable} trueLabel="قابل نوشتن" falseLabel="خطا" /></dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">قابلیت نوشتن اسناد پزشکی</dt>
              <dd><BoolPill ok={data.database.documentsWritable} trueLabel="قابل نوشتن" falseLabel="خطا" /></dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-slate-600 dark:text-slate-300">قابلیت نوشتن پشتیبان‌ها</dt>
              <dd><BoolPill ok={data.database.backupsWritable} trueLabel="قابل نوشتن" falseLabel="خطا" /></dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Section 5 — پشتیبان‌گیری و بازیابی */}
      <section aria-labelledby="backup-health-heading" data-testid="backup-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="backup-health-heading" className="text-base font-black text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
            <DatabaseBackup className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            پشتیبان‌گیری و بازیابی
          </h2>
          <Link
            href="/backups"
            className="inline-flex items-center gap-1.5 min-h-10 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold transition-colors"
          >
            مدیریت پشتیبان‌گیری
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">تاریخ آخرین پشتیبان موفق</p>
            <p className="mt-1 font-bold text-slate-900 dark:text-slate-100">
              {formatTimestampFa(data.backups.lastSuccessfulBackupAt)}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">حجم جدیدترین نسخهٔ پشتیبان</p>
            <p className="mt-1 font-bold text-slate-900 dark:text-slate-100">
              {formatBytesFa(data.backups.latestBackupBytes)}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">تعداد و کل فضای پشتیبان‌ها</p>
            <p className="mt-1 font-bold text-slate-900 dark:text-slate-100">
              {toPersianDigits(data.backups.availableBackupsCount)} نسخه · {formatBytesFa(data.backups.totalBackupBytes)}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3 flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">در دسترس بودن پشتیبان</span>
            <BoolPill ok={data.backups.available} trueLabel="موجود" falseLabel="موجود نیست" />
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3 flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">آمادگی رمزگذاری پشتیبان</span>
            <BoolPill ok={data.backups.encryptionReady} trueLabel="آماده" falseLabel="غیرفعال" />
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">آخرین تأیید بازیابی ثبت‌شده</p>
            <p className="mt-1 font-bold text-slate-900 dark:text-slate-100">
              {formatTimestampFa(data.backups.lastRestoreVerifiedAt)}
            </p>
          </div>
        </div>
      </section>

      {/* Section 6 — وضعیت زیرساخت و انتشار */}
      <section aria-labelledby="infra-status-heading" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="infra-status-heading" className="text-base font-black text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" aria-hidden="true" />
            وضعیت زیرساخت و انتشار
          </h2>
          <button
            type="button"
            aria-expanded={detailsOpen}
            aria-controls="infra-technical-details"
            data-testid="toggle-infra-details"
            onClick={() => setDetailsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 min-h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <span>جزئیات فنی</span>
            <ChevronDown className={`w-4 h-4 transition-transform ${detailsOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">نسخهٔ فعال</p>
            <p dir="ltr" className="mt-1 font-black text-slate-900 dark:text-slate-100 text-right">
              v{data.application.version}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">نسخه‌های بازگشت آماده</p>
            <p className="mt-1 font-black text-slate-900 dark:text-slate-100">
              {infra?.rollbackAvailableCount !== null && infra?.rollbackAvailableCount !== undefined
                ? `${toPersianDigits(infra.rollbackAvailableCount)} نسخه`
                : "در دسترس نیست"}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">وضعیت نگهداری دیسک</p>
            <p className="mt-1 font-black text-slate-900 dark:text-slate-100">
              {maintLabel(infra?.storageMaintenanceStatus)}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 p-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">آخرین استقرار موفق</p>
            <p className="mt-1 font-bold text-xs sm:text-sm text-slate-900 dark:text-slate-100">
              {formatTimestampFa(infra?.lastDeployAt)}
            </p>
          </div>
        </div>

        {detailsOpen && (
          <div
            id="infra-technical-details"
            data-testid="infra-technical-details"
            className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-4"
          >
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 text-xs sm:text-sm">
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">شناسهٔ کوتاه انتشار (SHA)</dt>
                <dd dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100">
                  {infra?.releaseShaShort ?? "در دسترس نیست"}
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">پشتیبانی BuildKit</dt>
                <dd><BoolPill ok={infra?.buildkitAvailable} trueLabel="فعال" falseLabel="غیرفعال" /></dd>
              </div>
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">آخرین ممیزی روزانهٔ دیسک</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-200">{formatTimestampFa(infra?.lastStorageAuditAt)}</dd>
              </div>
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">تعداد تصاویر Docker</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-200">
                  {infra?.dockerImagesCount !== null && infra?.dockerImagesCount !== undefined
                    ? toPersianDigits(infra.dockerImagesCount)
                    : "در دسترس نیست"}
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">زمان فعالیت کانتینر</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-200">
                  {formatDurationFa(infra?.container.uptimeSeconds)}
                </dd>
              </div>
              <div className="flex justify-between gap-3 py-1 border-b border-slate-200/70 dark:border-slate-700/60">
                <dt className="text-slate-500 dark:text-slate-400">تعداد راه‌اندازی مجدد کانتینر</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-200">
                  {infra?.container.restartCount !== null && infra?.container.restartCount !== undefined
                    ? toPersianDigits(infra.container.restartCount)
                    : "در دسترس نیست"}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    </div>
  );
}
