"use client";
import { usePortalRole } from "@/components/admin/PortalRole";

import Link from "next/link";
import BackupReminder from "@/components/admin/BackupReminder";
import { TimerDetails, legLabel, type TimerRecord } from "@/components/admin/TimerRecord";
import { useEffect, useState, useCallback, useRef } from "react";
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line,
  XAxis, YAxis, Tooltip, CartesianGrid, ReferenceArea, ReferenceLine
} from "recharts";
import {
  AlertTriangle, Droplets, Activity, Heart, Clock,
  ShieldAlert, RefreshCw, Image as ImageIcon,
  FolderArchive, ChevronRight, ChevronLeft, X, Filter, Loader2, Package, Pill, User,
  Timer, ArrowLeft, Layers, History
} from "lucide-react";
import {
  toPersianDigits, toEnglishDigits, formatJalaliDate, formatJalaliDateTime, isValidDate, tehranTodayISO
} from "@/lib/jalali";
import { formatDurationFa, formatDurationSummaryFa } from "@/lib/duration";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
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
  getLegActiveTimer,
  getLegAvgSeconds,
  getLegCount,
  getLegLastSessionAt,
  getLegSeconds,
  type DvtRange,
  type DvtSummaryResponse,
} from "@/components/dvt/types";

/**
 * Purchase dates are stored in two shapes: a Jalali value ("۱۴۰۵/۰۹/۱۰", the
 * restock form's default) or a Gregorian "YYYY-MM-DD" date-input value. A stored
 * Jalali value is shown as-is; a Gregorian one is converted; an unparseable
 * string never reaches moment's "Invalid date" text.
 */
function formatPurchaseDate(value?: string | null): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const latin = toEnglishDigits(raw);
  if (/^1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2}$/.test(latin)) {
    return toPersianDigits(latin);
  }
  return isValidDate(raw) ? formatJalaliDate(raw) : "—";
}

interface AnalyticsData {
  range: string;
  kpi: {
    hoursSinceLastBowel: number | null;
    lastBowelDate?: string | null;
    lastBowelGrade?: string;
    bowelAlert: boolean;
    intakeCount: number;
    outputCount: number;
    todayIntake: number;
    todayOutput: number;
    retentionRisk: boolean;
    glucoseAvg: number;
    glucoseSpikesCount: number;
    glucoseHypoCount: number;
    totalDvtMinutes: number;
  };
  fluidBalanceChart: Array<{
    date: string;
    jalaliDate: string;
    intake: number | null;
    output: number | null;
  }>;
  glucoseChart: Array<{
    id: string;
    date: string;
    jalaliTime: string;
    value: number;
    mealTag: string;
    isSpike: boolean;
    isHypo: boolean;
  }>;
  dvtChart: Array<{
    dateIso?: string;
    jalaliDate: string;
    totalMinutes: number;
    rightMinutes?: number;
    leftMinutes?: number;
    unknownMinutes?: number;
    rightSeconds?: number;
    leftSeconds?: number;
    unknownSeconds?: number;
    rightCount?: number;
    leftCount?: number;
    unknownCount?: number;
    uniqueMinutes?: number;
  }>;
  dvtSummary?: DvtSummaryResponse | null;
  dvtMeasurements: Array<{
    date: string;
    jalaliDate: string;
    value: number;
    desc: string;
  }>;
  bowelTimeline: Array<{
    id: string;
    type: string;
    date: string;
    jalaliDateTime: string;
    text: string;
    grade?: string;
    laxative?: string;
  }>;
  clinicalPhotos: Array<{
    execution?: TimerRecord;
    legSide?: string;
    id: string;
    category: string;
    noteText: string;
    photoUrl: string;
    createdAt: string;
  }>;
  canViewPurchases?: boolean;
  medicationPurchases?: Array<{
    id: string;
    medicationName: string;
    description: string;
    doctorName?: string | null;
    pharmacy?: string | null;
    purchaseDate?: string | null;
    amount?: number | null;
    notes?: string | null;
    performedBy?: string | null;
    createdAt: string;
  }>;
}

export default function AdminDashboardPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  // Abort + request-id guards so a fast chip change can never commit a stale response.
  const analyticsAbortRef = useRef<AbortController | null>(null);
  const analyticsReqIdRef = useRef(0);
  const archiveAbortRef = useRef<AbortController | null>(null);
  const archiveReqIdRef = useRef(0);
  const [zoom, setZoom] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const userRole = usePortalRole();
  const [selectedPhoto, setSelectedPhoto] = useState<{
    id: string;
    execution?: TimerRecord;
    legSide?: string;
    url: string;
    category?: string;
    date?: string;
    note?: string;
    nurse?: string;
  } | null>(null);

  // Archive modal & pagination state
  const [isArchiveOpen, setIsArchiveOpen] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveCategory, setArchiveCategory] = useState("all");
  const [archivePage, setArchivePage] = useState(1);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveData, setArchiveData] = useState<{
    deleted?: Array<{id: string; createdAt: string; deletedAt: string; deleteReason: string; deletedBy: string; nurseName: string}>;
    photos?: Array<{
      execution?: TimerRecord;
      legSide?: string;
      id: string;
      category: string;
      noteText: string | null;
      photoUrl: string;
      createdAt: string;
      nurseName: string;
    }>;
    pagination: {
      page: number;
      limit: number;
      totalCount: number;
      totalPages: number;
    };
  } | null>(null);

  // Broken-image guard: a 404/expired photo URL must render a labeled fallback,
  // never a broken <img> icon in the gallery or the lightbox.
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Record<string, boolean>>({});
  const markPhotoFailed = useCallback((url: string) => {
    setFailedPhotoUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }, []);

  const fetchArchivePhotos = useCallback(async (page: number, category: string) => {
    archiveAbortRef.current?.abort();
    const controller = new AbortController();
    archiveAbortRef.current = controller;
    const reqId = ++archiveReqIdRef.current;

    setArchiveLoading(true);
    setArchiveError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: "12",
      });
      if (category === "deleted") {
        params.set("deleted", "1");
      } else if (["left", "right", "both"].includes(category)) {
        params.set("legSide", category);
      } else if (category && category !== "all") {
        params.set("category", category);
      }
      const res = await fetch(`/api/admin/clinical-photos?${params.toString()}`, {
        signal: controller.signal,
      });
      // Non-2xx must not be treated as a valid archive payload.
      if (!res.ok) {
        if (reqId === archiveReqIdRef.current) {
          setArchiveError("دریافت آرشیو تصاویر با خطا مواجه شد.");
        }
        return;
      }
      const json = await res.json();
      if (reqId !== archiveReqIdRef.current) return;
      setArchiveData(json);
      setArchivePage(json.pagination.page);
    } catch (err) {
      if (reqId !== archiveReqIdRef.current) return;
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error("Failed to fetch archive photos:", err);
      setArchiveError("دریافت آرشیو تصاویر با خطا مواجه شد.");
    } finally {
      if (reqId === archiveReqIdRef.current) setArchiveLoading(false);
    }
  }, []);

  useEffect(() => {
    setIsMounted(true);
    const initialRange = readDvtRangeFromUrl("today");
    setRange(initialRange.range);
    setCustomFrom(initialRange.from);
    setCustomTo(initialRange.to);
    setUrlHydrated(true);
  }, []);

  useEffect(() => {
    if (!urlHydrated) return;
    syncDvtRangeToUrl(range, customFrom, customTo);
  }, [range, customFrom, customTo, urlHydrated]);

  // Modal UX: Esc closes the topmost overlay (lightbox before archive) and the
  // page behind the overlay must not scroll.
  const isAnyModalOpen = isArchiveOpen || !!selectedPhoto;
  useEffect(() => {
    if (!isAnyModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (selectedPhoto) {
        setSelectedPhoto(null);
      } else {
        setIsArchiveOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isAnyModalOpen, selectedPhoto]);

  useEffect(() => {
    if (!isAnyModalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isAnyModalOpen]);

  const fetchAnalytics = useCallback(async () => {
    if (range === "custom" && (!customFrom || !customTo)) return;
    analyticsAbortRef.current?.abort();
    const controller = new AbortController();
    analyticsAbortRef.current = controller;
    const reqId = ++analyticsReqIdRef.current;

    setLoading(true);
    setError(null);
    try {
      const params = buildRangeParams(range, customFrom, customTo);
      const res = await fetch(`/api/admin/analytics?${params.toString()}`, {
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Analytics request failed with status ${res.status}`);
      }
      const json = await res.json();
      if (reqId !== analyticsReqIdRef.current) return;
      setData(json);
    } catch (err) {
      // Ignore aborted/superseded requests: only the newest one may touch state.
      if (reqId !== analyticsReqIdRef.current) return;
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error("Failed to fetch analytics:", err);
      setError("دریافت داده‌های بالینی از سرور ناموفق بود.");
    } finally {
      if (reqId === analyticsReqIdRef.current) setLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    if (!urlHydrated) return;
    fetchAnalytics();
    const refresh = () => {
      if (document.hidden) return;
      const nowDay = tehranTodayISO();
      if (nowDay !== tehranDay) {
        setTehranDay(nowDay);
        if (range === "today") {
          setCustomFrom(nowDay);
          setCustomTo(nowDay);
        }
      }
      void fetchAnalytics();
    };
    const interval = window.setInterval(refresh, 30000);
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("care-meals");
    if (channel) channel.onmessage = refresh;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      channel?.close();
      document.removeEventListener("visibilitychange", refresh);
      analyticsAbortRef.current?.abort();
    };
  }, [fetchAnalytics, urlHydrated, tehranDay, range]);

  useEffect(() => { setZoom(false); }, [selectedPhoto]);

  async function removePhoto() {
    if (!selectedPhoto || deleting) return;
    const reason = window.prompt("دلیل حذف از آرشیو را وارد کنید. فایل و سابقهٔ حذف نگهداری می‌شوند.");
    if (!reason?.trim() || !window.confirm("این تصویر از دسترس کاربران خارج شود؟")) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/admin/clinical-photos", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selectedPhoto.id, reason }),
      });
      if (!res.ok) {
        window.alert((await res.json()).error || "حذف انجام نشد.");
        return;
      }
      setSelectedPhoto(prev => prev?.id === selectedPhoto.id ? null : prev);
      setData(prev => prev && ({ ...prev, clinicalPhotos: prev.clinicalPhotos.filter(p => p.id !== selectedPhoto.id) }));
      setArchiveData(null);
      if (isArchiveOpen) void fetchArchivePhotos(archiveData?.photos?.length === 1 ? Math.max(1, archivePage - 1) : archivePage, archiveCategory);
      void fetchAnalytics();
    } catch {
      window.alert("ارتباط با سرور برقرار نشد.");
    } finally {
      setDeleting(false);
    }
  }

  const bowelHours = data?.kpi?.hoursSinceLastBowel ?? null;
  // Defensive: null/0 hours without any bowel record means "not recorded", never "0 hours ago".
  const hasBowelData =
    !!data && bowelHours !== null && !(bowelHours === 0 && !data.kpi.lastBowelDate);
  const hasGlucoseData =
    !!data && ((data.glucoseChart?.length ?? 0) > 0 || (data.kpi.glucoseAvg ?? 0) > 0);
  const hasIntake = (data?.kpi.intakeCount ?? 0) > 0;
  const hasOutput = (data?.kpi.outputCount ?? 0) > 0;
  const hasFluidData = hasIntake && hasOutput;
  const dvtSummary = data?.dvtSummary ?? null;
  const rangeLabelText = dvtRangeLabel(range, customFrom, customTo);
  const rightActiveTimer = getLegActiveTimer(dvtSummary, "right");
  const leftActiveTimer = getLegActiveTimer(dvtSummary, "left");
  const rightLastAt = getLegLastSessionAt(dvtSummary, "right");
  const leftLastAt = getLegLastSessionAt(dvtSummary, "left");
  const unknownLastAt = getLegLastSessionAt(dvtSummary, "unknown");
  const rightSec = getLegSeconds(dvtSummary?.right);
  const leftSec = getLegSeconds(dvtSummary?.left);
  const unknownSec = getLegSeconds(dvtSummary?.unknown);
  const combinedSec = getLegSeconds(dvtSummary?.combined);
  const rightCount = getLegCount(dvtSummary?.right);
  const leftCount = getLegCount(dvtSummary?.left);
  const unknownCount = getLegCount(dvtSummary?.unknown);
  const combinedCount = getLegCount(dvtSummary?.combined);
  const rightAvgSec = getLegAvgSeconds(dvtSummary?.right);
  const leftAvgSec = getLegAvgSeconds(dvtSummary?.left);

  // Build unified dual-leg chart series with graceful fallback to legacy dvtChart
  const dvtChartSeries = (() => {
    if (dvtSummary?.dailyChart && dvtSummary.dailyChart.length > 0) {
      return dvtSummary.dailyChart;
    }
    if (data?.dvtChart && data.dvtChart.length > 0) {
      return data.dvtChart.map((d) => {
        const rightMinutes = Number(d.rightMinutes ?? 0);
        const leftMinutes = Number(d.leftMinutes ?? 0);
        const unknownMinutes =
          d.unknownMinutes !== undefined
            ? Number(d.unknownMinutes)
            : rightMinutes === 0 && leftMinutes === 0 && Number(d.totalMinutes) > 0
              ? Number(d.totalMinutes)
              : 0;
        return {
          dateIso: d.dateIso ?? d.jalaliDate,
          jalaliDate: d.jalaliDate,
          rightSeconds: d.rightSeconds ?? Math.round(rightMinutes * 60),
          leftSeconds: d.leftSeconds ?? Math.round(leftMinutes * 60),
          unknownSeconds: d.unknownSeconds ?? Math.round(unknownMinutes * 60),
          rightMinutes,
          leftMinutes,
          unknownMinutes,
          combinedMinutes: Number(d.totalMinutes ?? rightMinutes + leftMinutes + unknownMinutes),
          uniqueMinutes: Number(d.uniqueMinutes ?? 0),
          rightCount: Number(d.rightCount ?? 0),
          leftCount: Number(d.leftCount ?? 0),
          unknownCount: Number(d.unknownCount ?? 0),
          totalCount: Number(d.rightCount ?? 0) + Number(d.leftCount ?? 0) + Number(d.unknownCount ?? 0),
        };
      });
    }
    return [];
  })();
  const hasUnknownSeries = dvtChartSeries.some((d) => d.unknownMinutes > 0);
  const recentDvtPreview = (dvtSummary?.recentItems ?? []).slice(0, 4);
  const fallbackTotalSeconds = Math.round((data?.kpi?.totalDvtMinutes ?? 0) * 60);

  // «...» only while a request is in flight; after a failure cards must not stay at «...».
  const pendingText = error ? "—" : "...";
  const chartEmptyText = error
    ? "داده‌ای برای نمایش موجود نیست."
    : data
    ? "در این بازه داده‌ای ثبت نشده است."
    : "در حال بارگذاری...";

  return (
    <div className="space-y-4 sm:space-y-5">
      {userRole === "ADMIN" && <BackupReminder />}
      {(userRole === "ADMIN" || userRole === "NURSE") && (
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/performance"
            className="inline-flex items-center gap-2 min-h-10 px-3.5 bg-emerald-700 hover:bg-emerald-800 rounded-xl text-white text-xs sm:text-[13px] font-bold transition"
          >
            گزارش عملکرد کاربران ←
          </Link>
        </div>
      )}
      {/* Top Header & Range Filters */}
      <div className="bg-white dark:bg-slate-900 p-3.5 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3.5">
        {/* Top row: Title on right, Refresh button on top-left (like /nurse/timeline) */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-[21px] font-black text-slate-900 dark:text-slate-100 leading-tight">
              داشبورد تحلیلی و پایش بالینی
            </h1>
            <p className="text-xs sm:text-[13px] font-medium text-slate-500 dark:text-slate-400 mt-1">
              وضعیت بیمار: آقای جواد یزدانی • سابقه DVT و دیابت
            </p>
          </div>

          <button
            type="button"
            onClick={fetchAnalytics}
            className="min-h-11 px-3 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 flex items-center gap-1.5 flex-shrink-0 transition active:scale-95"
            title="بروزرسانی داده‌ها"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>بروزرسانی</span>
          </button>
        </div>

        {/* Timeframe Chips */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl max-w-full overflow-x-auto scrollbar-none">
            {DVT_RANGE_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setRange(t.id)}
                className={`shrink-0 min-h-11 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                  range === t.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm font-black"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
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
      </div>

      {/* Error state (separate from loading) with retry */}
      {error && (
        <div className="p-4 sm:p-5 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border-2 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-6 h-6 text-rose-600 flex-shrink-0 mt-0.5" />
            <div>
              <h2 className="font-black text-sm">خطا در دریافت داده‌های بالینی</h2>
              <p className="text-xs mt-1 leading-relaxed text-rose-800 dark:text-rose-300">
                دریافت داده‌ها از سرور ناموفق بود. مقادیر ناموجود با «—» نمایش داده می‌شوند و ممکن است آخرین داده‌های موفق نمایش داده شود.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={fetchAnalytics}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 min-h-11 px-4 py-2 text-xs font-black text-rose-700 dark:text-rose-200 bg-white dark:bg-rose-900/40 rounded-xl border border-rose-300 dark:border-rose-800 disabled:opacity-50 transition active:scale-95 flex-shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تلاش مجدد</span>
          </button>
        </div>
      )}

      {/* Critical Alert Banners (if any) */}
      {data?.kpi?.bowelAlert && (
        <div className="p-4 sm:p-5 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border-2 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-200 flex items-start gap-3 shadow-md shadow-rose-100 dark:shadow-none">
          <ShieldAlert className="w-7 h-7 text-rose-600 flex-shrink-0 mt-0.5 animate-pulse" />
          <div className="flex-1">
            <h2 className="font-black text-sm sm:text-base text-rose-900 dark:text-rose-200">
              هشدار بالینی: تأخیر کارکرد روده (بیش از ۳۶ ساعت)!
            </h2>
            <p className="text-xs text-rose-800 dark:text-rose-300 mt-1 leading-relaxed">
              از آخرین کارکرد روده بیمار بیش از {toPersianDigits(data.kpi.hoursSinceLastBowel)} ساعت گذشته است.
              بررسی نیاز به ملین (پیدرولاکس، شیاف بیزاکودیل یا شربت منیزیم) و مصرف مایعات توصیه می‌شود.
            </p>
          </div>
        </div>
      )}

      {data && !hasFluidData && (
        <p className="rounded-2xl bg-slate-100 dark:bg-slate-800 p-3 text-sm" role="status">
          اطلاعات ثبت‌شده برای محاسبه تراز مایعات کافی نیست.
          {" "}{!hasIntake && !hasOutput ? "آب مصرفی و تخلیه ادرار" : !hasOutput ? "تخلیه ادرار" : "آب مصرفی"} در این بازه ثبت نشده است.
        </p>
      )}
      {hasFluidData && data?.kpi?.retentionRisk && (
        <div className="p-4 sm:p-5 rounded-3xl bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200 flex items-start gap-3 shadow-md shadow-amber-100 dark:shadow-none">
          <AlertTriangle className="w-7 h-7 text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <h2 className="font-black text-sm sm:text-base text-amber-900 dark:text-amber-200">
              اختلاف مقادیر ثبت‌شدهٔ مایعات
            </h2>
            <p className="text-xs text-amber-800 dark:text-amber-300 mt-1 leading-relaxed">
              تخلیه ادرار ({toPersianDigits(data.kpi.todayOutput)} cc) نسبت به آب مصرفی ({toPersianDigits(data.kpi.todayIntake)} cc) به طور چشمگیری کمتر است.
              کامل بودن ثبت‌های این روز را بررسی کنید.
            </p>
          </div>
        </div>
      )}

      {/* General clinical metrics */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" data-testid="dashboard-statistics">
        {[
          {
            label: "فاصله از آخرین دفع مثبت",
            value: hasBowelData && data ? toPersianDigits(data.kpi.hoursSinceLastBowel) : data ? "ثبت نشده" : pendingText,
            unit: hasBowelData ? "ساعت پیش" : "",
            color: data?.kpi?.bowelAlert ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400",
            detail: !data ? "—" : !hasBowelData ? "بدون داده ثبت‌شده" : data.kpi.bowelAlert ? "هشدار یبوست" : "وضعیت طبیعی",
          },
          {
            label: "آب مصرفی",
            value: hasIntake && data ? toPersianDigits(data.kpi.todayIntake) : data ? "—" : pendingText,
            unit: "cc",
            color: "text-sky-700 dark:text-sky-400",
            detail: rangeLabelText,
          },
          {
            label: "تخلیه ادرار",
            value: hasOutput && data ? toPersianDigits(data.kpi.todayOutput) : data ? "—" : pendingText,
            unit: "cc",
            color: "text-amber-700 dark:text-amber-400",
            detail: rangeLabelText,
          },
          {
            label: "بالانس مایعات",
            value: hasFluidData && data ? toPersianDigits(data.kpi.todayIntake - data.kpi.todayOutput) : data ? "—" : pendingText,
            unit: "cc",
            color: "text-slate-900 dark:text-slate-100",
            detail: rangeLabelText,
          },
          {
            label: "میانگین قند خون",
            value: hasGlucoseData && data ? toPersianDigits(data.kpi.glucoseAvg) : data ? "—" : pendingText,
            unit: "mg/dL",
            color: "text-slate-900 dark:text-slate-100",
            detail: rangeLabelText,
          },
          {
            label: "قند خون بالای ۱۸۰",
            value: hasGlucoseData && data ? toPersianDigits(data.kpi.glucoseSpikesCount) : data ? "—" : pendingText,
            unit: "مورد",
            color: "text-rose-700 dark:text-rose-400",
            detail: rangeLabelText,
          },
        ].map(metric => (
          <div key={metric.label} className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3">
            <div>
              <h2 className="text-xs font-bold text-slate-500 dark:text-slate-400">{metric.label}</h2>
              <div className="mt-2 flex flex-wrap items-baseline gap-1">
                <span className={`text-xl sm:text-[22px] font-black ${metric.color}`}>{metric.value}</span>
                {metric.unit && <span className="text-[11px] text-slate-500 dark:text-slate-400">{metric.unit}</span>}
              </div>
            </div>
            <p className="border-t border-slate-100 dark:border-slate-800 pt-2 text-[11px] text-slate-500 dark:text-slate-400">{metric.detail}</p>
          </div>
        ))}
      </div>

      {/* Redesigned Compact DVT Summary & Dual-Leg Monitoring Section */}
      <section className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Timer className="w-5 h-5 text-teal-600 dark:text-teal-400" />
              <span>خلاصه پایش مراقبت DVT ({rangeLabelText})</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تفکیک دقیق مدت و تعداد جلسات پای راست، پای چپ و زمان سپری‌شده یکتای بیمار
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {dvtSummary && dvtSummary.cancelledCount > 0 && (
              <span className="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70">
                لغوشده: {toPersianDigits(dvtSummary.cancelledCount)} مورد
              </span>
            )}
            <Link
              href="/dvt"
              className="inline-flex items-center gap-1.5 min-h-11 px-4 py-2 rounded-2xl text-xs font-black bg-teal-600 hover:bg-teal-700 text-white shadow-sm shadow-teal-600/20 transition"
            >
              <span>بخش کامل مراقبت DVT</span>
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {/* Compact DVT Metric Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
          {/* Right Leg */}
          <div className="p-3 sm:p-4 min-w-0 rounded-2xl bg-teal-50/60 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-800/60 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-teal-900 dark:text-teal-200">پای راست</span>
              {rightActiveTimer ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  تایمر فعال
                </span>
              ) : (
                <span className="text-[11px] font-bold text-teal-700 dark:text-teal-400">
                  {dvtSummary ? `${toPersianDigits(rightCount)} جلسه` : data ? "—" : pendingText}
                </span>
              )}
            </div>
            <div className="text-xl sm:text-[22px] font-black text-teal-800 dark:text-teal-300">
              {dvtSummary
                ? formatDurationSummaryFa(rightSec)
                : data
                  ? "—"
                  : pendingText}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 pt-2 border-t border-teal-200/60 dark:border-teal-800/50">
              <div className="flex justify-between gap-2">
                <span>میانگین جلسه:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {dvtSummary && rightCount > 0
                    ? formatDurationSummaryFa(rightAvgSec)
                    : "—"}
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
          <div className="p-3 sm:p-4 min-w-0 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-indigo-900 dark:text-indigo-200">پای چپ</span>
              {leftActiveTimer ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  تایمر فعال
                </span>
              ) : (
                <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-400">
                  {dvtSummary ? `${toPersianDigits(leftCount)} جلسه` : data ? "—" : pendingText}
                </span>
              )}
            </div>
            <div className="text-xl sm:text-[22px] font-black text-indigo-800 dark:text-indigo-300">
              {dvtSummary
                ? formatDurationSummaryFa(leftSec)
                : data
                  ? "—"
                  : pendingText}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 pt-2 border-t border-indigo-200/60 dark:border-indigo-800/50">
              <div className="flex justify-between gap-2">
                <span>میانگین جلسه:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {dvtSummary && leftCount > 0
                    ? formatDurationSummaryFa(leftAvgSec)
                    : "—"}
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

          {/* Combined Legs */}
          <div className="p-3 sm:p-4 min-w-0 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                مجموع مدت جلسات پاها
              </span>
              <Layers className="w-4 h-4 text-slate-400 shrink-0" />
            </div>
            <div className="text-xl sm:text-[22px] font-black text-slate-900 dark:text-slate-100">
              {dvtSummary
                ? formatDurationSummaryFa(combinedSec)
                : data
                  ? formatDurationSummaryFa(fallbackTotalSeconds)
                  : pendingText}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
              <div className="flex justify-between gap-2">
                <span>تعداد کل جلسات:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {dvtSummary ? `${toPersianDigits(combinedCount)} جلسه` : "—"}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>مبنای جمع:</span>
                <span className="font-bold text-slate-700 dark:text-slate-300">جمع مدت هر دو پا</span>
              </div>
            </div>
          </div>

          {/* Unique Patient Elapsed Time */}
          <div className="p-3 sm:p-4 min-w-0 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                زمان واقعی سپری‌شده بیمار (بدون هم‌پوشانی)
              </span>
              <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            </div>
            <div className="text-xl sm:text-[22px] font-black text-emerald-800 dark:text-emerald-300">
              {dvtSummary
                ? formatDurationSummaryFa(dvtSummary.uniquePatientSeconds)
                : data
                  ? "—"
                  : pendingText}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 pt-2 border-t border-emerald-200/60 dark:border-emerald-800/50">
              <div className="flex justify-between gap-2">
                <span>هم‌پوشانی حذف‌شده:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {dvtSummary ? formatDurationSummaryFa(dvtSummary.overlapSeconds ?? 0) : "—"}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>وضعیت لغو:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {dvtSummary ? `${toPersianDigits(dvtSummary.cancelledCount)} مورد` : "—"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Conditional Legacy Unknown Leg Card */}
        {dvtSummary && (unknownCount > 0 || unknownSec > 0) && (
          <div className="p-3.5 rounded-2xl bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-500 shrink-0" />
              <span className="font-black text-slate-800 dark:text-slate-200">
                سوابق تاریخی بدون ثبت سمت پا:
              </span>
              <span className="font-bold text-slate-700 dark:text-slate-300">
                {formatDurationSummaryFa(unknownSec)} ({toPersianDigits(unknownCount)} جلسه)
              </span>
            </div>
            {unknownLastAt && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                آخرین ثبت: {formatJalaliDateTime(unknownLastAt)}
              </span>
            )}
          </div>
        )}

        {/* Dual-Leg BarChart + Recent DVT Preview */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-5 pt-1">
          {/* Upgraded Dual-Leg Recharts BarChart */}
          <div className="xl:col-span-7 min-w-0 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-xs sm:text-sm font-black text-slate-800 dark:text-slate-200">
                روند روزانه مراقبت پاها (به تفکیک پای راست و پای چپ)
                {(dvtSummary?.totalDaysInRange ?? 0) > dvtChartSeries.length && " · فقط ۳۶۶ روز پایانی بازه"}
              </h3>
              <div className="flex items-center gap-3 text-[11px] font-bold">
                <span className="flex items-center gap-1.5 text-teal-700 dark:text-teal-400">
                  <span className="w-2.5 h-2.5 rounded-sm bg-teal-600 inline-block" />
                  پای راست
                </span>
                <span className="flex items-center gap-1.5 text-indigo-700 dark:text-indigo-400">
                  <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600 inline-block" />
                  پای چپ
                </span>
                {hasUnknownSeries && (
                  <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-500 inline-block" />
                    سمت نامشخص
                  </span>
                )}
              </div>
            </div>

            <div className="h-64 sm:h-72 w-full" dir="ltr">
              {isMounted && dvtChartSeries.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dvtChartSeries} margin={{ top: 10, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.35} />
                    <XAxis
                      dataKey="jalaliDate"
                      stroke="#94a3b8"
                      fontSize={10}
                      tickLine={false}
                      minTickGap={14}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      stroke="#94a3b8"
                      fontSize={10}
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
                            className="rounded-2xl bg-slate-900/95 text-white p-3 shadow-xl border border-slate-700 text-xs space-y-1.5 min-w-[200px]"
                          >
                            <div className="font-black text-slate-200 border-b border-slate-700 pb-1">
                              {row.jalaliDate}
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-teal-300 font-bold">پای راست:</span>
                              <span>
                                {formatDurationSummaryFa(row.rightSeconds ?? Math.round(row.rightMinutes * 60))} ({toPersianDigits(row.rightCount ?? 0)} جلسه)
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-indigo-300 font-bold">پای چپ:</span>
                              <span>
                                {formatDurationSummaryFa(row.leftSeconds ?? Math.round(row.leftMinutes * 60))} ({toPersianDigits(row.leftCount ?? 0)} جلسه)
                              </span>
                            </div>
                            {row.unknownMinutes > 0 && (
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-slate-300 font-bold">سمت نامشخص:</span>
                                <span>
                                  {formatDurationSummaryFa(row.unknownSeconds ?? Math.round(row.unknownMinutes * 60))} ({toPersianDigits(row.unknownCount ?? 0)} جلسه)
                                </span>
                              </div>
                            )}
                            <div className="flex items-center justify-between gap-3 pt-1 border-t border-slate-700">
                              <span className="text-emerald-300 font-bold">زمان یکتای بیمار:</span>
                              <span className="font-black">
                                {formatDurationSummaryFa(Math.round((row.uniqueMinutes ?? 0) * 60))}
                              </span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="rightMinutes" name="پای راست" fill="#0d9488" radius={[5, 5, 0, 0]} maxBarSize={26} />
                    <Bar dataKey="leftMinutes" name="پای چپ" fill="#4f46e5" radius={[5, 5, 0, 0]} maxBarSize={26} />
                    {hasUnknownSeries && (
                      <Bar dataKey="unknownMinutes" name="سمت نامشخص" fill="#64748b" radius={[5, 5, 0, 0]} maxBarSize={26} />
                    )}
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-400 text-sm">
                  {chartEmptyText}
                </div>
              )}
            </div>
          </div>

          {/* Recent 3-4 DVT Activities Preview */}
          <div className="xl:col-span-5 min-w-0 flex flex-col justify-between bg-slate-50/70 dark:bg-slate-800/40 rounded-2xl border border-slate-200/80 dark:border-slate-700/70 p-4 space-y-3">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs sm:text-sm font-black text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <History className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  <span>آخرین فعالیت‌های ثبت‌شده DVT</span>
                </h3>
                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {recentDvtPreview.length > 0 ? `${toPersianDigits(recentDvtPreview.length)} مورد اخیر` : ""}
                </span>
              </div>

              {recentDvtPreview.length > 0 ? (
                <div className="space-y-2">
                  {recentDvtPreview.map((item) => {
                    const st = dvtStatusMeta(item.status);
                    return (
                      <div
                        key={item.id}
                        className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700/80 flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${dvtLegBadgeClass(item.legSide)}`}>
                              {dvtLegLabel(item.legSide)}
                            </span>
                            <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${st.badgeClass}`}>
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
                        <div className="shrink-0 text-left">
                          <div className="font-black text-teal-700 dark:text-teal-300 text-xs">
                            {item.durationSeconds != null ? formatDurationFa(item.durationSeconds, { omitSecondsAtHour: true }) : "—"}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-400">
                  {data ? "در این بازه فعالیت DVT ثبت نشده است." : "در حال بارگذاری..."}
                </div>
              )}
            </div>

            <Link
              href="/dvt?tab=history"
              className="w-full min-h-11 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-teal-50 dark:hover:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 font-black text-xs flex items-center justify-center gap-1.5 transition"
            >
              <span>مشاهده تاریخچه کامل در مراقبت DVT</span>
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="dashboard-charts">
      {/* Chart 1: Fluid Balance (Intake vs Urine) */}
      <div className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 mb-4 border-b border-slate-100 dark:border-slate-800 gap-2">
          <div>
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Droplets className="w-5 h-5 text-sky-600 dark:text-sky-400" />
              <span>نمودار بالانس مایعات روزانه (آب مصرفی در برابر تخلیه ادرار)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">مقادیر بر حسب سی‌سی (ml / cc)</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
            <span className="flex items-center gap-1.5 text-sky-700 dark:text-sky-400">
              <span className="w-3 h-3 rounded-md bg-sky-500 inline-block" />
              آب مصرفی
            </span>
            <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <span className="w-3 h-3 rounded-md bg-amber-500 inline-block" />
              تخلیه ادرار
            </span>
          </div>
        </div>

        <div className="h-72 w-full" dir="ltr">
          {isMounted && data?.fluidBalanceChart && data.fluidBalanceChart.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.fluidBalanceChart} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.4} />
                <XAxis dataKey="jalaliDate" stroke="#94a3b8" fontSize={11} tickLine={false} minTickGap={16} interval="preserveStartEnd" />
                <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} />
                <Tooltip
                  formatter={(value: any, name: any) => [
                    `${toPersianDigits(value)} cc`,
                    name === "intake" ? "آب مصرفی" : "تخلیه ادرار",
                  ]}
                  contentStyle={{ backgroundColor: "#1e293b", borderRadius: "1rem", color: "#fff", border: "none" }}
                />
                <Bar dataKey="intake" fill="#0284c7" radius={[6, 6, 0, 0]} name="intake" />
                <Bar dataKey="output" fill="#f59e0b" radius={[6, 6, 0, 0]} name="output" />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm">
              {chartEmptyText}
            </div>
          )}
        </div>
      </div>

      {/* Chart 2: Blood Glucose Multi-Line Trend Chart */}
      <div className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 mb-4 border-b border-slate-100 dark:border-slate-800 gap-2">
          <div>
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Heart className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              <span>روند نوسانات قند خون و محدوده هدف ایمن (۸۰ تا ۱۴۰)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">پایش قند ناشتا، ۲ ساعته صبحانه، ناهار و شام</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
            <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <span className="w-3 h-3 rounded bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-400 dark:border-emerald-600 inline-block" />
              محدوده ایمن (۸۰-۱۴۰)
            </span>
            <span className="flex items-center gap-1 text-rose-700 dark:text-rose-400">
              <span className="w-3 h-1 bg-rose-500 inline-block" />
              هشدار بالا (&gt;۱۸۰)
            </span>
            <span className="flex items-center gap-1 text-purple-700 dark:text-purple-400">
              <span className="w-3 h-1 bg-purple-500 inline-block" />
              افت شدید (&lt;۷۰)
            </span>
          </div>
        </div>

        <div className="h-80 w-full" dir="ltr">
          {isMounted && data?.glucoseChart && data.glucoseChart.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.glucoseChart} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.4} />
                <XAxis dataKey="jalaliTime" stroke="#94a3b8" fontSize={10} tickLine={false} minTickGap={28} interval="preserveStartEnd" />
                <YAxis stroke="#94a3b8" fontSize={11} domain={[50, 260]} tickLine={false} />
                <ReferenceArea y1={80} y2={140} fill="#22c55e" fillOpacity={0.12} />
                <ReferenceLine y={180} stroke="#ef4444" strokeDasharray="4 4" label={{ value: "اسپایک 180", fill: "#ef4444", fontSize: 10 }} />
                <ReferenceLine y={70} stroke="#a855f7" strokeDasharray="4 4" label={{ value: "افت 70", fill: "#a855f7", fontSize: 10 }} />
                <Tooltip
                  formatter={(value: any) => [`${toPersianDigits(value)} mg/dL`, "قند خون"]}
                  contentStyle={{ backgroundColor: "#0f172a", borderRadius: "1rem", color: "#fff", border: "none" }}
                />
                <Line
                  type="monotone"
                  dataKey="value"
                  stroke="#e11d48"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: "#e11d48" }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm">
              {chartEmptyText}
            </div>
          )}
        </div>
      </div>

      </div>

      {/* Bowel & Laxative Monitoring */}
      <div className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col">
        <h2 className="text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-4 pb-3 border-b border-slate-100 dark:border-slate-800">
          <Activity className="w-5 h-5 text-orange-500" />
          <span>پایش کارکرد روده و ملین‌های مصرف‌شده</span>
        </h2>

        <div className="space-y-2.5 overflow-y-auto max-h-80 pr-1">
          {data?.bowelTimeline && data.bowelTimeline.length > 0 ? (
            data.bowelTimeline.map((item) => (
              <div
                key={item.id}
                className={`p-3 rounded-2xl border text-xs flex items-start justify-between gap-3 ${
                  item.type === "laxative"
                    ? "bg-amber-50/60 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50"
                    : "bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50"
                }`}
              >
                <div>
                  <div className="font-black text-slate-900 dark:text-slate-100 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    {item.jalaliDateTime}
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-xl text-[10px] font-black flex-shrink-0 ${
                    item.type === "laxative"
                      ? "bg-amber-200 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200"
                      : "bg-emerald-200 dark:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200"
                  }`}
                >
                  {item.type === "laxative" ? "ملین مصرفی" : "کارکرد شکم"}
                </span>
              </div>
            ))
          ) : (
            <p className="text-xs text-slate-400 text-center py-8">سابقه‌ای ثبت نشده است</p>
          )}
        </div>
      </div>

      {/* Medication Purchases & Supply Log Section */}
      {data?.canViewPurchases && (
      <div className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Package className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <span>گزارش خریدهای اخیر دارو و شارژ موجودی (فرم خرید دارو)</span>
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-bold">
            مستندات تأمین دارو و نسخه‌های پزشک
          </span>
        </div>

        {data?.medicationPurchases && data.medicationPurchases.length > 0 ? (
          <div className="space-y-3">
            {data.medicationPurchases.map((purchase) => (
              <div
                key={purchase.id}
                className="p-3 sm:p-4 min-w-0 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:border-emerald-300 dark:hover:border-emerald-700 transition"
              >
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center flex-shrink-0 font-bold">
                    <Pill className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-sm text-slate-900 dark:text-slate-100">
                        {purchase.medicationName}
                      </span>
                      {purchase.amount && (
                        <span className="px-2 py-0.5 rounded-lg text-xs font-mono font-black bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                          +{toPersianDigits(purchase.amount)} عدد
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                      {purchase.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-4 text-xs text-slate-500 dark:text-slate-400 flex-wrap pt-2 md:pt-0 border-t md:border-t-0 border-slate-200 dark:border-slate-700">
                  {purchase.doctorName && (
                    <div className="flex items-center gap-1 bg-white dark:bg-slate-800 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-300">
                      <User className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>پزشک: {purchase.doctorName}</span>
                    </div>
                  )}
                  {purchase.pharmacy && (
                    <div className="flex items-center gap-1 bg-white dark:bg-slate-800 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-medium">
                      <span>داروخانه: {purchase.pharmacy}</span>
                    </div>
                  )}
                  <div className="font-mono text-[11px]">
                    {purchase.purchaseDate
                      ? `تاریخ خرید: ${formatPurchaseDate(purchase.purchaseDate)}`
                      : formatJalaliDateTime(purchase.createdAt)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-6 text-center text-slate-400 text-xs">
            در این بازه زمانی خرید یا افزایش موجودی دارویی ثبت نشده است. خریدهای جدید از صفحه داروها فوراً در این بخش درج می‌شوند.
          </div>
        )}
      </div>
      )}

      {/* Comparative Clinical Photo Gallery (for DVT / skin / wounds) */}
      <div className="min-w-0 bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ImageIcon className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <span>گالری مقایسه‌ای وضعیت پا، ناخن‌ها و پوست (DVT Assessment)</span>
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-bold">جهت ارزیابی پیشرفت درمان و قرمزی</span>
        </div>

        {data?.clinicalPhotos && data.clinicalPhotos.length > 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 gap-3">
            {data.clinicalPhotos.map((photo) => (
              <div
                key={photo.id}
                onClick={() =>
                  setSelectedPhoto({
                    id: photo.id, legSide: photo.legSide, execution: photo.execution, url: photo.photoUrl,
                    category: photo.category,
                    date: formatJalaliDateTime(photo.createdAt),
                    note: photo.noteText,
                  })
                }
                className="group relative rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 cursor-pointer hover:shadow-lg transition"
              >
                {failedPhotoUrls[photo.photoUrl] ? (
                  <div className="w-full h-36 flex flex-col items-center justify-center gap-1 bg-slate-200 dark:bg-slate-700 text-slate-400">
                    <ImageIcon className="w-5 h-5" />
                    <span className="text-[10px] font-bold">تصویر در دسترس نیست</span>
                  </div>
                ) : (
                  <img
                    src={photo.photoUrl}
                    alt={photo.noteText || "عکس بالینی"}
                    loading="lazy"
                    decoding="async"
                    onError={() => markPhotoFailed(photo.photoUrl)}
                    className="w-full h-36 object-cover group-hover:scale-105 transition duration-300"
                  />
                )}
                <div className="p-2.5 bg-white dark:bg-slate-800">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-[11px] font-black text-slate-900 dark:text-slate-100 truncate">
                      {photo.category === "dvt_leg"
                        ? legLabel(photo.legSide)
                        : photo.category === "skin_wound"
                        ? "زخم یا قرمزی پوست"
                        : photo.category === "nails"
                        ? "ناخن‌ها"
                        : "رویداد / درد"}
                    </div>
                    {photo.category === "dvt_leg" && photo.execution && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black shrink-0 ${
                          photo.execution.action === "CANCEL"
                            ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200"
                            : photo.execution.action === "RECOVER"
                            ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                            : photo.execution.undone || photo.execution.action === "UNDO"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                            : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                        }`}
                      >
                        {photo.execution.action === "CANCEL"
                          ? "لغو بدون ثبت"
                          : photo.execution.action === "RECOVER"
                          ? "بازیابی‌شده"
                          : photo.execution.undone || photo.execution.action === "UNDO"
                          ? "بازگردانی‌شده"
                          : "ثبت‌شده"}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {formatJalaliDateTime(photo.createdAt)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center text-slate-400 text-xs">
            هنوز تصویری از پای بیمار یا پوست آپلود نشده است. عکس‌ها توسط پرستار در نمای پای تخت بارگذاری می‌شوند.
          </div>
        )}

        {/* Gallery bottom bar with Archive button */}
        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">
            نمایش ۸ تصویر اخیر بالینی بیمار • جهت بارگذاری سریع و بهینه
          </span>
          <button
            type="button"
            onClick={() => {
              setIsArchiveOpen(true);
              fetchArchivePhotos(1, archiveCategory);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 rounded-xl transition border border-emerald-200 dark:border-emerald-800/80 active:scale-95"
          >
            <FolderArchive className="w-4 h-4" />
            <span>مشاهده آرشیو کامل و فیلتر پیشرفته</span>
          </button>
        </div>
      </div>

      {/* Clinical Photos Archive Modal */}
      {isArchiveOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="آرشیو جامع تصاویر و یادداشت‌های بالینی"
          onClick={() => setIsArchiveOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-4xl w-full max-h-[90dvh] bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden shadow-2xl"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <FolderArchive className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                    آرشیو جامع تصاویر و یادداشت‌های بالینی
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                    {archiveData?.pagination ? (
                      <>مجموع {toPersianDigits(archiveData.pagination.totalCount)} تصویر ثبت‌شده با امکان تفکیک موضوعی</>
                    ) : archiveLoading ? (
                      "در حال دریافت فهرست تصاویر..."
                    ) : (
                      "—"
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsArchiveOpen(false)}
                aria-label="بستن آرشیو تصاویر"
                className="w-11 h-11 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center justify-center transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Category Filter Chips */}
            <div className="px-4 py-3 bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 overflow-x-auto scrollbar-none">
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1 pl-1">
                <Filter className="w-3.5 h-3.5" />
                فیلتر:
              </span>
              {[
                { id: "all", label: "همه تصاویر" },
                { id: "dvt_leg", label: "همهٔ تصاویر DVT" },
                { id: "right", label: "پای راست" },
                { id: "left", label: "پای چپ" },
                { id: "both", label: "هر دو پا" },
                ...(userRole === "ADMIN" ? [{ id: "deleted", label: "تاریخچهٔ حذف" }] : []),
                { id: "skin_wound", label: "زخم یا قرمزی پوست" },
                { id: "nails", label: "ناخن‌ها و اندام‌ها" },
                { id: "incident", label: "رویداد / درد" },
              ].map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setArchiveData(null);
                    setArchiveCategory(cat.id);
                    fetchArchivePhotos(1, cat.id);
                  }}
                  className={`shrink-0 min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition active:scale-95 ${
                    archiveCategory === cat.id
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-emerald-400"
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Modal Body: Photo Grid */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 min-h-0">
              {archiveError && !archiveLoading && (
                <div className="mb-3 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex items-center justify-between gap-3 text-xs">
                  <span className="font-bold text-rose-800 dark:text-rose-300">{archiveError}</span>
                  <button
                    type="button"
                    onClick={() => fetchArchivePhotos(archivePage, archiveCategory)}
                    className="inline-flex items-center gap-1 min-h-11 px-3 py-1.5 rounded-xl font-black text-rose-700 dark:text-rose-200 bg-white dark:bg-rose-900/40 border border-rose-300 dark:border-rose-800 transition active:scale-95 flex-shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>تلاش مجدد</span>
                  </button>
                </div>
              )}
              {archiveLoading ? (
                <div className="h-64 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
                  <span className="text-xs font-medium">در حال بارگذاری تصاویر آرشیو...</span>
                </div>
              ) : archiveData?.deleted?.length ? (
                <ul className="divide-y text-xs leading-7">
                  {archiveData.deleted.map(d => (
                    <li key={d.id} className="py-2 break-words">
                      <b>حذف توسط {d.deletedBy} · {formatJalaliDateTime(d.deletedAt)}</b>
                      <p>ثبت توسط {d.nurseName} · {formatJalaliDateTime(d.createdAt)}</p>
                      <p>علت حذف — {d.deleteReason}</p>
                    </li>
                  ))}
                </ul>
              ) : archiveData?.photos && archiveData.photos.length > 0 ? (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                  {archiveData.photos.map((photo) => (
                    <div
                      key={photo.id}
                      onClick={() =>
                        setSelectedPhoto({
                          id: photo.id, legSide: photo.legSide, execution: photo.execution, url: photo.photoUrl,
                          category: photo.category,
                          date: formatJalaliDateTime(photo.createdAt),
                          note: photo.noteText || undefined,
                          nurse: photo.nurseName,
                        })
                      }
                      className="group relative rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 cursor-pointer hover:shadow-lg transition flex flex-col"
                    >
                      <div className="relative h-32 w-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        {failedPhotoUrls[photo.photoUrl] ? (
                          <div className="w-full h-full min-h-32 flex flex-col items-center justify-center gap-1 bg-slate-200 dark:bg-slate-700 text-slate-400">
                            <ImageIcon className="w-5 h-5" />
                            <span className="text-[10px] font-bold">تصویر در دسترس نیست</span>
                          </div>
                        ) : (
                          <img
                            src={photo.photoUrl}
                            alt={photo.noteText || "عکس بالینی"}
                            loading="lazy"
                            decoding="async"
                            onError={() => markPhotoFailed(photo.photoUrl)}
                            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                          />
                        )}
                        <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-lg text-[10px] font-black bg-slate-950/75 backdrop-blur-sm text-white">
                          {photo.category === "dvt_leg"
                            ? legLabel(photo.legSide)
                            : photo.category === "skin_wound"
                            ? "زخم / قرمزی"
                            : photo.category === "nails"
                            ? "ناخن‌ها"
                            : "رویداد / درد"}
                        </span>
                      </div>
                      <div className="p-2.5 flex-1 flex flex-col justify-between bg-white dark:bg-slate-800">
                        <div>
                          <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                            {formatJalaliDateTime(photo.createdAt)}
                          </div>
                          {photo.noteText && (
                            <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200 mt-1 line-clamp-2">
                              {photo.noteText}
                            </p>
                          )}
                        </div>
                        <div className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold mt-2 pt-1 border-t border-slate-100 dark:border-slate-700/60 truncate">
                          پرستار: {photo.nurseName}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="h-64 flex flex-col items-center justify-center text-slate-400 text-xs">
                  {archiveError ? "بازیابی تصاویر آرشیو ناموفق بود." : "تصویری در این دسته‌بندی یافت نشد."}
                </div>
              )}
            </div>

            {/* Modal Footer: Pagination */}
            {archiveData?.pagination && archiveData.pagination.totalPages > 1 && (
              <div className="px-4 py-3 bg-slate-50/70 dark:bg-slate-800/40 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <button
                  type="button"
                  disabled={archivePage <= 1 || archiveLoading}
                  onClick={() => fetchArchivePhotos(archivePage - 1, archiveCategory)}
                  className="inline-flex items-center gap-1 min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-slate-750 transition"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                  <span>صفحه قبلی</span>
                </button>

                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  صفحه {toPersianDigits(archivePage)} از {toPersianDigits(archiveData.pagination.totalPages)}
                </span>

                <button
                  type="button"
                  disabled={archivePage >= archiveData.pagination.totalPages || archiveLoading}
                  onClick={() => fetchArchivePhotos(archivePage + 1, archiveCategory)}
                  className="inline-flex items-center gap-1 min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-slate-750 transition"
                >
                  <span>صفحه بعدی</span>
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Photo Full Modal (Enhanced Lightbox) */}
      {selectedPhoto && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="نمایش بزرگ تصویر بالینی"
          onClick={() => setSelectedPhoto(null)}
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-3xl w-full bg-white dark:bg-slate-900 rounded-3xl overflow-auto border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[90dvh]"
          >
            <div className="relative bg-black p-2 shrink-0 max-h-[60vh] overflow-auto">
              {failedPhotoUrls[selectedPhoto.url] ? (
                <div className="h-64 w-full flex flex-col items-center justify-center gap-2 text-slate-400">
                  <ImageIcon className="w-8 h-8" />
                  <span className="text-xs font-bold">تصویر در دسترس نیست</span>
                </div>
              ) : (
                <img
                  src={selectedPhoto.url}
                  alt={selectedPhoto.note || "بزرگنمایی تصویر بالینی"}
                  onError={() => markPhotoFailed(selectedPhoto.url)}
                  onClick={() => setZoom(!zoom)}
                  className={zoom ? "w-[200%] max-w-none h-auto cursor-zoom-out" : "w-full h-auto max-h-[56vh] object-contain cursor-zoom-in"}
                />
              )}
              <button
                type="button"
                onClick={() => setSelectedPhoto(null)}
                aria-label="بستن تصویر"
                className="absolute top-3 left-3 w-11 h-11 flex items-center justify-center bg-black/60 hover:bg-black text-white rounded-full transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex justify-between px-4 gap-3 text-xs font-bold">
              <button className="min-h-11" onClick={() => setZoom(!zoom)}>{zoom ? "اندازهٔ اصلی" : "بزرگ‌نمایی"}</button>
              {userRole === "ADMIN" && (
                <button className="min-h-11 text-rose-600 dark:text-rose-400" disabled={deleting} onClick={removePhoto}>حذف از آرشیو</button>
              )}
            </div>
            <div className="p-4 bg-white dark:bg-slate-900 flex items-center justify-between border-t border-slate-100 dark:border-slate-800">
              <div>
                {selectedPhoto.category && (
                  <span className="inline-block px-2.5 py-0.5 rounded-lg text-xs font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 mb-1">
                    {selectedPhoto.category === "dvt_leg"
                      ? legLabel(selectedPhoto.legSide)
                      : selectedPhoto.category === "skin_wound"
                      ? "زخم یا قرمزی پوست"
                      : selectedPhoto.category === "nails"
                      ? "ناخن‌ها و اندام‌ها"
                      : "رویداد / درد"}
                  </span>
                )}
                {selectedPhoto.date && (
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                    زمان ثبت: {selectedPhoto.date}
                    {selectedPhoto.nurse && ` • ثبت توسط: ${selectedPhoto.nurse}`}
                  </div>
                )}
                {selectedPhoto.execution && <TimerDetails event={selectedPhoto.execution} />}
                {selectedPhoto.note && (
                  <p className="text-xs text-slate-800 dark:text-slate-200 font-medium mt-1">
                    {selectedPhoto.note}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedPhoto(null)}
                aria-label="بستن نمایش تصویر"
                className="min-h-11 px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold transition flex-shrink-0"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
