"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Filter,
  History,
  Image as ImageIcon,
  ImageOff,
  LayoutGrid,
  List,
  Loader2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import { formatDurationFa } from "@/lib/duration";
import {
  formatJalaliDateTime,
  tehranTodayISO,
  toEnglishDigits,
  toPersianDigits,
} from "@/lib/jalali";
import {
  DVT_RANGE_OPTIONS,
  buildRangeParams,
  defaultCustomRange,
  readDvtRangeFromUrl,
  syncDvtRangeToUrl,
  dvtLegBadgeClass,
  dvtLegLabel,
  dvtSourceLabel,
  dvtStatusMeta,
  type DvtHistoryItem,
  type DvtRange,
  type DvtSessionsResponse,
  type DvtUserOption,
} from "./types";

interface DvtHistorySectionProps {
  userRole: string;
  refreshTick: number;
  onDataMutated: () => void;
}

export default function DvtHistorySection({
  userRole,
  refreshTick,
  onDataMutated,
}: DvtHistorySectionProps) {
  const isAdmin = userRole === "ADMIN";

  // View mode
  const [viewMode, setViewMode] = useState<"cards" | "list">("cards");
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Filter states
  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [legSide, setLegSide] = useState<string>("all");
  const [photo, setPhoto] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [source, setSource] = useState<string>("all");
  const [starterId, setStarterId] = useState<string>("");
  const [finisherId, setFinisherId] = useState<string>("");
  const [minMinutes, setMinMinutes] = useState<string>("");
  const [maxMinutes, setMaxMinutes] = useState<string>("");
  const [emergencyOnly, setEmergencyOnly] = useState<boolean>(false);
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");
  const [sort, setSort] = useState<string>("newest");
  const [page, setPage] = useState<number>(1);

  // Data states
  const [items, setItems] = useState<DvtHistoryItem[]>([]);
  const [users, setUsers] = useState<DvtUserOption[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedEditIds, setExpandedEditIds] = useState<Record<string, boolean>>({});
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [previewPhoto, setPreviewPhoto] = useState<DvtHistoryItem | null>(null);

  // ADMIN Manual registration modal state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLeg, setManualLeg] = useState<"right" | "left">("right");
  const [manualTitle, setManualTitle] = useState("بالا بردن پاها (مراقبت DVT)");
  const [manualDate, setManualDate] = useState<string>(() => tehranTodayISO());
  const [manualTime, setManualTime] = useState<string>("12:00");
  const [manualDurationMin, setManualDurationMin] = useState<string>("30");
  const [manualReason, setManualReason] = useState<string>("");
  const [manualNotes, setManualNotes] = useState<string>("");
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // ADMIN Recover modal state
  const [recoverTarget, setRecoverTarget] = useState<DvtHistoryItem | null>(null);
  const [recoverReason, setRecoverReason] = useState<string>("");
  const [recoverDurationMin, setRecoverDurationMin] = useState<string>("");
  const [recoverBusy, setRecoverBusy] = useState(false);
  const [recoverError, setRecoverError] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);

  // Debounce text search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const activeFilterCount =
    (legSide !== "all" ? 1 : 0) +
    (photo !== "all" ? 1 : 0) +
    (status !== "all" ? 1 : 0) +
    (source !== "all" ? 1 : 0) +
    (starterId ? 1 : 0) +
    (finisherId ? 1 : 0) +
    (minMinutes.trim() ? 1 : 0) +
    (maxMinutes.trim() ? 1 : 0) +
    (emergencyOnly ? 1 : 0);

  const fetchSessions = useCallback(async () => {
    if (range === "custom" && (!customFrom || !customTo)) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);
    try {
      const params = buildRangeParams(range, customFrom, customTo);
      if (legSide !== "all") params.set("legSide", legSide);
      if (photo !== "all") params.set("photo", photo);
      if (status !== "all") params.set("status", status);
      if (source !== "all") params.set("source", source);
      if (starterId) params.set("starterId", starterId);
      if (finisherId) params.set("finisherId", finisherId);

      const minVal = Number(toEnglishDigits(minMinutes.trim()));
      if (minMinutes.trim() && Number.isFinite(minVal) && minVal >= 0) {
        params.set("minDuration", String(Math.round(minVal * 60)));
      }
      const maxVal = Number(toEnglishDigits(maxMinutes.trim()));
      if (maxMinutes.trim() && Number.isFinite(maxVal) && maxVal >= 0) {
        params.set("maxDuration", String(Math.round(maxVal * 60)));
      }

      if (emergencyOnly) params.set("emergency", "1");
      if (debouncedQuery) params.set("q", debouncedQuery);
      params.set("sort", sort);
      params.set("page", String(page));
      params.set("limit", "20");

      const res = await fetch(`/api/dvt/sessions?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "خطا در بارگذاری تاریخچه مراقبت DVT");
      }
      const json: DvtSessionsResponse = await res.json();
      if (reqId !== reqIdRef.current) return;
      setItems(json.items || []);
      setUsers(json.users || []);
      setTotal(json.total ?? 0);
      setTotalPages(json.totalPages ?? 1);
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      if ((err as { name?: string })?.name === "AbortError") return;
      setError((err as Error).message || "بارگذاری تاریخچه DVT ناموفق بود.");
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, [
    range,
    customFrom,
    customTo,
    legSide,
    photo,
    status,
    source,
    starterId,
    finisherId,
    minMinutes,
    maxMinutes,
    emergencyOnly,
    debouncedQuery,
    sort,
    page,
  ]);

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
    void fetchSessions();
    return () => abortRef.current?.abort();
  }, [fetchSessions, refreshTick, urlHydrated, tehranDay]);

  function resetFilters() {
    const def = defaultCustomRange();
    setRange("today");
    setCustomFrom(def.from);
    setCustomTo(def.to);
    setLegSide("all");
    setPhoto("all");
    setStatus("all");
    setSource("all");
    setStarterId("");
    setFinisherId("");
    setMinMinutes("");
    setMaxMinutes("");
    setEmergencyOnly(false);
    setSearchInput("");
    setDebouncedQuery("");
    setSort("newest");
    setPage(1);
  }

  function toggleEditHistory(id: string) {
    setExpandedEditIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  async function submitManualSession(e: React.FormEvent) {
    e.preventDefault();
    if (manualBusy) return;
    setManualError(null);

    const cleanReason = manualReason.trim();
    if (cleanReason.length < 3) {
      setManualError("دلیل ثبت دستی الزامی است (حداقل ۳ کاراکتر).");
      return;
    }

    const durMin = Number(toEnglishDigits(manualDurationMin.trim()).replace("٫", "."));
    const durationSeconds = Math.round(durMin * 60);
    if (!Number.isFinite(durMin) || durationSeconds < 1 || durationSeconds > 14400) {
      setManualError("مدت زمان باید بین ۱ ثانیه تا ۲۴۰ دقیقه (۴ ساعت) باشد.");
      return;
    }

    const cleanTime = toEnglishDigits(manualTime.trim());
    if (!manualDate || !/^\d{2}:\d{2}$/.test(cleanTime)) {
      setManualError("تاریخ و ساعت شروع را به‌درستی وارد کنید (مثلاً ۱۴:۳۰).");
      return;
    }

    const startedAt = `${manualDate}T${cleanTime}:00+03:30`;

    setManualBusy(true);
    try {
      const res = await fetch("/api/dvt/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legSide: manualLeg,
          taskTitle: manualTitle.trim() || undefined,
          startedAt,
          durationSeconds,
          reason: cleanReason,
          notes: manualNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setManualError(json.error || "ثبت دستی جلسه انجام نشد.");
        return;
      }
      setManualOpen(false);
      setManualReason("");
      setManualNotes("");
      setBanner({
        kind: "success",
        text: `سابقه دستی مراقبت DVT (${dvtLegLabel(manualLeg)} · ${formatDurationFa(durationSeconds)}) با موفقیت ثبت شد.`,
      });
      onDataMutated();
      void fetchSessions();
    } catch {
      setManualError("ارتباط با سرور برقرار نشد.");
    } finally {
      setManualBusy(false);
    }
  }

  async function submitRecover(e: React.FormEvent) {
    e.preventDefault();
    if (!recoverTarget || recoverBusy) return;
    setRecoverError(null);

    const cleanReason = recoverReason.trim();
    if (cleanReason.length < 3) {
      setRecoverError("دلیل بازیابی الزامی است (حداقل ۳ کاراکتر).");
      return;
    }

    let durationSeconds: number | undefined;
    if (recoverDurationMin.trim()) {
      const parsedMin = Number(toEnglishDigits(recoverDurationMin.trim()).replace("٫", "."));
      const sec = Math.round(parsedMin * 60);
      if (!Number.isFinite(parsedMin) || sec < 1 || sec > 14400) {
        setRecoverError("مدت اصلاحی باید بین ۱ ثانیه تا ۲۴۰ دقیقه باشد.");
        return;
      }
      durationSeconds = sec;
    }

    const sessionId = recoverTarget.sessionId || recoverTarget.id;
    setRecoverBusy(true);
    try {
      const res = await fetch(`/api/dvt/sessions/${encodeURIComponent(sessionId)}/recover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: cleanReason,
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRecoverError(json.error || "بازیابی جلسه انجام نشد.");
        return;
      }
      setRecoverTarget(null);
      setRecoverReason("");
      setRecoverDurationMin("");
      setBanner({
        kind: "success",
        text: "جلسه لغوشده با موفقیت بازیابی و در آمار مراقبت DVT ثبت شد.",
      });
      onDataMutated();
      void fetchSessions();
    } catch {
      setRecoverError("ارتباط با سرور برقرار نشد.");
    } finally {
      setRecoverBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs font-bold ${
            banner.kind === "success"
              ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200"
              : "bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="بستن پیام"
            className="min-h-9 min-w-9 flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Toolbar: Search, Range, Sort, View Toggle, Filter Toggle, ADMIN Manual CTA */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Range Pills */}
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl max-w-full overflow-x-auto scrollbar-none">
            {DVT_RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setRange(opt.id);
                  setPage(1);
                }}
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
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setManualError(null);
                  setManualOpen(true);
                }}
                className="min-h-11 px-3.5 rounded-2xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm shadow-teal-600/20 transition"
              >
                <PlusCircle className="w-4 h-4" />
                <span>ثبت دستی سابقه DVT</span>
              </button>
            )}

            {/* View mode toggle */}
            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                aria-pressed={viewMode === "cards"}
                title="نمای کارتی"
                className={`min-h-9 px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition ${
                  viewMode === "cards"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">کارتی</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                aria-pressed={viewMode === "list"}
                title="نمای فهرستی"
                className={`min-h-9 px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition ${
                  viewMode === "list"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">فهرستی</span>
              </button>
            </div>
          </div>
        </div>

        {/* Custom Jalali Dates */}
        {range === "custom" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                از تاریخ
              </label>
              <JalaliDatePicker
                value={customFrom}
                onChange={(v) => {
                  setCustomFrom(v);
                  setPage(1);
                }}
                ariaLabel="از تاریخ تاریخچه"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تا تاریخ
              </label>
              <JalaliDatePicker
                value={customTo}
                onChange={(v) => {
                  setCustomTo(v);
                  setPage(1);
                }}
                ariaLabel="تا تاریخ تاریخچه"
              />
            </div>
          </div>
        )}

        {/* Search + Sort + Filter Expand */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="جستجو در عنوان، یادداشت، علت لغو یا نام پرستار..."
              className="w-full min-h-11 pr-9 pl-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:ring-2 focus:ring-teal-500 outline-none"
            />
          </div>

          <select
            aria-label="مرتب‌سازی"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setPage(1);
            }}
            className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-200 outline-none focus:ring-2 focus:ring-teal-500"
          >
            <option value="newest">جدیدترین</option>
            <option value="oldest">قدیمی‌ترین</option>
            <option value="longest">طولانی‌ترین مدت</option>
            <option value="shortest">کوتاه‌ترین مدت</option>
            <option value="startTime">زمان شروع</option>
            <option value="endTime">زمان پایان</option>
          </select>

          <button
            type="button"
            onClick={() => setFiltersOpen((prev) => !prev)}
            className={`min-h-11 px-3.5 rounded-xl border text-xs font-black inline-flex items-center justify-center gap-1.5 transition ${
              filtersOpen || activeFilterCount > 0
                ? "bg-teal-50 dark:bg-teal-950/50 border-teal-300 dark:border-teal-700 text-teal-800 dark:text-teal-300"
                : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
            }`}
          >
            <Filter className="w-4 h-4" />
            <span>فیلترها</span>
            {activeFilterCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-teal-600 text-white">
                {toPersianDigits(activeFilterCount)}
              </span>
            )}
          </button>
        </div>

        {/* Advanced Filter Drawer */}
        {filtersOpen && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {/* Leg Side */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                سمت پا
              </label>
              <select
                value={legSide}
                onChange={(e) => {
                  setLegSide(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="all">همه موارد</option>
                <option value="right">پای راست</option>
                <option value="left">پای چپ</option>
                <option value="both">هر دو پا (راست و چپ)</option>
                <option value="unknown">سمت نامشخص (تاریخی)</option>
              </select>
            </div>

            {/* Photo */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                وضعیت تصویر
              </label>
              <select
                value={photo}
                onChange={(e) => {
                  setPhoto(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="all">همه</option>
                <option value="with">با عکس</option>
                <option value="without">بدون عکس</option>
                <option value="only">فقط عکس (بدون تایمر)</option>
              </select>
            </div>

            {/* Status */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                وضعیت جلسه
              </label>
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="all">همه وضعیت‌ها</option>
                <option value="completed">تکمیل‌شده</option>
                <option value="running">فعال</option>
                <option value="cancelled">لغوشده</option>
                <option value="recovered">بازیابی‌شده</option>
                <option value="undone">بازگردانی‌شده</option>
                <option value="legacy">سوابق تاریخی</option>
                <option value="review">نیازمند بررسی</option>
                <option value="stale">طولانی (بیش از ۴ ساعت)</option>
                <option value="photo_only">فقط تصویر</option>
              </select>
            </div>

            {/* Source */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                منبع ثبت
              </label>
              <select
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="all">همه منابع</option>
                <option value="scheduled">برنامه‌ای</option>
                <option value="adhoc">موردی</option>
                <option value="manual">ثبت دستی مدیر</option>
              </select>
            </div>

            {/* Starter */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                شروع‌کننده
              </label>
              <select
                value={starterId}
                onChange={(e) => {
                  setStarterId(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="">همه کاربران</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </select>
            </div>

            {/* Finisher */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                پایان‌دهنده
              </label>
              <select
                value={finisherId}
                onChange={(e) => {
                  setFinisherId(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
              >
                <option value="">همه کاربران</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </select>
            </div>

            {/* Min / Max Duration (minutes) */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                  حداقل (دقیقه)
                </label>
                <input
                  inputMode="numeric"
                  value={minMinutes}
                  onChange={(e) => {
                    setMinMinutes(e.target.value);
                    setPage(1);
                  }}
                  placeholder="۰"
                  className="w-full min-h-11 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                  حداکثر (دقیقه)
                </label>
                <input
                  inputMode="numeric"
                  value={maxMinutes}
                  onChange={(e) => {
                    setMaxMinutes(e.target.value);
                    setPage(1);
                  }}
                  placeholder="۲۴۰"
                  className="w-full min-h-11 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold"
                />
              </div>
            </div>

            {/* Emergency & Reset */}
            <div className="flex flex-col justify-end gap-2">
              <label className="min-h-11 px-3 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/50 dark:bg-amber-950/30 flex items-center gap-2 cursor-pointer font-bold text-amber-900 dark:text-amber-300">
                <input
                  type="checkbox"
                  checked={emergencyOnly}
                  onChange={(e) => {
                    setEmergencyOnly(e.target.checked);
                    setPage(1);
                  }}
                  className="w-4 h-4 accent-amber-600"
                />
                <span>فقط شروع اضطراری بدون عکس</span>
              </label>
            </div>

            {activeFilterCount > 0 && (
              <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="min-h-10 px-3 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  پاک کردن همه فیلترها
                </button>
              </div>
            )}
          </div>
        )}

        {/* Result Count Bar */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
          <span>
            تعداد نتایج: <strong className="text-slate-900 dark:text-slate-100">{toPersianDigits(total)}</strong> مورد
          </span>
          <button
            type="button"
            onClick={fetchSessions}
            disabled={loading}
            className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            <span>بروزرسانی فهرست</span>
          </button>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-3 text-xs">
          <span className="font-bold text-rose-800 dark:text-rose-200">{error}</span>
          <button
            type="button"
            onClick={fetchSessions}
            className="min-h-11 px-4 rounded-xl bg-white dark:bg-rose-900/40 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-200 font-black"
          >
            تلاش مجدد
          </button>
        </div>
      )}

      {/* Loading State */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
          <Loader2 className="w-7 h-7 animate-spin text-teal-600" />
          <span className="text-xs font-bold">در حال بارگذاری تاریخچه فعالیت‌های DVT...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
          <History className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
          <p className="text-sm font-black text-slate-700 dark:text-slate-300">
            موردی با فیلترهای انتخابی یافت نشد
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            می‌توانید بازه زمانی را گسترش دهید یا فیلترها را پاک کنید.
          </p>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-2 min-h-11 px-4 rounded-xl bg-teal-600 text-white text-xs font-black"
            >
              بازنشانی فیلترها
            </button>
          )}
        </div>
      ) : viewMode === "cards" ? (
        /* Card/Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((item) => {
            const st = dvtStatusMeta(item.status);
            const hasEdits = (item.editHistory?.length ?? 0) > 0;
            const isEditsOpen = !!expandedEditIds[item.id];
            const canRecover = isAdmin && item.status === "CANCELLED" && item.canRecover !== false;

            return (
              <article
                key={item.id}
                className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 flex flex-col justify-between gap-3 text-xs"
              >
                <div className="space-y-3">
                  {/* Header: Thumbnail + Title + Badges */}
                  <div className="flex items-start gap-3">
                    {/* Photo status visual */}
                    {item.photoUrl && !item.photoDeleted ? (
                      <button
                        type="button"
                        onClick={() => setPreviewPhoto(item)}
                        className="w-16 h-16 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0 bg-slate-100 dark:bg-slate-800 hover:opacity-90 transition"
                        title="مشاهده تصویر"
                      >
                        {failedImages[item.photoUrl] ? (
                          <div className="w-full h-full flex items-center justify-center text-slate-400">
                            <ImageIcon className="w-5 h-5" />
                          </div>
                        ) : (
                          <img
                            src={item.photoUrl}
                            alt={`تصویر ${dvtLegLabel(item.legSide)}`}
                            loading="lazy"
                            onError={() =>
                              setFailedImages((prev) => ({ ...prev, [item.photoUrl!]: true }))
                            }
                            className="w-full h-full object-cover"
                          />
                        )}
                      </button>
                    ) : item.photoDeleted ? (
                      <div
                        className="w-16 h-16 rounded-2xl border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 shrink-0 flex flex-col items-center justify-center text-rose-600 dark:text-rose-400 p-1 text-center"
                        title={item.photoDeleteReason || "تصویر حذف شده"}
                      >
                        <Trash2 className="w-4 h-4" />
                        <span className="text-[9px] font-black mt-0.5">حذف‌شده</span>
                      </div>
                    ) : (
                      <div className="w-16 h-16 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 shrink-0 flex flex-col items-center justify-center text-slate-400 p-1 text-center">
                        <ImageOff className="w-4 h-4" />
                        <span className="text-[9px] font-bold mt-0.5">بدون عکس</span>
                      </div>
                    )}

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${dvtLegBadgeClass(item.legSide)}`}
                        >
                          {dvtLegLabel(item.legSide)}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${st.badgeClass}`}
                        >
                          {st.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {dvtSourceLabel(item.source)}
                        </span>
                        {item.isLegacy && (
                          <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                            سابقه قدیمی
                          </span>
                        )}
                        {item.needsReview && (
                          <span className="px-2 py-0.5 rounded-lg text-[10px] font-black bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                            نیازمند بررسی
                          </span>
                        )}
                      </div>

                      <h4 className="font-black text-sm text-slate-900 dark:text-slate-100 break-words">
                        {item.taskTitle}
                      </h4>

                      <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1 font-black text-teal-700 dark:text-teal-300">
                          <Clock className="w-3.5 h-3.5" />
                          {item.durationSeconds != null
                            ? formatDurationFa(item.durationSeconds)
                            : "مدت ثبت نشده"}
                        </span>
                        {item.originalDurationSeconds != null &&
                          item.durationSeconds != null &&
                          item.originalDurationSeconds !== item.durationSeconds && (
                            <span className="text-[10px] text-amber-700 dark:text-amber-400">
                              (اولیه: {formatDurationFa(item.originalDurationSeconds)})
                            </span>
                          )}
                      </div>
                    </div>
                  </div>

                  {/* Timestamps & Actors */}
                  <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        شروع: <strong className="text-slate-900 dark:text-slate-100">{formatJalaliDateTime(item.startedAt)}</strong>
                      </span>
                      {item.endedAt && (
                        <span>
                          پایان: <strong className="text-slate-900 dark:text-slate-100">{formatJalaliDateTime(item.endedAt)}</strong>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1">
                        <User className="w-3 h-3 text-slate-400" />
                        شروع‌کننده: <strong>{item.starterName || "نامشخص"}</strong>
                      </span>
                      {item.finisherName && (
                        <span>
                          پایان‌دهنده: <strong>{item.finisherName}</strong>
                        </span>
                      )}
                    </div>
                    {item.occurrenceTime && (
                      <div>نوبت برنامه‌ای: {toPersianDigits(item.occurrenceTime)}</div>
                    )}
                  </div>

                  {/* Contextual Reasons / Notes */}
                  {item.photoDeleted && (
                    <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-800 dark:text-rose-200">
                      <strong>تصویر از آرشیو حذف شده است</strong>
                      {item.photoDeleteReason && ` — علت: ${item.photoDeleteReason}`}
                    </div>
                  )}

                  {item.emergencyReason && (
                    <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-[11px] text-amber-900 dark:text-amber-200">
                      <strong>شروع اضطراری بدون عکس:</strong> {item.emergencyReason}
                    </div>
                  )}

                  {item.cancelReason && (
                    <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-800 dark:text-rose-200">
                      <strong>علت لغو:</strong> {item.cancelReason}
                    </div>
                  )}

                  {item.recoveryReason && (
                    <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-[11px] text-indigo-800 dark:text-indigo-200">
                      <strong>بازیابی‌شده</strong>
                      {item.recoveredByName && ` توسط ${item.recoveredByName}`}
                      {item.recoveredAt && ` (${formatJalaliDateTime(item.recoveredAt)})`}:{" "}
                      {item.recoveryReason}
                    </div>
                  )}

                  {item.manualReason && (
                    <div className="p-2.5 rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/70 text-[11px] text-teal-900 dark:text-teal-200">
                      <strong>علت ثبت دستی:</strong> {item.manualReason}
                    </div>
                  )}

                  {item.notes && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                      {item.notes}
                    </p>
                  )}
                </div>

                {/* Footer Actions: Edit History Toggle & Admin Recover */}
                {(hasEdits || canRecover) && (
                  <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      {hasEdits && (
                        <button
                          type="button"
                          onClick={() => toggleEditHistory(item.id)}
                          className="min-h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-[11px] inline-flex items-center gap-1"
                        >
                          <span>تاریخچه ویرایش ({toPersianDigits(item.editHistory.length)})</span>
                          {isEditsOpen ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      {canRecover && (
                        <button
                          type="button"
                          onClick={() => {
                            setRecoverTarget(item);
                            setRecoverReason("");
                            setRecoverDurationMin(
                              item.durationSeconds
                                ? String(Math.max(1, Math.round(item.durationSeconds / 60)))
                                : ""
                            );
                            setRecoverError(null);
                          }}
                          className="min-h-11 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs inline-flex items-center gap-1.5 transition"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>بازیابی از لغو تصادفی</span>
                        </button>
                      )}
                    </div>

                    {hasEdits && isEditsOpen && (
                      <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-2">
                        {item.editHistory.map((ed, idx) => {
                          const prevSec = ed.previousDurationSeconds ?? ed.prevSeconds;
                          const nextSec = ed.newDurationSeconds ?? ed.newSeconds;
                          return (
                            <div
                              key={`${item.id}-ed-${idx}`}
                              className="text-[11px] text-slate-700 dark:text-slate-300 pb-2 last:pb-0 border-b last:border-b-0 border-slate-200/70 dark:border-slate-700"
                            >
                              <div className="font-bold">
                                {ed.editedByName || "کاربر"} · {formatJalaliDateTime(ed.editedAt)}
                              </div>
                              {prevSec != null && nextSec != null && (
                                <div className="text-slate-600 dark:text-slate-400">
                                  تغییر مدت: {formatDurationFa(prevSec)} ➔ {formatDurationFa(nextSec)}
                                </div>
                              )}
                              {ed.reason && (
                                <div className="text-slate-500 dark:text-slate-400">علت: {ed.reason}</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        /* Compact List / Timeline View */
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
          {items.map((item) => {
            const st = dvtStatusMeta(item.status);
            const hasEdits = (item.editHistory?.length ?? 0) > 0;
            const isEditsOpen = !!expandedEditIds[item.id];
            const canRecover = isAdmin && item.status === "CANCELLED" && item.canRecover !== false;

            return (
              <div key={item.id} className="p-3.5 sm:p-4 space-y-2 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                    {item.photoUrl && !item.photoDeleted ? (
                      <button
                        type="button"
                        onClick={() => setPreviewPhoto(item)}
                        className="w-11 h-11 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0"
                        title="مشاهده تصویر"
                      >
                        <img
                          src={item.photoUrl}
                          alt=""
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ) : item.photoDeleted ? (
                      <span
                        title={item.photoDeleteReason || "تصویر حذف شده"}
                        className="w-11 h-11 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </span>
                    ) : (
                      <span
                        title="بدون تصویر"
                        className="w-11 h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 flex items-center justify-center shrink-0"
                      >
                        <ImageOff className="w-4 h-4" />
                      </span>
                    )}

                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${dvtLegBadgeClass(item.legSide)}`}
                        >
                          {dvtLegLabel(item.legSide)}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${st.badgeClass}`}
                        >
                          {st.label}
                        </span>
                        <span className="font-black text-slate-900 dark:text-slate-100 truncate">
                          {item.taskTitle}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2 gap-y-0.5">
                        <span>{formatJalaliDateTime(item.startedAt)}</span>
                        <span>• {dvtSourceLabel(item.source)}</span>
                        <span>• شروع: {item.starterName || "نامشخص"}</span>
                        {item.finisherName && <span>• پایان: {item.finisherName}</span>}
                        {item.photoDeleted && <span className="text-rose-600 dark:text-rose-400 font-bold">• تصویر حذف‌شده</span>}
                        {item.emergencyReason && <span className="text-amber-700 dark:text-amber-400 font-bold">• اضطراری بدون عکس</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                    <span className="font-black text-teal-700 dark:text-teal-300">
                      {item.durationSeconds != null ? formatDurationFa(item.durationSeconds) : "—"}
                    </span>
                    {hasEdits && (
                      <button
                        type="button"
                        onClick={() => toggleEditHistory(item.id)}
                        className="min-h-10 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                      >
                        ویرایش‌ها ({toPersianDigits(item.editHistory.length)})
                      </button>
                    )}
                    {canRecover && (
                      <button
                        type="button"
                        onClick={() => {
                          setRecoverTarget(item);
                          setRecoverReason("");
                          setRecoverDurationMin(
                            item.durationSeconds
                              ? String(Math.max(1, Math.round(item.durationSeconds / 60)))
                              : ""
                          );
                          setRecoverError(null);
                        }}
                        className="min-h-10 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>بازیابی</span>
                      </button>
                    )}
                  </div>
                </div>

                {hasEdits && isEditsOpen && (
                  <div className="mr-13 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1.5 text-[11px]">
                    {item.editHistory.map((ed, idx) => {
                      const prevSec = ed.previousDurationSeconds ?? ed.prevSeconds;
                      const nextSec = ed.newDurationSeconds ?? ed.newSeconds;
                      return (
                        <div key={`${item.id}-led-${idx}`} className="text-slate-700 dark:text-slate-300">
                          <strong>{ed.editedByName || "کاربر"}</strong> ({formatJalaliDateTime(ed.editedAt)})
                          {prevSec != null && nextSec != null && (
                            <> — {formatDurationFa(prevSec)} ➔ {formatDurationFa(nextSec)}</>
                          )}
                          {ed.reason && <> — {ed.reason}</>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="bg-white dark:bg-slate-900 px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 inline-flex items-center gap-1"
          >
            <ChevronRight className="w-4 h-4" />
            <span>صفحه قبلی</span>
          </button>

          <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
            صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)}
          </span>

          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 inline-flex items-center gap-1"
          >
            <span>صفحه بعدی</span>
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Photo Quick Preview Modal */}
      {previewPhoto && previewPhoto.photoUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="پیش‌نمایش تصویر جلسه DVT"
          onClick={() => setPreviewPhoto(null)}
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-2xl w-full bg-white dark:bg-slate-900 rounded-3xl overflow-hidden border border-slate-200 dark:border-slate-700 shadow-2xl"
          >
            <div className="relative bg-black flex items-center justify-center max-h-[65vh]">
              <img
                src={previewPhoto.photoUrl}
                alt={previewPhoto.taskTitle}
                className="max-h-[65vh] w-auto object-contain"
              />
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                aria-label="بستن"
                className="absolute top-3 left-3 w-11 h-11 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-black text-slate-900 dark:text-slate-100">
                  {previewPhoto.taskTitle} · {dvtLegLabel(previewPhoto.legSide)}
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {formatJalaliDateTime(previewPhoto.startedAt)}
                  {previewPhoto.durationSeconds != null &&
                    ` · ${formatDurationFa(previewPhoto.durationSeconds)}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                className="min-h-11 px-4 rounded-xl bg-slate-900 dark:bg-slate-700 text-white font-bold"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADMIN Manual Session Registration Modal */}
      {isAdmin && manualOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ثبت دستی سابقه DVT"
          onClick={() => !manualBusy && setManualOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <form
            onSubmit={submitManualSession}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-teal-200 dark:border-teal-800 shadow-2xl p-5 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <PlusCircle className="w-5 h-5 text-teal-600" />
                <span>ثبت دستی سابقه DVT</span>
              </h3>
              <button
                type="button"
                disabled={manualBusy}
                onClick={() => setManualOpen(false)}
                aria-label="بستن"
                className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(["right", "left"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setManualLeg(side)}
                  className={`min-h-11 rounded-xl border text-xs font-black transition ${
                    manualLeg === side
                      ? side === "right"
                        ? "bg-teal-600 border-teal-600 text-white"
                        : "bg-indigo-600 border-indigo-600 text-white"
                      : "border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                  }`}
                >
                  {dvtLegLabel(side)}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                عنوان فعالیت
              </label>
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                maxLength={200}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  تاریخ شروع
                </label>
                <JalaliDatePicker
                  value={manualDate}
                  onChange={setManualDate}
                  ariaLabel="تاریخ شروع ثبت دستی"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  ساعت شروع (HH:mm)
                </label>
                <input
                  type="time"
                  value={manualTime}
                  onChange={(e) => setManualTime(e.target.value)}
                  required
                  className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                مدت مراقبت (دقیقه، حداکثر ۲۴۰ دقیقه)
              </label>
              <input
                inputMode="decimal"
                value={manualDurationMin}
                onChange={(e) => setManualDurationMin(e.target.value)}
                required
                placeholder="مثلاً ۳۰"
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                دلیل ثبت دستی (الزامی)
              </label>
              <textarea
                rows={2}
                required
                maxLength={500}
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
                placeholder="مثلاً فراموشی شروع تایمر در شیفت شب و تأیید انجام مراقبت..."
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                توضیحات تکمیلی (اختیاری)
              </label>
              <input
                type="text"
                maxLength={500}
                value={manualNotes}
                onChange={(e) => setManualNotes(e.target.value)}
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {manualError && (
              <div role="alert" className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{manualError}</span>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="submit"
                disabled={manualBusy}
                className="flex-1 min-h-11 rounded-2xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-black transition"
              >
                {manualBusy ? "در حال ثبت..." : "ثبت نهایی سابقه"}
              </button>
              <button
                type="button"
                disabled={manualBusy}
                onClick={() => setManualOpen(false)}
                className="min-h-11 px-4 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold"
              >
                انصراف
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADMIN Recover Cancelled Session Modal */}
      {isAdmin && recoverTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="بازیابی جلسه لغوشده"
          onClick={() => !recoverBusy && setRecoverTarget(null)}
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <form
            onSubmit={submitRecover}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-indigo-200 dark:border-indigo-800 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm sm:text-base font-black text-indigo-800 dark:text-indigo-300 flex items-center gap-2">
                <RotateCcw className="w-5 h-5" />
                <span>بازیابی از لغو تصادفی</span>
              </h3>
              <button
                type="button"
                disabled={recoverBusy}
                onClick={() => setRecoverTarget(null)}
                aria-label="بستن"
                className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-xs space-y-1">
              <div className="font-black text-slate-900 dark:text-slate-100">
                {recoverTarget.taskTitle} · {dvtLegLabel(recoverTarget.legSide)}
              </div>
              <div className="text-slate-600 dark:text-slate-300">
                شروع: {formatJalaliDateTime(recoverTarget.startedAt)}
              </div>
              {recoverTarget.cancelReason && (
                <div className="text-rose-700 dark:text-rose-300">
                  علت لغو قبلی: {recoverTarget.cancelReason}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                مدت زمان نهایی (دقیقه — اختیاری، در صورت خالی بودن از مدت ثبت‌شده استفاده می‌شود)
              </label>
              <input
                inputMode="decimal"
                value={recoverDurationMin}
                onChange={(e) => setRecoverDurationMin(e.target.value)}
                placeholder="مثلاً ۳۰"
                className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                دلیل بازیابی (الزامی)
              </label>
              <textarea
                rows={2}
                required
                maxLength={500}
                value={recoverReason}
                onChange={(e) => setRecoverReason(e.target.value)}
                placeholder="مثلاً لغو به‌صورت تصادفی زده شد در حالی که مراقبت به‌طور کامل انجام شده بود..."
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {recoverError && (
              <div role="alert" className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{recoverError}</span>
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={recoverBusy}
                className="flex-1 min-h-11 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black transition"
              >
                {recoverBusy ? "در حال بازیابی..." : "تأیید و بازیابی جلسه"}
              </button>
              <button
                type="button"
                disabled={recoverBusy}
                onClick={() => setRecoverTarget(null)}
                className="min-h-11 px-4 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold"
              >
                انصراف
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
