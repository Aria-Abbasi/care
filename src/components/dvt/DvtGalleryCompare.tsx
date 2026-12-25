"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eye,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  Move,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { formatDurationFa } from "@/lib/duration";
import { formatJalaliDateTime, tehranTodayISO, toPersianDigits } from "@/lib/jalali";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import {
  DVT_RANGE_OPTIONS,
  buildRangeParams,
  defaultCustomRange,
  readDvtRangeFromUrl,
  syncDvtRangeToUrl,
  dvtLegBadgeClass,
  dvtLegLabel,
  dvtStatusMeta,
  type DvtHistoryItem,
  type DvtRange,
  type DvtSessionsResponse,
} from "./types";

interface DvtGalleryCompareProps {
  userRole: string;
  refreshTick: number;
  onDataMutated: () => void;
}

function ZoomableImagePane({
  item,
  doctorMode,
  failed,
  onImageError,
}: {
  item: DvtHistoryItem;
  doctorMode: boolean;
  failed: boolean;
  onImageError: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [item.id]);

  function adjustZoom(delta: number) {
    setZoom((prev) => {
      const next = Math.min(3, Math.max(1, Math.round((prev + delta) * 100) / 100));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }

  function resetZoom() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (zoom <= 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setPan({
      x: dragRef.current.origX + dx,
      y: dragRef.current.origY + dy,
    });
  }

  function handlePointerUp() {
    dragRef.current.active = false;
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Image Canvas */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={(e) => {
          if (e.ctrlKey || zoom > 1) {
            e.preventDefault();
            adjustZoom(e.deltaY < 0 ? 0.25 : -0.25);
          }
        }}
        className={`relative flex-1 min-h-[260px] bg-black overflow-hidden flex items-center justify-center select-none ${
          zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"
        }`}
        onDoubleClick={() => (zoom > 1 ? resetZoom() : setZoom(2))}
      >
        {failed || !item.photoUrl ? (
          <div className="flex flex-col items-center justify-center gap-2 text-slate-400">
            <ImageIcon className="w-8 h-8" />
            <span className="text-xs font-bold">تصویر در دسترس نیست</span>
          </div>
        ) : (
          <img
            src={item.photoUrl}
            alt={`تصویر ${dvtLegLabel(item.legSide)} — ${formatJalaliDateTime(item.startedAt)}`}
            draggable={false}
            onError={onImageError}
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transition: dragRef.current.active ? "none" : "transform 150ms ease-out",
            }}
            className="max-h-full max-w-full object-contain pointer-events-none"
          />
        )}

        {/* Top-Right Clinical Pill */}
        <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 flex-wrap pointer-events-none">
          <span
            className={`px-2.5 py-1 rounded-xl text-[11px] font-black border backdrop-blur-md ${dvtLegBadgeClass(item.legSide)}`}
          >
            {dvtLegLabel(item.legSide)}
          </span>
          <span className="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-slate-950/75 text-white backdrop-blur-md">
            {formatJalaliDateTime(item.startedAt)}
          </span>
        </div>

        {/* Zoom Toolbar */}
        <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-1 bg-slate-950/80 backdrop-blur-md border border-white/15 rounded-2xl p-1 text-white">
          <button
            type="button"
            onClick={() => adjustZoom(-0.25)}
            disabled={zoom <= 1}
            aria-label="کوچک‌نمایی"
            className="min-h-9 min-w-9 flex items-center justify-center rounded-xl hover:bg-white/15 disabled:opacity-40 transition"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="px-2 text-[11px] font-mono font-black min-w-[3.2rem] text-center">
            {toPersianDigits(Math.round(zoom * 100))}%
          </span>
          <button
            type="button"
            onClick={() => adjustZoom(0.25)}
            disabled={zoom >= 3}
            aria-label="بزرگ‌نمایی"
            className="min-h-9 min-w-9 flex items-center justify-center rounded-xl hover:bg-white/15 disabled:opacity-40 transition"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          {zoom > 1 && (
            <button
              type="button"
              onClick={resetZoom}
              aria-label="بازنشانی بزرگ‌نمایی"
              className="min-h-9 min-w-9 flex items-center justify-center rounded-xl hover:bg-white/15 transition"
              title="بازنشانی (۱۰۰٪)"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {zoom > 1 && (
          <div className="absolute top-2.5 left-2.5 px-2 py-1 rounded-lg bg-black/65 text-white/80 text-[10px] font-bold flex items-center gap-1 pointer-events-none">
            <Move className="w-3 h-3" />
            <span>برای جابه‌جایی بکشید</span>
          </div>
        )}
      </div>

      {/* Minimal Metadata Footer */}
      <div
        className={`px-3.5 py-2.5 border-t text-xs flex flex-wrap items-center justify-between gap-2 ${
          doctorMode
            ? "bg-slate-950 border-slate-800 text-slate-200"
            : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200"
        }`}
      >
        <div className="space-y-0.5 min-w-0">
          <div className="font-black truncate">{item.taskTitle}</div>
          <div className="text-[11px] opacity-80">
            {item.durationSeconds != null
              ? `مدت: ${formatDurationFa(item.durationSeconds)}`
              : "ثبت تصویری"}
            {item.starterName ? ` · ${item.starterName}` : ""}
          </div>
        </div>
        {!doctorMode && item.notes && (
          <p className="text-[11px] opacity-75 line-clamp-1 max-w-full">{item.notes}</p>
        )}
      </div>
    </div>
  );
}

export default function DvtGalleryCompare({
  userRole,
  refreshTick,
  onDataMutated,
}: DvtGalleryCompareProps) {
  const isAdmin = userRole === "ADMIN";

  const [range, setRange] = useState<DvtRange>("today");
  const [customFrom, setCustomFrom] = useState<string>(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState<string>(() => defaultCustomRange().to);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());
  const [legFilter, setLegFilter] = useState<string>("all");
  const [items, setItems] = useState<DvtHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  // Full-screen single viewer
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [doctorMode, setDoctorMode] = useState(false);

  // Side-by-side comparison state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [comparePair, setComparePair] = useState<[string, string] | null>(null);
  const [presetMessage, setPresetMessage] = useState<string | null>(null);

  // Admin soft-delete modal
  const [deleteTarget, setDeleteTarget] = useState<DvtHistoryItem | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const fetchPhotos = useCallback(async () => {
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const params = buildRangeParams(range, customFrom, customTo);
      params.set("photo", "with");
      params.set("limit", "50");
      params.set("sort", "newest");
      if (legFilter !== "all") params.set("legSide", legFilter);

      const seen = new Set<string>();
      const unique: DvtHistoryItem[] = [];
      for (let page = 1; ; page++) {
        params.set("page", String(page));
        const res = await fetch(`/api/dvt/sessions?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || "دریافت گالری تصاویر DVT ناموفق بود.");
        }
        const json: DvtSessionsResponse = await res.json();
        // Deduplicate strictly by photoNoteId or id and exclude deleted photos
        for (const item of json.items || []) {
          if (!item.photoUrl || item.photoDeleted) continue;
          const key = item.photoNoteId || item.id;
          if (seen.has(key)) continue;
          seen.add(key);
          unique.push(item);
        }
        if (page >= json.totalPages || !json.items.length || json.hasNext === false) break;
      }
      if (controller.signal.aborted) return;
      setItems(unique);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setError((err as Error).message || "بارگذاری گالری ناموفق بود.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [legFilter, range, customFrom, customTo]);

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
    void fetchPhotos();
    return () => abortRef.current?.abort();
  }, [fetchPhotos, refreshTick, urlHydrated, tehranDay]);

  // Escape & Arrow navigation when modal is open
  useEffect(() => {
    if (viewerIndex === null && !compareOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (deleteTarget) {
          setDeleteTarget(null);
        } else if (compareOpen) {
          setCompareOpen(false);
          setDoctorMode(false);
        } else if (viewerIndex !== null) {
          setViewerIndex(null);
          setDoctorMode(false);
        }
      } else if (viewerIndex !== null && !deleteTarget) {
        if (e.key === "ArrowLeft") {
          setViewerIndex((idx) => (idx === null ? null : Math.min(items.length - 1, idx + 1)));
        } else if (e.key === "ArrowRight") {
          setViewerIndex((idx) => (idx === null ? null : Math.max(0, idx - 1)));
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [viewerIndex, compareOpen, deleteTarget, items.length]);

  const itemById = useMemo(() => {
    const map = new Map<string, DvtHistoryItem>();
    for (const it of items) map.set(it.id, it);
    return map;
  }, [items]);

  function toggleSelectForCompare(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  }

  function openCompareWithSelected() {
    if (selectedIds.length !== 2) return;
    setComparePair([selectedIds[0], selectedIds[1]]);
    setCompareOpen(true);
    setPresetMessage(null);
  }

  function presetSameLegOverTime() {
    setPresetMessage(null);
    const rightPhotos = items.filter((i) => i.legSide === "right");
    const leftPhotos = items.filter((i) => i.legSide === "left");
    const preferred =
      legFilter === "left"
        ? leftPhotos
        : legFilter === "right"
          ? rightPhotos
          : rightPhotos.length >= 2
            ? rightPhotos
            : leftPhotos;
    if (preferred.length < 2) {
      setPresetMessage("برای مقایسه یک پا در دو تاریخ مختلف، حداقل ۲ تصویر از همان پا نیاز است.");
      return;
    }
    setComparePair([preferred[0].id, preferred[1].id]);
    setCompareOpen(true);
  }

  function presetRightVsLeft() {
    setPresetMessage(null);
    const latestRight = items.find((i) => i.legSide === "right");
    const latestLeft = items.find((i) => i.legSide === "left");
    if (!latestRight || !latestLeft) {
      setPresetMessage("برای مقایسه پای راست و چپ، حداقل یک تصویر از هر پا نیاز است.");
      return;
    }
    setComparePair([latestRight.id, latestLeft.id]);
    setCompareOpen(true);
  }

  async function confirmSoftDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTarget || !deleteTarget.photoNoteId || deleteBusy) return;
    const reason = deleteReason.trim();
    if (reason.length < 3) {
      setDeleteError("لطفاً علت حذف تصویر را (حداقل ۳ کاراکتر) وارد کنید.");
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/admin/clinical-photos", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deleteTarget.photoNoteId, reason }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDeleteError(json.error || "حذف تصویر انجام نشد.");
        return;
      }
      setDeleteTarget(null);
      setDeleteReason("");
      setViewerIndex(null);
      setCompareOpen(false);
      onDataMutated();
      void fetchPhotos();
    } catch {
      setDeleteError("ارتباط با سرور برقرار نشد.");
    } finally {
      setDeleteBusy(false);
    }
  }

  const activeViewerItem = viewerIndex !== null ? items[viewerIndex] ?? null : null;
  const compareItemA = comparePair ? itemById.get(comparePair[0]) ?? null : null;
  const compareItemB = comparePair ? itemById.get(comparePair[1]) ?? null : null;

  return (
    <div className="space-y-4">
      {/* Gallery Controls Bar */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Leg Filter Chips */}
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1.5 rounded-2xl max-w-full overflow-x-auto scrollbar-none">
            {[
              { id: "all", label: "همه تصاویر DVT" },
              { id: "right", label: "پای راست" },
              { id: "left", label: "پای چپ" },
              { id: "unknown", label: "سمت نامشخص" },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLegFilter(opt.id)}
                className={`shrink-0 min-h-11 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                  legFilter === opt.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm font-black"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Comparison & Presentation Buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={presetSameLegOverTime}
              className="min-h-11 px-3 rounded-xl bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/50 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-black inline-flex items-center gap-1.5 transition"
            >
              <Columns2 className="w-4 h-4" />
              <span>مقایسه همین پا در تاریخ دیگر</span>
            </button>

            <button
              type="button"
              onClick={presetRightVsLeft}
              className="min-h-11 px-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-300 text-xs font-black inline-flex items-center gap-1.5 transition"
            >
              <Columns2 className="w-4 h-4" />
              <span>مقایسه پای راست و چپ</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSelectMode((prev) => !prev);
                setSelectedIds([]);
                setPresetMessage(null);
              }}
              className={`min-h-11 px-3 rounded-xl border text-xs font-black inline-flex items-center gap-1.5 transition ${
                selectMode
                  ? "bg-slate-900 dark:bg-emerald-600 border-slate-900 dark:border-emerald-600 text-white"
                  : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              }`}
            >
              <span>{selectMode ? "لغو انتخاب دستی" : "انتخاب ۲ تصویر برای مقایسه"}</span>
            </button>
          </div>
        </div>

        {/* Date Range Selector (defaults to Today) */}
        <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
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

        {/* Selection Action Bar */}
        {selectMode && (
          <div className="p-3 rounded-2xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-teal-900 dark:text-teal-200">
              {selectedIds.length === 0
                ? "۲ تصویر را از گالری زیر انتخاب کنید:"
                : selectedIds.length === 1
                  ? "۱ تصویر انتخاب شد — تصویر دوم را انتخاب کنید."
                  : "۲ تصویر آماده مقایسه کنار هم هستند."}
            </span>
            <button
              type="button"
              disabled={selectedIds.length !== 2}
              onClick={openCompareWithSelected}
              className="min-h-11 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white font-black inline-flex items-center gap-1.5 transition"
            >
              <Columns2 className="w-4 h-4" />
              <span>مقایسه کنار هم ({toPersianDigits(selectedIds.length)}/۲)</span>
            </button>
          </div>
        )}

        {presetMessage && (
          <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
            <span>{presetMessage}</span>
            <button
              type="button"
              onClick={() => setPresetMessage(null)}
              aria-label="بستن"
              className="p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-3 text-xs">
          <span className="font-bold text-rose-800 dark:text-rose-200">{error}</span>
          <button
            type="button"
            onClick={fetchPhotos}
            className="min-h-11 px-4 rounded-xl bg-white dark:bg-rose-900/40 border border-rose-300 text-rose-700 dark:text-rose-200 font-black inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تلاش مجدد</span>
          </button>
        </div>
      )}

      {/* Photo Grid */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
          <Loader2 className="w-7 h-7 animate-spin text-teal-600" />
          <span className="text-xs font-bold">در حال بارگذاری گالری تصاویر DVT...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
          <ImageIcon className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
          <p className="text-sm font-black text-slate-700 dark:text-slate-300">
            تصویری در این فیلتر یافت نشد
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            تصاویر ثبت‌شده پیش از شروع تایمر DVT به‌صورت یکتا در این گالری نمایش داده می‌شوند.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 gap-3">
          {items.map((item, idx) => {
            const st = dvtStatusMeta(item.status);
            const isSelected = selectedIds.includes(item.id);
            return (
              <div
                key={item.id}
                onClick={() => {
                  if (selectMode) {
                    toggleSelectForCompare(item.id);
                  } else {
                    setViewerIndex(idx);
                  }
                }}
                className={`group relative rounded-2xl overflow-hidden border transition cursor-pointer flex flex-col bg-white dark:bg-slate-900 ${
                  isSelected
                    ? "border-teal-500 ring-2 ring-teal-500/40 shadow-md"
                    : "border-slate-200 dark:border-slate-800 hover:shadow-lg"
                }`}
              >
                <div className="relative aspect-[4/3] bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  {failedImages[item.photoUrl!] ? (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-slate-400">
                      <ImageIcon className="w-6 h-6" />
                      <span className="text-[10px] font-bold">تصویر در دسترس نیست</span>
                    </div>
                  ) : (
                    <img
                      src={item.photoUrl!}
                      alt={`${dvtLegLabel(item.legSide)} — ${formatJalaliDateTime(item.startedAt)}`}
                      loading="lazy"
                      decoding="async"
                      onError={() =>
                        setFailedImages((prev) => ({ ...prev, [item.photoUrl!]: true }))
                      }
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                  )}

                  {/* Top-Right Leg Badge */}
                  <span
                    className={`absolute top-2 right-2 px-2 py-0.5 rounded-lg text-[10px] font-black border backdrop-blur-sm ${dvtLegBadgeClass(item.legSide)}`}
                  >
                    {dvtLegLabel(item.legSide)}
                  </span>

                  {/* Selection Indicator */}
                  {selectMode && (
                    <span
                      className={`absolute top-2 left-2 w-7 h-7 rounded-full flex items-center justify-center border-2 transition ${
                        isSelected
                          ? "bg-teal-600 border-white text-white"
                          : "bg-black/45 border-white/80 text-transparent"
                      }`}
                    >
                      <Check className="w-4 h-4" />
                    </span>
                  )}
                </div>

                <div className="p-2.5 flex-1 flex flex-col justify-between gap-1.5 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-black text-slate-900 dark:text-slate-100 truncate">
                        {formatJalaliDateTime(item.startedAt)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black border shrink-0 ${st.badgeClass}`}
                      >
                        {st.label}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {item.durationSeconds != null
                        ? formatDurationFa(item.durationSeconds, { omitSecondsAtHour: true })
                        : "فقط تصویر"}
                      {item.starterName ? ` · ${item.starterName}` : ""}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Full-Screen Single Image Viewer (with Zoom/Pan & Doctor Presentation Mode) */}
      {activeViewerItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="نمایش تمام‌صفحه تصویر DVT"
          className={`fixed inset-0 z-50 flex flex-col ${
            doctorMode
              ? "bg-black text-white"
              : "bg-slate-950/90 backdrop-blur-md p-2 sm:p-4"
          }`}
        >
          <div
            className={`flex flex-col flex-1 min-h-0 overflow-hidden ${
              doctorMode
                ? "w-full h-full"
                : "max-w-5xl w-full mx-auto rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl"
            }`}
          >
            {/* Viewer Header */}
            <div
              className={`px-4 py-2.5 flex items-center justify-between gap-2 border-b shrink-0 ${
                doctorMode
                  ? "bg-slate-950 border-slate-800 text-white"
                  : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-black truncate">
                  تصویر {toPersianDigits((viewerIndex ?? 0) + 1)} از {toPersianDigits(items.length)}
                </span>
                {doctorMode && (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black">
                    حالت ارائه به پزشک
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setDoctorMode((prev) => !prev)}
                  className={`min-h-10 px-3 rounded-xl text-xs font-black inline-flex items-center gap-1.5 transition ${
                    doctorMode
                      ? "bg-white/15 text-white hover:bg-white/25"
                      : "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
                  }`}
                >
                  {doctorMode ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                  <span>{doctorMode ? "خروج از حالت پزشک" : "حالت ارائه به پزشک"}</span>
                </button>

                {!doctorMode && isAdmin && activeViewerItem.photoNoteId && (
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteTarget(activeViewerItem);
                      setDeleteReason("");
                      setDeleteError(null);
                    }}
                    className="min-h-10 px-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-black inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>حذف از آرشیو</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setViewerIndex(null);
                    setDoctorMode(false);
                  }}
                  aria-label="بستن نمایشگر"
                  className={`min-h-10 min-w-10 flex items-center justify-center rounded-xl transition ${
                    doctorMode
                      ? "bg-white/10 hover:bg-white/20 text-white"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Viewer Canvas + Prev/Next */}
            <div className="relative flex-1 min-h-0 flex flex-col">
              <ZoomableImagePane
                item={activeViewerItem}
                doctorMode={doctorMode}
                failed={!!failedImages[activeViewerItem.photoUrl || ""]}
                onImageError={() =>
                  activeViewerItem.photoUrl &&
                  setFailedImages((prev) => ({ ...prev, [activeViewerItem.photoUrl!]: true }))
                }
              />

              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    disabled={(viewerIndex ?? 0) <= 0}
                    onClick={() => setViewerIndex((idx) => (idx === null ? null : Math.max(0, idx - 1)))}
                    aria-label="تصویر جدیدتر"
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 text-white disabled:opacity-30 flex items-center justify-center transition"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    disabled={(viewerIndex ?? 0) >= items.length - 1}
                    onClick={() =>
                      setViewerIndex((idx) => (idx === null ? null : Math.min(items.length - 1, idx + 1)))
                    }
                    aria-label="تصویر قدیمی‌تر"
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 text-white disabled:opacity-30 flex items-center justify-center transition"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Side-by-Side Comparison Modal (with Doctor Presentation Mode) */}
      {compareOpen && compareItemA && compareItemB && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="مقایسه کنار هم تصاویر DVT"
          className={`fixed inset-0 z-50 flex flex-col ${
            doctorMode
              ? "bg-black text-white"
              : "bg-slate-950/90 backdrop-blur-md p-2 sm:p-4"
          }`}
        >
          <div
            className={`flex flex-col flex-1 min-h-0 overflow-hidden ${
              doctorMode
                ? "w-full h-full"
                : "max-w-7xl w-full mx-auto rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl"
            }`}
          >
            {/* Header */}
            <div
              className={`px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b shrink-0 ${
                doctorMode
                  ? "bg-slate-950 border-slate-800 text-white"
                  : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800"
              }`}
            >
              <div className="flex items-center gap-2">
                <Columns2 className="w-5 h-5 text-teal-500" />
                <h3 className="text-xs sm:text-sm font-black">مقایسه کنار هم تصاویر DVT</h3>
                {doctorMode && (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black">
                    حالت ارائه به پزشک
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDoctorMode((prev) => !prev)}
                  className={`min-h-10 px-3 rounded-xl text-xs font-black inline-flex items-center gap-1.5 transition ${
                    doctorMode
                      ? "bg-white/15 text-white hover:bg-white/25"
                      : "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
                  }`}
                >
                  <Eye className="w-4 h-4" />
                  <span>{doctorMode ? "خروج از حالت پزشک" : "حالت ارائه به پزشک"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCompareOpen(false);
                    setDoctorMode(false);
                  }}
                  aria-label="بستن مقایسه"
                  className={`min-h-10 min-w-10 flex items-center justify-center rounded-xl transition ${
                    doctorMode
                      ? "bg-white/10 hover:bg-white/20 text-white"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Swap selectors (hidden in doctor presentation mode) */}
            {!doctorMode && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs shrink-0">
                <select
                  aria-label="انتخاب تصویر اول"
                  value={compareItemA.id}
                  onChange={(e) => setComparePair([e.target.value, compareItemB.id])}
                  className="min-h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold text-slate-900 dark:text-slate-100"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {dvtLegLabel(it.legSide)} — {formatJalaliDateTime(it.startedAt)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="انتخاب تصویر دوم"
                  value={compareItemB.id}
                  onChange={(e) => setComparePair([compareItemA.id, e.target.value])}
                  className="min-h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold text-slate-900 dark:text-slate-100"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {dvtLegLabel(it.legSide)} — {formatJalaliDateTime(it.startedAt)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Side-by-Side Panes */}
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x md:divide-x-reverse divide-slate-700 overflow-y-auto md:overflow-hidden">
              <ZoomableImagePane
                item={compareItemA}
                doctorMode={doctorMode}
                failed={!!failedImages[compareItemA.photoUrl || ""]}
                onImageError={() =>
                  compareItemA.photoUrl &&
                  setFailedImages((prev) => ({ ...prev, [compareItemA.photoUrl!]: true }))
                }
              />
              <ZoomableImagePane
                item={compareItemB}
                doctorMode={doctorMode}
                failed={!!failedImages[compareItemB.photoUrl || ""]}
                onImageError={() =>
                  compareItemB.photoUrl &&
                  setFailedImages((prev) => ({ ...prev, [compareItemB.photoUrl!]: true }))
                }
              />
            </div>
          </div>
        </div>
      )}

      {/* ADMIN Soft-Delete Photo Modal */}
      {isAdmin && deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="حذف تصویر از آرشیو"
          onClick={() => !deleteBusy && setDeleteTarget(null)}
          className="fixed inset-0 z-[60] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={confirmSoftDelete}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full bg-white dark:bg-slate-900 rounded-3xl border border-rose-200 dark:border-rose-800 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-rose-100 dark:border-rose-900/50">
              <h4 className="text-sm font-black text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                <span>حذف نرم تصویر از گالری</span>
              </h4>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
                aria-label="بستن"
                className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              فایل تصویر و سابقه حذف جهت ممیزی نگهداری می‌شوند و در تاریخچه به‌صورت «تصویر حذف‌شده» مشخص خواهد شد.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                علت حذف (الزامی):
              </label>
              <textarea
                rows={2}
                required
                maxLength={500}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="مثلاً تصویر تار و ناخوانا بود یا اشتباهاً آپلود شده..."
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {deleteError && (
              <div role="alert" className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={deleteBusy}
                className="flex-1 min-h-11 rounded-2xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-black transition"
              >
                {deleteBusy ? "در حال حذف..." : "تأیید حذف از آرشیو"}
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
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
