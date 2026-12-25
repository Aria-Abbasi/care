"use client";

import { ReportPdfButton } from "@/components/ReportPdfButton";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  FileText,
  Loader2,
  Printer,
  RefreshCw,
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
  dvtLegLabel,
  dvtRangeLabel,
  dvtSiteLabel,
  dvtStatusMeta,
  getLegAvgSeconds,
  getLegCount,
  getLegSeconds,
  getMeasurementCm,
  type DvtHistoryItem,
  type DvtMeasurement,
  type DvtRange,
  type DvtSessionsResponse,
  type DvtSummaryResponse,
} from "./types";

function sessionRemarks(item: DvtHistoryItem) {
  return [
    item.photoDeleted
      ? "تصویر حذف‌شده"
      : item.photoUrl
        ? "دارای تصویر"
        : "بدون تصویر",
    item.emergencyReason ? `اضطراری: ${item.emergencyReason}` : null,
    item.cancelReason ? `علت لغو: ${item.cancelReason}` : null,
    item.recoveryReason ? `بازیابی: ${item.recoveryReason}` : null,
    item.manualReason ? `دستی: ${item.manualReason}` : null,
    item.notes ? `توضیحات: ${item.notes}` : null,
  ].filter(Boolean);
}

interface DvtReportsSectionProps {
  refreshTick: number;
}

export default function DvtReportsSection({ refreshTick }: DvtReportsSectionProps) {
  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [legFilter, setLegFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const [summary, setSummary] = useState<DvtSummaryResponse | null>(null);
  const [items, setItems] = useState<DvtHistoryItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [measurements, setMeasurements] = useState<DvtMeasurement[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);

  const fetchReport = useCallback(async () => {

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setSummary(null);
    setItems([]);
    setMeasurements([]);
    setTotalItems(0);
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) {
      setLoading(false);
      setError("بازهٔ زمانی معتبر انتخاب کنید.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const rangeParams = buildRangeParams(range, customFrom, customTo);
      const sessionParams = new URLSearchParams(rangeParams);
      sessionParams.set("sort", "oldest");
      sessionParams.set("limit", "50");
      sessionParams.set("page", "1");
      if (legFilter !== "all") sessionParams.set("legSide", legFilter);
      if (statusFilter !== "all") sessionParams.set("status", statusFilter);

      const measParams = new URLSearchParams(rangeParams);
      if (legFilter === "right" || legFilter === "left") {
        measParams.set("legSide", legFilter);
      }

      const [sumRes, sessRes, measRes] = await Promise.all([
        fetch(`/api/dvt/summary?${sessionParams.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        }),
        fetch(`/api/dvt/sessions?${sessionParams.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        }),
        fetch(`/api/dvt/measurements?${measParams.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        }),
      ]);

      if (!sumRes.ok || !sessRes.ok || !measRes.ok) {
        throw new Error("دریافت داده‌های گزارش DVT با خطا مواجه شد.");
      }

      const sumJson: DvtSummaryResponse = await sumRes.json();
      const firstPage: DvtSessionsResponse = await sessRes.json();
      const measJson = await measRes.json();

      const allItems = [...firstPage.items];
      for (let p = 2; p <= firstPage.totalPages; p++) {
        sessionParams.set("page", String(p));
        const response = await fetch(`/api/dvt/sessions?${sessionParams.toString()}`, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("بارگیری تمام صفحات گزارش امکان‌پذیر نبود.");
        const page: DvtSessionsResponse = await response.json();
        if (page.total !== firstPage.total) throw new Error("داده‌ها تغییر کردند. گزارش را دوباره بگیرید.");
        allItems.push(...page.items);
      }
      if (allItems.length !== firstPage.total || new Set(allItems.map(i => i.id)).size !== allItems.length) {
        throw new Error("گزارش ناقص است. دوباره تلاش کنید.");
      }

      if (reqId !== reqIdRef.current) return;
      setSummary(sumJson);
      setItems(allItems);
      setTotalItems(firstPage.total ?? allItems.length);
      setMeasurements(measJson.measurements || []);
      setGeneratedAt(formatJalaliDateTime(new Date()));
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      if ((err as { name?: string })?.name === "AbortError") return;
      setError((err as Error).message || "تولید گزارش DVT ناموفق بود.");
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, [range, customFrom, customTo, legFilter, statusFilter]);

  useEffect(() => {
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

  useEffect(() => {
    if (!urlHydrated) return;
    void fetchReport();
    return () => abortRef.current?.abort();
  }, [fetchReport, refreshTick, urlHydrated, tehranDay]);

  const rangeText = dvtRangeLabel(range, customFrom, customTo);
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

  const sideLabel = legFilter === "all" ? "همهٔ پاها" : dvtLegLabel(legFilter);
  const statusLabel = statusFilter === "all" ? "همهٔ وضعیت‌ها" : dvtStatusMeta(statusFilter.toUpperCase()).label;
  function pdfBlocks() {
    if (!summary) throw new Error("Missing data");
    const blocks = [
      { text: [rangeText, sideLabel, statusLabel, "تاریخ تهیه " + generatedAt].join("  •  ") },
      { heading: true, text: "خلاصهٔ آماری جلسات" },
    ];
    for (const [label, seconds, count, avg] of [
      ["پای راست", rightSec, rightCount, rightAvgSec],
      ["پای چپ", leftSec, leftCount, leftAvgSec],
      ["سمت نامشخص", unknownSec, unknownCount, getLegAvgSeconds(summary.unknown)],
    ] as const) {
      if (count) blocks.push({ text: [label, formatDurationFa(seconds), toPersianDigits(count) + " جلسه", "میانگین " + formatDurationFa(avg)].join("  •  ") });
    }
    blocks.push(
      { text: "مجموع " + toPersianDigits(combinedCount) + " جلسهٔ تکمیل یا بازیابی‌شده  •  " + formatDurationFa(combinedSec) },
      { text: "زمان بدون هم‌پوشانی " + formatDurationFa(summary.uniquePatientSeconds) + "  •  میانگین روزانه " + toPersianDigits(Number(summary.frequencyPerDay || 0).toFixed(1)) + " جلسه" },
      { text: "لغو " + toPersianDigits(summary.cancelledCount) + "  •  بازیابی " + toPersianDigits(summary.recoveredCount) + "  •  بازگردانی " + toPersianDigits(summary.undoneCount) },
      { heading: true, text: "فهرست زمانی جلسات و تصاویر  •  " + toPersianDigits(items.length) + " مورد" },
    );
    items.forEach((item, i) => {
      blocks.push({ heading: true, text: [toPersianDigits(i+1) + " ـ " + item.taskTitle, dvtLegLabel(item.legSide), dvtStatusMeta(item.status).label].join("  •  ") });
      blocks.push({ text: [formatJalaliDateTime(item.startedAt), item.durationSeconds != null && formatDurationFa(item.durationSeconds), item.starterName, item.finisherName && "پایان توسط " + item.finisherName, ...sessionRemarks(item)].filter(Boolean).join("  •  ") });
    });
    if (measurements.length) blocks.push({ heading: true, text: "اندازه‌گیری دور پا  •  " + toPersianDigits(measurements.length) + " مورد" });
    for (const m of measurements) blocks.push({ text: [
      m.jalaliDateTime || formatJalaliDateTime(m.recordedAt), m.legSideLabelFa || dvtLegLabel(m.legSide),
      m.siteLabelFa || dvtSiteLabel(m.site), getMeasurementCm(m) === null ? "—" : toPersianDigits(getMeasurementCm(m)) + " سانتی‌متر", m.nurseName, m.notes,
    ].filter(Boolean).join("  •  ") });
    blocks.push({ text: "امضا و بررسی پزشک معالج   ...................................." });
    return blocks;
  }

  return (
    <div className="space-y-5 min-w-0">
      {/* Filter & Print Controls (hidden when printing) */}
      <div className="no-print bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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

          <div className="flex items-center gap-2 flex-wrap">
            <select
              aria-label="فیلتر سمت پا در گزارش"
              value={legFilter}
              onChange={(e) => setLegFilter(e.target.value)}
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-200"
            >
              <option value="all">هر دو پا</option>
              <option value="right">فقط پای راست</option>
              <option value="left">فقط پای چپ</option>
            </select>

            <select
              aria-label="فیلتر وضعیت در گزارش"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-200"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="completed">فقط تکمیل‌شده</option>
              <option value="recovered">فقط بازیابی‌شده</option>
              <option value="cancelled">فقط لغوشده</option>
            </select>

            <button
              type="button"
              onClick={() => window.print()}
              disabled={loading || !summary}
              className="min-h-11 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm transition"
            >
              <Printer className="w-4 h-4" />
              <span>چاپ</span>
            </button>
            <ReportPdfButton roles={["ADMIN", "VIEWER", "NURSE"]} title="گزارش مراقبت و پایش DVT" file="care-dvt.pdf"
              disabled={loading || !summary || !!error} blocks={pdfBlocks} />
          </div>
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
                ariaLabel="از تاریخ گزارش DVT"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تا تاریخ
              </label>
              <JalaliDatePicker
                value={customTo}
                onChange={setCustomTo}
                ariaLabel="تا تاریخ گزارش DVT"
              />
            </div>
          </div>
        )}
      </div>

      {/* Error State */}
      {error && (
        <div className="no-print p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-rose-800 dark:text-rose-200 font-bold">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={fetchReport}
            className="min-h-11 px-4 rounded-xl bg-white dark:bg-rose-900/40 border border-rose-300 text-rose-700 dark:text-rose-200 font-black inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تلاش مجدد</span>
          </button>
        </div>
      )}

      {/* Printable Report Sheet */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
          <Loader2 className="w-7 h-7 animate-spin text-teal-600" />
          <span className="text-xs font-bold">در حال آماده‌سازی گزارش تخصصی DVT...</span>
        </div>
      ) : error ? null : (
        <article className="bg-white dark:bg-slate-900 p-5 sm:p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6 print:border-0 print:shadow-none print:p-0 print:rounded-none">
          {/* Print Header */}
          <header className="pb-4 border-b-2 border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-teal-600 dark:text-teal-400 no-print" />
                <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-slate-100">
                  گزارش تخصصی مراقبت و پایش DVT
                </h2>
              </div>
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                بیمار: آقای جواد یزدانی • سامانه مراقبت در منزل
              </p>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 sm:text-left">
              <div>
                بازه گزارش: <strong className="text-slate-900 dark:text-slate-100">{rangeText}</strong>
              </div>
              <div>
                فیلتر پا: <strong className="text-slate-900 dark:text-slate-100">{sideLabel} · {statusLabel}</strong>
              </div>
              {generatedAt && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  تاریخ تهیه گزارش: {generatedAt}
                </div>
              )}
            </div>
          </header>

          {/* Summary Table */}
          {summary && (
            <section className="space-y-2.5">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                ۱. خلاصه آماری بازه انتخابی
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                  <div className="text-slate-500 dark:text-slate-400 font-bold">پای راست</div>
                  <div className="text-base font-black text-slate-900 dark:text-slate-100 mt-1">
                    {formatDurationSummaryFa(rightSec)}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {toPersianDigits(rightCount)} جلسه · میانگین {rightCount > 0 ? formatDurationSummaryFa(rightAvgSec) : "—"}
                  </div>
                </div>

                <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                  <div className="text-slate-500 dark:text-slate-400 font-bold">پای چپ</div>
                  <div className="text-base font-black text-slate-900 dark:text-slate-100 mt-1">
                    {formatDurationSummaryFa(leftSec)}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {toPersianDigits(leftCount)} جلسه · میانگین {leftCount > 0 ? formatDurationSummaryFa(leftAvgSec) : "—"}
                  </div>
                </div>

                <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                  <div className="text-slate-500 dark:text-slate-400 font-bold">مجموع مدت جلسات پاها</div>
                  <div className="text-base font-black text-slate-900 dark:text-slate-100 mt-1">
                    {formatDurationSummaryFa(combinedSec)}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {toPersianDigits(combinedCount)} جلسه تکمیل/بازیابی‌شده
                  </div>
                </div>

                <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                  <div className="text-slate-500 dark:text-slate-400 font-bold">
                    زمان واقعی سپری‌شده بیمار (بدون هم‌پوشانی)
                  </div>
                  <div className="text-base font-black text-slate-900 dark:text-slate-100 mt-1">
                    {formatDurationSummaryFa(summary.uniquePatientSeconds)}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    میانگین روزانه: {toPersianDigits(Number(summary.frequencyPerDay || 0).toFixed(1))} جلسه
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 dark:text-slate-400 pt-1">
                <span>لغوشده: <strong>{toPersianDigits(summary.cancelledCount)}</strong></span>
                <span>• بازیابی‌شده: <strong>{toPersianDigits(summary.recoveredCount)}</strong></span>
                <span>• بازگردانی‌شده: <strong>{toPersianDigits(summary.undoneCount)}</strong></span>
                {unknownCount > 0 && (
                  <span>
                    • سوابق قدیمی بدون سمت پا: <strong>{formatDurationSummaryFa(unknownSec)} ({toPersianDigits(unknownCount)} جلسه)</strong>
                  </span>
                )}
              </div>
            </section>
          )}

          {/* Chronological Sessions Table */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                ۲. فهرست زمانی جلسات مراقبت DVT ({toPersianDigits(items.length)} از {toPersianDigits(totalItems)} مورد)
              </h3>
            </div>

            {items.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl">
                در این بازه و فیلتر انتخابی، جلسه‌ای ثبت نشده است.
              </p>
            ) : (
              <div className="overflow-x-auto max-w-full">
                <table className="w-full min-w-[680px] print:min-w-0 [overflow-wrap:anywhere] text-[11px] text-right border-collapse border border-slate-200 dark:border-slate-700">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">#</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">تاریخ و ساعت شروع</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">سمت پا</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">عنوان فعالیت</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">مدت</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">وضعیت</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">ثبت‌کننده</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">توضیحات / تصویر</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item, idx) => {
                      const st = dvtStatusMeta(item.status);
                      const remarkParts = sessionRemarks(item);

                      return (
                        <tr key={item.id} className="even:bg-slate-50/60 dark:even:bg-slate-800/30">
                          <td className="p-2 border border-slate-200 dark:border-slate-700 font-bold">
                            {toPersianDigits(idx + 1)}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap font-bold">
                            {formatJalaliDateTime(item.startedAt)}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap font-bold">
                            {dvtLegLabel(item.legSide)}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700">
                            {item.taskTitle}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap font-black">
                            {item.durationSeconds != null ? formatDurationFa(item.durationSeconds) : "—"}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                            {st.label}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                            {item.starterName || "—"}
                            {item.finisherName && item.finisherName !== item.starterName
                              ? ` / ${item.finisherName}`
                              : ""}
                          </td>
                          <td className="p-2 border border-slate-200 dark:border-slate-700">
                            {remarkParts.join(" · ")}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Leg Circumference Measurements Summary */}
          {measurements.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                ۳. سوابق اندازه‌گیری دور پا در این بازه ({toPersianDigits(measurements.length)} مورد)
              </h3>
              <div className="overflow-x-auto max-w-full">
                <table className="w-full min-w-[680px] print:min-w-0 [overflow-wrap:anywhere] text-[11px] text-right border-collapse border border-slate-200 dark:border-slate-700">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">تاریخ و ساعت</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">سمت پا</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">محل</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">اندازه</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">ثبت‌کننده</th>
                      <th className="p-2 border border-slate-200 dark:border-slate-700 font-black">توضیحات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {measurements.map((m) => (
                      <tr key={m.id}>
                        <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                          {m.jalaliDateTime || formatJalaliDateTime(m.recordedAt)}
                        </td>
                        <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap font-bold">
                          {m.legSideLabelFa || dvtLegLabel(m.legSide)}
                        </td>
                        <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                          {m.siteLabelFa || dvtSiteLabel(m.site)}
                        </td>
                        <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap font-black">
                          {getMeasurementCm(m) === null ? "—" : `${toPersianDigits(getMeasurementCm(m))} سانتی‌متر`}
                        </td>
                        <td className="p-2 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                          {m.nurseName}
                        </td>
                        <td className="p-2 border border-slate-200 dark:border-slate-700">
                          {m.notes || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Neutral Factual Footer */}
          <footer className="pt-4 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <span>
              این گزارش صرفاً بازتاب داده‌های واقعی ثبت‌شده در سامانه مراقبت در منزل است.
            </span>
            <span>امضاء و بررسی پزشک معالج: ....................................</span>
          </footer>
        </article>
      )}
    </div>
  );
}
