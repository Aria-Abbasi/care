"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  Clock,
  History,
  Layers,
  Minus,
  RefreshCw,
  Repeat,
  Timer,
} from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import { formatDurationFa, formatDurationSummaryFa } from "@/lib/duration";
import { formatJalaliDateTime, tehranTodayISO, toPersianDigits } from "@/lib/jalali";
import {
  DVT_RANGE_OPTIONS,
  buildRangeParams,
  defaultCustomRange,
  readDvtRangeFromUrl,
  syncDvtRangeToUrl,
  dvtLegBadgeClass,
  dvtLegLabel,
  dvtRangeLabel,
  dvtStatusMeta,
  getCalendarDayCount,
  getCalendarDaySeconds,
  getLegActiveTimer,
  getLegAvgSeconds,
  getLegCount,
  getLegLastSessionAt,
  getLegSeconds,
  type DvtRange,
  type DvtSummaryResponse,
} from "./types";

interface DvtOverviewSectionProps {
  refreshTick: number;
  onGoToTab: (tab: "timers" | "history" | "gallery" | "measurements" | "reports") => void;
}

function calendarCellIntensity(totalSeconds: number): string {
  const mins = totalSeconds / 60;
  if (mins <= 0) {
    return "bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700/70 text-slate-500 dark:text-slate-400";
  }
  if (mins < 30) {
    return "bg-teal-100 dark:bg-teal-950/70 border-teal-200 dark:border-teal-800 text-teal-900 dark:text-teal-200";
  }
  if (mins < 60) {
    return "bg-teal-300/80 dark:bg-teal-800/70 border-teal-400 dark:border-teal-700 text-teal-950 dark:text-teal-100";
  }
  if (mins < 120) {
    return "bg-teal-500 dark:bg-teal-600 border-teal-600 dark:border-teal-500 text-white";
  }
  return "bg-teal-700 dark:bg-teal-500 border-teal-800 dark:border-teal-400 text-white";
}

export default function DvtOverviewSection({
  refreshTick,
  onGoToTab,
}: DvtOverviewSectionProps) {
  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [summary, setSummary] = useState<DvtSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    setIsMounted(true);
    const initial = readDvtRangeFromUrl("today");
    setRange(initial.range);
    setCustomFrom(initial.from);
    setCustomTo(initial.to);
    setUrlHydrated(true);
  }, []);

  useEffect(() => {
    if (!urlHydrated) return;
    syncDvtRangeToUrl(range, customFrom, customTo);
  }, [range, customFrom, customTo, urlHydrated]);

  useEffect(() => {
    const checkDay = () => {
      const nowDay = tehranTodayISO();
      if (nowDay !== tehranDay) {
        setTehranDay(nowDay);
        if (range === "today") {
          setCustomFrom(nowDay);
          setCustomTo(nowDay);
        }
      }
    };
    const interval = window.setInterval(checkDay, 30000);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, [tehranDay, range]);

  const fetchSummary = useCallback(async () => {
    if (range === "custom" && (!customFrom || !customTo)) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);
    try {
      const params = buildRangeParams(range, customFrom, customTo);
      const res = await fetch(`/api/dvt/summary?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "خطا در دریافت آمار مراقبت DVT");
      }
      const json: DvtSummaryResponse = await res.json();
      if (reqId !== reqIdRef.current) return;
      setSummary(json);
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      if ((err as { name?: string })?.name === "AbortError") return;
      setError((err as Error).message || "دریافت داده‌های خلاصه DVT ناموفق بود.");
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    if (!urlHydrated) return;
    void fetchSummary();
    return () => abortRef.current?.abort();
  }, [fetchSummary, refreshTick, urlHydrated, tehranDay]);

  const rangeText = dvtRangeLabel(range, customFrom, customTo);
  const dailyChart = summary?.dailyChart ?? [];
  const hasUnknownSeries = dailyChart.some((d) => d.unknownMinutes > 0);
  const calendarDays = summary?.calendarActivity ?? [];
  const prevComp = summary?.previousDayComparison;
  const deltaSeconds = prevComp?.deltaSeconds ?? 0;

  const rightSec = getLegSeconds(summary?.right);
  const leftSec = getLegSeconds(summary?.left);
  const unknownSec = getLegSeconds(summary?.unknown);
  const combinedSec = getLegSeconds(summary?.combined);
  const rightCount = getLegCount(summary?.right);
  const leftCount = getLegCount(summary?.left);
  const unknownCount = getLegCount(summary?.unknown);
  const combinedCount = getLegCount(summary?.combined);
  const rightAvgSec = getLegAvgSeconds(summary?.right);
  const leftAvgSec = getLegAvgSeconds(summary?.left);
  const combinedAvgSec = getLegAvgSeconds(summary?.combined);
  const rightActiveTimer = getLegActiveTimer(summary, "right");
  const leftActiveTimer = getLegActiveTimer(summary, "left");
  const rightLastAt = getLegLastSessionAt(summary, "right");
  const leftLastAt = getLegLastSessionAt(summary, "left");
  const todaySessionCount = prevComp?.todayCount ?? prevComp?.todaySessions ?? 0;
  const yesterdaySessionCount = prevComp?.yesterdayCount ?? prevComp?.yesterdaySessions ?? 0;

  return (
    <div className="space-y-5">
      {/* Range Selector Bar */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl max-w-full overflow-x-auto scrollbar-none">
            {DVT_RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`shrink-0 min-h-11 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                  range === opt.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm font-black"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={fetchSummary}
            disabled={loading}
            className="min-h-11 px-3 rounded-xl text-xs font-bold text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 inline-flex items-center gap-1.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>بروزرسانی</span>
          </button>
        </div>

        {range === "custom" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                از تاریخ
              </label>
              <JalaliDatePicker
                value={customFrom}
                onChange={setCustomFrom}
                ariaLabel="از تاریخ نمای کلی DVT"
                placeholder="انتخاب تاریخ شروع"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تا تاریخ
              </label>
              <JalaliDatePicker
                value={customTo}
                onChange={setCustomTo}
                ariaLabel="تا تاریخ نمای کلی DVT"
                placeholder="انتخاب تاریخ پایان"
              />
            </div>
          </div>
        )}
      </div>

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 text-rose-900 dark:text-rose-200">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-black">خطا در دریافت آمار مراقبت DVT</div>
              <p className="text-rose-800 dark:text-rose-300 mt-0.5">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={fetchSummary}
            className="min-h-11 px-4 rounded-xl bg-white dark:bg-rose-900/40 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-200 font-black shrink-0"
          >
            تلاش مجدد
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !summary ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-36 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse p-5"
            />
          ))}
        </div>
      ) : (
        <>
          {/* Primary 4 KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Right Leg */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-teal-200 dark:border-teal-800/70 shadow-sm flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-teal-800 dark:text-teal-300">پای راست</span>
                {rightActiveTimer ? (
                  <button
                    type="button"
                    onClick={() => onGoToTab("timers")}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    تایمر فعال
                  </button>
                ) : (
                  <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300">
                    {summary ? `${toPersianDigits(rightCount)} جلسه` : "—"}
                  </span>
                )}
              </div>
              <div className="text-2xl font-black text-teal-700 dark:text-teal-300">
                {summary ? formatDurationSummaryFa(rightSec) : "—"}
              </div>
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <div className="flex justify-between gap-2">
                  <span>میانگین هر جلسه:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {summary && rightCount > 0 ? formatDurationSummaryFa(rightAvgSec) : "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>آخرین جلسه:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                    {rightLastAt ? formatJalaliDateTime(rightLastAt) : "—"}
                  </span>
                </div>
              </div>
            </div>

            {/* Left Leg */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-indigo-200 dark:border-indigo-800/70 shadow-sm flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-indigo-800 dark:text-indigo-300">پای چپ</span>
                {leftActiveTimer ? (
                  <button
                    type="button"
                    onClick={() => onGoToTab("timers")}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    تایمر فعال
                  </button>
                ) : (
                  <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">
                    {summary ? `${toPersianDigits(leftCount)} جلسه` : "—"}
                  </span>
                )}
              </div>
              <div className="text-2xl font-black text-indigo-700 dark:text-indigo-300">
                {summary ? formatDurationSummaryFa(leftSec) : "—"}
              </div>
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <div className="flex justify-between gap-2">
                  <span>میانگین هر جلسه:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {summary && leftCount > 0 ? formatDurationSummaryFa(leftAvgSec) : "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>آخرین جلسه:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                    {leftLastAt ? formatJalaliDateTime(leftLastAt) : "—"}
                  </span>
                </div>
              </div>
            </div>

            {/* Combined */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-700 dark:text-slate-300">
                  مجموع مدت جلسات پاها
                </span>
                <Layers className="w-4 h-4 text-slate-400" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-slate-100">
                {summary ? formatDurationSummaryFa(combinedSec) : "—"}
              </div>
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <div className="flex justify-between gap-2">
                  <span>تعداد کل جلسات:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {summary ? `${toPersianDigits(combinedCount)} جلسه` : "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>میانگین کل:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {summary && combinedCount > 0 ? formatDurationSummaryFa(combinedAvgSec) : "—"}
                  </span>
                </div>
              </div>
            </div>

            {/* Unique Patient Elapsed Time */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-emerald-200 dark:border-emerald-800/70 shadow-sm flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-emerald-800 dark:text-emerald-300">
                  زمان واقعی سپری‌شده بیمار (بدون هم‌پوشانی)
                </span>
                <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              </div>
              <div className="text-2xl font-black text-emerald-700 dark:text-emerald-300">
                {summary ? formatDurationSummaryFa(summary.uniquePatientSeconds) : "—"}
              </div>
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <div className="flex justify-between gap-2">
                  <span>هم‌پوشانی حذف‌شده:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {summary ? formatDurationSummaryFa(summary.overlapSeconds ?? 0) : "—"}
                  </span>
                </div>
                {summary && summary.uniqueInsufficientCount > 0 ? (
                  <div className="text-[10px] text-amber-700 dark:text-amber-400">
                    {toPersianDigits(summary.uniqueInsufficientCount)} سابقه بدون بازه زمانی دقیق
                  </div>
                ) : (
                  <div className="flex justify-between gap-2">
                    <span>دوره انتخابی:</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                      {rangeText}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Secondary Row: Previous Day Comparison + Frequency & Gap + Status Counters */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Previous-Day Comparison Card */}
            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-black text-slate-800 dark:text-slate-200">
                  مقایسه امروز با دیروز
                </h3>
                {prevComp && (
                  <span
                    className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg text-[10px] font-black ${
                      deltaSeconds > 0
                        ? "bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300"
                        : deltaSeconds < 0
                          ? "bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300"
                          : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {deltaSeconds > 0 ? (
                      <ArrowUpRight className="w-3 h-3" />
                    ) : deltaSeconds < 0 ? (
                      <ArrowDownRight className="w-3 h-3" />
                    ) : (
                      <Minus className="w-3 h-3" />
                    )}
                    {deltaSeconds === 0
                      ? "برابر"
                      : `${deltaSeconds > 0 ? "+" : "−"}${formatDurationSummaryFa(Math.abs(deltaSeconds))}`}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">امروز</div>
                  <div className="font-black text-slate-900 dark:text-slate-100 mt-1">
                    {prevComp ? formatDurationSummaryFa(prevComp.todaySeconds) : "—"}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {prevComp ? `${toPersianDigits(todaySessionCount)} جلسه` : "—"}
                  </div>
                </div>
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">دیروز</div>
                  <div className="font-black text-slate-900 dark:text-slate-100 mt-1">
                    {prevComp ? formatDurationSummaryFa(prevComp.yesterdaySeconds) : "—"}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {prevComp ? `${toPersianDigits(yesterdaySessionCount)} جلسه` : "—"}
                  </div>
                </div>
              </div>
            </div>

            {/* Session Frequency & Avg Gap */}
            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-black text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Repeat className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>تکرار و فاصله جلسات</span>
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">میانگین روزانه</div>
                  <div className="font-black text-slate-900 dark:text-slate-100 mt-1">
                    {summary
                      ? `${toPersianDigits(Number(summary.frequencyPerDay || 0).toFixed(1))} جلسه`
                      : "—"}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">در هر روز</div>
                </div>
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">میانگین فاصله</div>
                  <div className="font-black text-slate-900 dark:text-slate-100 mt-1">
                    {summary?.avgGapSeconds != null
                      ? formatDurationSummaryFa(summary.avgGapSeconds)
                      : "—"}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">بین دو جلسه</div>
                </div>
              </div>
            </div>

            {/* Status Summary & Legacy Unknown */}
            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
              <h3 className="text-xs font-black text-slate-800 dark:text-slate-200">
                وضعیت رویدادهای این بازه
              </h3>
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="p-2.5 rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-800/60">
                  <div className="text-lg font-black text-rose-700 dark:text-rose-300">
                    {summary ? toPersianDigits(summary.cancelledCount) : "—"}
                  </div>
                  <div className="text-[10px] font-bold text-rose-800 dark:text-rose-400">لغوشده</div>
                </div>
                <div className="p-2.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/60">
                  <div className="text-lg font-black text-indigo-700 dark:text-indigo-300">
                    {summary ? toPersianDigits(summary.recoveredCount) : "—"}
                  </div>
                  <div className="text-[10px] font-bold text-indigo-800 dark:text-indigo-400">بازیابی‌شده</div>
                </div>
                <div className="p-2.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/60">
                  <div className="text-lg font-black text-amber-700 dark:text-amber-300">
                    {summary ? toPersianDigits(summary.undoneCount) : "—"}
                  </div>
                  <div className="text-[10px] font-bold text-amber-800 dark:text-amber-400">بازگردانی</div>
                </div>
              </div>
              {summary && unknownCount > 0 && (
                <div className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-600 dark:text-slate-300">
                    تاریخی (سمت نامشخص):
                  </span>
                  <span className="font-black text-slate-900 dark:text-slate-100">
                    {formatDurationSummaryFa(unknownSec)} ({toPersianDigits(unknownCount)})
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Dual-Leg Recharts Chart */}
          <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Timer className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                  <span>نمودار روزانه دقایق مراقبت پاها (پای راست و پای چپ)</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  روزهای بدون فعالیت نیز برای شفافیت روند نمایش داده می‌شوند
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
                <span className="flex items-center gap-1.5 text-teal-700 dark:text-teal-400">
                  <span className="w-3 h-3 rounded bg-teal-600 inline-block" />
                  پای راست
                </span>
                <span className="flex items-center gap-1.5 text-indigo-700 dark:text-indigo-400">
                  <span className="w-3 h-3 rounded bg-indigo-600 inline-block" />
                  پای چپ
                </span>
                {hasUnknownSeries && (
                  <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                    <span className="w-3 h-3 rounded bg-slate-500 inline-block" />
                    سمت نامشخص
                  </span>
                )}
              </div>
            </div>

            <div className="h-72 w-full" dir="ltr">
              {isMounted && dailyChart.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dailyChart} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.35} />
                    <XAxis
                      dataKey="jalaliDate"
                      stroke="#94a3b8"
                      fontSize={11}
                      tickLine={false}
                      minTickGap={16}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      stroke="#94a3b8"
                      fontSize={11}
                      tickLine={false}
                      tickFormatter={(v) => toPersianDigits(v)}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || !payload.length) return null;
                        const row = payload[0]?.payload;
                        if (!row) return null;
                        return (
                          <div
                            dir="rtl"
                            className="rounded-2xl bg-slate-900/95 text-white p-3 shadow-xl border border-slate-700 text-xs space-y-1.5 min-w-[210px]"
                          >
                            <div className="font-black text-slate-200 border-b border-slate-700 pb-1">
                              {row.jalaliDate}
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-teal-300 font-bold">پای راست:</span>
                              <span>
                                {formatDurationSummaryFa(row.rightSeconds)} ({toPersianDigits(row.rightCount)} جلسه)
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-indigo-300 font-bold">پای چپ:</span>
                              <span>
                                {formatDurationSummaryFa(row.leftSeconds)} ({toPersianDigits(row.leftCount)} جلسه)
                              </span>
                            </div>
                            {row.unknownMinutes > 0 && (
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-slate-300 font-bold">سمت نامشخص:</span>
                                <span>
                                  {formatDurationSummaryFa(row.unknownSeconds)} ({toPersianDigits(row.unknownCount)} جلسه)
                                </span>
                              </div>
                            )}
                            <div className="flex items-center justify-between gap-3 pt-1 border-t border-slate-700">
                              <span className="text-emerald-300 font-bold">زمان یکتای بیمار:</span>
                              <span className="font-black">
                                {formatDurationSummaryFa(Math.round((row.uniqueMinutes || 0) * 60))}
                              </span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="rightMinutes" name="پای راست" fill="#0d9488" radius={[5, 5, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="leftMinutes" name="پای چپ" fill="#4f46e5" radius={[5, 5, 0, 0]} maxBarSize={28} />
                    {hasUnknownSeries && (
                      <Bar dataKey="unknownMinutes" name="سمت نامشخص" fill="#64748b" radius={[5, 5, 0, 0]} maxBarSize={28} />
                    )}
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-400 text-sm">
                  {loading ? "در حال بارگذاری نمودار..." : "در این بازه داده‌ای برای نمایش وجود ندارد."}
                </div>
              )}
            </div>
          </div>

          {/* Jalali Calendar Activity Grid + Recent Activities */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Jalali Calendar Activity Grid */}
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>تقویم میزان فعالیت روزانه</span>
                </h3>
                <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  <span>کم</span>
                  <span className="w-3 h-3 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
                  <span className="w-3 h-3 rounded bg-teal-100 dark:bg-teal-950/70 border border-teal-200 dark:border-teal-800" />
                  <span className="w-3 h-3 rounded bg-teal-300/80 dark:bg-teal-800/70" />
                  <span className="w-3 h-3 rounded bg-teal-500 dark:bg-teal-600" />
                  <span className="w-3 h-3 rounded bg-teal-700 dark:bg-teal-500" />
                  <span>زیاد</span>
                </div>
              </div>

              {calendarDays.length > 0 ? (
                <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-7 gap-2">
                  {calendarDays.map((day) => {
                    const daySeconds = getCalendarDaySeconds(day);
                    const dayCount = getCalendarDayCount(day);
                    return (
                      <div
                        key={day.dateIso}
                        title={`${day.jalaliFullDate || day.jalaliDate} — ${formatDurationSummaryFa(daySeconds)} (راست: ${toPersianDigits(day.rightCount)} | چپ: ${toPersianDigits(day.leftCount)})`}
                        className={`p-2 rounded-2xl border text-center transition ${calendarCellIntensity(daySeconds)}`}
                      >
                        <div className="text-[10px] font-black truncate">{day.jalaliDate}</div>
                        <div className="text-[11px] font-black mt-1">
                          {daySeconds > 0 ? formatDurationSummaryFa(daySeconds) : "۰ دقیقه"}
                        </div>
                        <div className="text-[9px] opacity-85 mt-0.5">
                          {dayCount > 0
                            ? `ر:${toPersianDigits(day.rightCount)} · چ:${toPersianDigits(day.leftCount)}`
                            : "بدون ثبت"}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-400">
                  داده‌ای برای تقویم فعالیت موجود نیست.
                </div>
              )}
            </div>

            {/* Recent Items Preview */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                  <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <History className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    <span>آخرین فعالیت‌های این بازه</span>
                  </h3>
                </div>

                {summary?.recentItems && summary.recentItems.length > 0 ? (
                  <div className="space-y-2">
                    {summary.recentItems.slice(0, 5).map((item) => {
                      const st = dvtStatusMeta(item.status);
                      return (
                        <div
                          key={item.id}
                          className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 flex items-start justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${dvtLegBadgeClass(item.legSide)}`}
                              >
                                {dvtLegLabel(item.legSide)}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${st.badgeClass}`}
                              >
                                {st.label}
                              </span>
                            </div>
                            <div className="font-bold text-slate-800 dark:text-slate-200 truncate">
                              {item.taskTitle}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {formatJalaliDateTime(item.startedAt)}
                              {item.starterName ? ` · ${item.starterName}` : ""}
                            </div>
                          </div>
                          <div className="shrink-0 font-black text-teal-700 dark:text-teal-300">
                            {item.durationSeconds != null
                              ? formatDurationFa(item.durationSeconds, { omitSecondsAtHour: true })
                              : "—"}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs text-slate-400">
                    در این بازه فعالیتی ثبت نشده است.
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => onGoToTab("history")}
                className="w-full min-h-11 px-4 py-2 rounded-2xl bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/50 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 font-black text-xs flex items-center justify-center gap-1.5 transition"
              >
                <span>مشاهده تاریخچه کامل و فیلترهای پیشرفته</span>
                <ArrowLeft className="w-4 h-4" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
