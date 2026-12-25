"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  Ruler,
} from "lucide-react";
import {
  formatJalaliDate,
  formatJalaliDateTime,
  toEnglishDigits,
  tehranMoment,
  tehranTodayISO,
  toPersianDigits,
} from "@/lib/jalali";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import {
  DVT_RANGE_OPTIONS,
  buildRangeParams,
  defaultCustomRange,
  readDvtRangeFromUrl,
  syncDvtRangeToUrl,
  dvtLegBadgeClass,
  dvtLegLabel,
  dvtSiteLabel,
  getMeasurementCm,
  type DvtMeasurement,
  type DvtRange,
} from "./types";

interface DvtMeasurementsSectionProps {
  userRole: string;
  refreshTick: number;
}

const SITES: Array<{ id: "calf" | "thigh" | "ankle"; label: string }> = [
  { id: "calf", label: "ساق پا" },
  { id: "thigh", label: "ران" },
  { id: "ankle", label: "مچ پا" },
];

export default function DvtMeasurementsSection({
  userRole,
  refreshTick,
}: DvtMeasurementsSectionProps) {
  const canRecord = userRole === "ADMIN" || userRole === "NURSE";

  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [measurements, setMeasurements] = useState<DvtMeasurement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chartSite, setChartSite] = useState<"calf" | "thigh" | "ankle">("calf");
  const [isMounted, setIsMounted] = useState(false);

  // Record form state
  const [legSide, setLegSide] = useState<"right" | "left">("right");
  const [site, setSite] = useState<"calf" | "thigh" | "ankle">("calf");
  const [valueCmInput, setValueCmInput] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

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

  const fetchMeasurements = useCallback(async () => {
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const params = buildRangeParams(range, customFrom, customTo);
      const res = await fetch(`/api/dvt/measurements?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "خطا در دریافت اندازه‌گیری‌های دور پا");
      }
      const json = await res.json();
      setMeasurements(json.measurements || []);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setError((err as Error).message || "بارگذاری اندازه‌گیری‌ها ناموفق بود.");
    } finally {
      setLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    if (!urlHydrated) return;
    void fetchMeasurements();
    return () => abortRef.current?.abort();
  }, [fetchMeasurements, refreshTick, urlHydrated, tehranDay]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canRecord || submitting) return;
    setFormError(null);
    setSuccessMsg(null);

    const cleanNum = toEnglishDigits(valueCmInput.trim()).replace("٫", ".");
    const valueCm = Number(cleanNum);
    if (!cleanNum || !Number.isFinite(valueCm) || valueCm < 10 || valueCm > 120) {
      setFormError("اندازه دور پا باید عددی بین ۱۰ تا ۱۲۰ سانتی‌متر باشد.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/dvt/measurements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legSide,
          site,
          valueCm: Math.round(valueCm * 10) / 10,
          notes: notes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(json.error || "ثبت اندازه‌گیری انجام نشد.");
        return;
      }
      setValueCmInput("");
      setNotes("");
      setChartSite(site);
      setSuccessMsg(
        `اندازه دور ${dvtSiteLabel(site)} ${dvtLegLabel(legSide)} (${toPersianDigits(
          Math.round(valueCm * 10) / 10
        )} سانتی‌متر) با موفقیت ثبت شد.`
      );
      void fetchMeasurements();
    } catch {
      setFormError("ارتباط با سرور برقرار نشد.");
    } finally {
      setSubmitting(false);
    }
  }

  // Group chronologically by Jalali date for the selected site to compare right vs left
  const trendData = useMemo(() => {
    const filtered = measurements
      .filter((m) => m.site === chartSite && (m.legSide === "right" || m.legSide === "left"))
      .slice()
      .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

    const byDay = new Map<
      string,
      {
        dayKey: string;
        jalaliDate: string;
        right?: number;
        left?: number;
      }
    >();

    for (const m of filtered) {
      const jalaliDate = m.jalaliDate || formatJalaliDate(m.recordedAt);
      const dayKey: string = tehranMoment(m.recordedAt).locale("en").format("YYYY-MM-DD");
      const existing = byDay.get(dayKey) ?? { dayKey, jalaliDate };
      const cm = getMeasurementCm(m);
      if (cm === null) continue;
      if (m.legSide === "right") existing.right = cm;
      if (m.legSide === "left") existing.left = cm;
      byDay.set(dayKey, existing);
    }

    return Array.from(byDay.values()).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
  }, [measurements, chartSite]);

  const latestRight = useMemo(
    () => measurements.find((m) => m.site === chartSite && m.legSide === "right") ?? null,
    [measurements, chartSite]
  );
  const latestLeft = useMemo(
    () => measurements.find((m) => m.site === chartSite && m.legSide === "left") ?? null,
    [measurements, chartSite]
  );
  const rightCm = latestRight ? getMeasurementCm(latestRight) : null;
  const leftCm = latestLeft ? getMeasurementCm(latestLeft) : null;
  const latestDiff = rightCm !== null && leftCm !== null
    ? Math.round((rightCm - leftCm) * 10) / 10 : null;

  return (
    <div className="space-y-5">
      {/* Record Form (ADMIN & NURSE only) */}
      {canRecord && (
        <form
          onSubmit={handleSubmit}
          className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Ruler className="w-5 h-5 text-teal-600 dark:text-teal-400" />
              <span>ثبت اندازه دور پا (سانتی‌متر)</span>
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {/* Leg Side */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                سمت پا
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {(["right", "left"] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setLegSide(side)}
                    className={`min-h-11 rounded-xl border font-black transition ${
                      legSide === side
                        ? side === "right"
                          ? "bg-teal-600 border-teal-600 text-white"
                          : "bg-indigo-600 border-indigo-600 text-white"
                        : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {dvtLegLabel(side)}
                  </button>
                ))}
              </div>
            </div>

            {/* Site */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                محل اندازه‌گیری
              </label>
              <select
                value={site}
                onChange={(e) => setSite(e.target.value as "calf" | "thigh" | "ankle")}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                {SITES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Value CM */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                مقدار (سانتی‌متر)
              </label>
              <input
                inputMode="decimal"
                required
                value={valueCmInput}
                onChange={(e) => setValueCmInput(e.target.value)}
                placeholder="مثلاً ۳۸.۵"
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              />
            </div>

            {/* Notes */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                توضیحات (اختیاری)
              </label>
              <input
                type="text"
                maxLength={500}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="مثلاً ۱۰ سانتی‌متر زیر زانو..."
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium"
              />
            </div>
          </div>

          {formError && (
            <div role="alert" className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-11 px-5 rounded-2xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              <span>{submitting ? "در حال ثبت..." : "ثبت اندازه‌گیری"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-3 text-xs">
          <span className="font-bold text-rose-800 dark:text-rose-200">{error}</span>
          <button
            type="button"
            onClick={fetchMeasurements}
            className="min-h-11 px-4 rounded-xl bg-white dark:bg-rose-900/40 border border-rose-300 text-rose-700 dark:text-rose-200 font-black inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تلاش مجدد</span>
          </button>
        </div>
      )}

      {/* Trend Chart + Latest Comparison */}
      <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
              نمودار روند اندازه دور پا (مقایسه پای راست و چپ)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              مقادیر ثبت‌شده بر حسب سانتی‌متر
            </p>
          </div>

          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl">
            {SITES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setChartSite(s.id)}
                className={`min-h-10 px-3 rounded-xl text-xs font-bold transition ${
                  chartSite === s.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs font-black"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Date Range Filter (defaults to Today) */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl max-w-full overflow-x-auto scrollbar-none">
            {DVT_RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`shrink-0 min-h-10 whitespace-nowrap px-3 py-1 rounded-lg text-xs font-bold transition ${
                  range === opt.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs font-black"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {range === "custom" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  از تاریخ
                </label>
                <JalaliDatePicker
                  value={customFrom}
                  onChange={setCustomFrom}
                  ariaLabel="از تاریخ"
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
                  ariaLabel="تا تاریخ"
                  placeholder="انتخاب تاریخ پایان"
                />
              </div>
            </div>
          )}
        </div>

        {/* Latest Right vs Left Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-2xl bg-teal-50/60 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/70">
            <div className="font-bold text-teal-800 dark:text-teal-300">
              آخرین اندازه پای راست ({dvtSiteLabel(chartSite)})
            </div>
            <div className="text-xl font-black text-teal-700 dark:text-teal-300 mt-1">
              {rightCm !== null ? `${toPersianDigits(rightCm)} سم` : "—"}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              {latestRight ? formatJalaliDateTime(latestRight.recordedAt) : "ثبت نشده"}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70">
            <div className="font-bold text-indigo-800 dark:text-indigo-300">
              آخرین اندازه پای چپ ({dvtSiteLabel(chartSite)})
            </div>
            <div className="text-xl font-black text-indigo-700 dark:text-indigo-300 mt-1">
              {leftCm !== null ? `${toPersianDigits(leftCm)} سم` : "—"}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              {latestLeft ? formatJalaliDateTime(latestLeft.recordedAt) : "ثبت نشده"}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <div className="font-bold text-slate-700 dark:text-slate-300">
              اختلاف آخرین اندازه‌ها (راست منهای چپ)
            </div>
            <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1">
              {latestDiff !== null
                ? `${latestDiff > 0 ? "+" : ""}${toPersianDigits(latestDiff)} سم`
                : "—"}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
              مقایسه عددی دو پا
            </div>
          </div>
        </div>

        {/* Recharts LineChart */}
        <div className="flex items-center justify-end gap-4 text-xs font-bold">
          <span className="flex items-center gap-1.5 text-teal-700 dark:text-teal-400">
            <span className="w-3 h-1 rounded bg-teal-600 inline-block" />
            پای راست
          </span>
          <span className="flex items-center gap-1.5 text-indigo-700 dark:text-indigo-400">
            <span className="w-3 h-1 rounded bg-indigo-600 inline-block" />
            پای چپ
          </span>
        </div>

        <div className="h-72 w-full" dir="ltr">
          {isMounted && trendData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendData} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.35} />
                <XAxis
                  dataKey="jalaliDate"
                  stroke="#94a3b8"
                  fontSize={11}
                  tickLine={false}
                  minTickGap={16}
                />
                <YAxis
                  stroke="#94a3b8"
                  fontSize={11}
                  tickLine={false}
                  domain={["auto", "auto"]}
                  tickFormatter={(v) => toPersianDigits(v)}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const row = payload[0]?.payload;
                    if (!row) return null;
                    const diff =
                      row.right !== undefined && row.left !== undefined
                        ? Math.round((row.right - row.left) * 10) / 10
                        : null;
                    return (
                      <div
                        dir="rtl"
                        className="rounded-2xl bg-slate-900/95 text-white p-3 shadow-xl border border-slate-700 text-xs space-y-1 min-w-[180px]"
                      >
                        <div className="font-black text-slate-200 border-b border-slate-700 pb-1">
                          {row.jalaliDate} ({dvtSiteLabel(chartSite)})
                        </div>
                        {row.right !== undefined && (
                          <div className="flex justify-between gap-3">
                            <span className="text-teal-300 font-bold">پای راست:</span>
                            <span>{toPersianDigits(row.right)} سم</span>
                          </div>
                        )}
                        {row.left !== undefined && (
                          <div className="flex justify-between gap-3">
                            <span className="text-indigo-300 font-bold">پای چپ:</span>
                            <span>{toPersianDigits(row.left)} سم</span>
                          </div>
                        )}
                        {diff !== null && (
                          <div className="flex justify-between gap-3 pt-1 border-t border-slate-700 text-slate-300">
                            <span>اختلاف:</span>
                            <span className="font-bold">
                              {diff > 0 ? "+" : ""}
                              {toPersianDigits(diff)} سم
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="right"
                  name="پای راست"
                  stroke="#0d9488"
                  strokeWidth={2.5}
                  connectNulls
                  dot={{ r: 4, fill: "#0d9488" }}
                  activeDot={{ r: 6 }}
                />
                <Line
                  type="monotone"
                  dataKey="left"
                  name="پای چپ"
                  stroke="#4f46e5"
                  strokeWidth={2.5}
                  connectNulls
                  dot={{ r: 4, fill: "#4f46e5" }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm">
              {loading
                ? "در حال بارگذاری نمودار..."
                : `هنوز اندازه‌گیری برای «${dvtSiteLabel(chartSite)}» ثبت نشده است.`}
            </div>
          )}
        </div>
      </div>

      {/* History Table */}
      <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            سابقه اندازه‌گیری‌های دور پا ({toPersianDigits(measurements.length)})
          </h3>
          <button
            type="button"
            onClick={fetchMeasurements}
            disabled={loading}
            className="text-xs font-bold text-teal-700 dark:text-teal-400 inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>بروزرسانی</span>
          </button>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-slate-400 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-teal-600" />
            <span>در حال بارگذاری...</span>
          </div>
        ) : measurements.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            هنوز هیچ اندازه‌گیری دور پا ثبت نشده است.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 font-bold">تاریخ و ساعت</th>
                  <th className="py-2.5 px-3 font-bold">سمت پا</th>
                  <th className="py-2.5 px-3 font-bold">محل</th>
                  <th className="py-2.5 px-3 font-bold">اندازه</th>
                  <th className="py-2.5 px-3 font-bold">ثبت‌کننده</th>
                  <th className="py-2.5 px-3 font-bold">توضیحات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {measurements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {m.jalaliDateTime || formatJalaliDateTime(m.recordedAt)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${dvtLegBadgeClass(m.legSide)}`}
                      >
                        {m.legSideLabelFa || dvtLegLabel(m.legSide)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {m.siteLabelFa || dvtSiteLabel(m.site)}
                    </td>
                    <td className="py-2.5 px-3 font-black text-teal-700 dark:text-teal-300 whitespace-nowrap">
                      {getMeasurementCm(m) === null ? "—" : `${toPersianDigits(getMeasurementCm(m))} سانتی‌متر`}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {m.nurseName}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                      {m.notes || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
