"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Building2,
  Calendar,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Filter,
  Languages,
  LayoutGrid,
  List,
  Paperclip,
  Pin,
  Presentation,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Stethoscope,
  Trash2,
  X,
} from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import {
  formatJalaliDate,
  formatJalaliDateTime,
  toPersianDigits,
} from "@/lib/jalali";
import {
  attachmentFileUrl,
  buildDocumentQueryParams,
  countActiveFilters,
  DEFAULT_FILTERS,
  DocumentFilterState,
  DocumentStats,
  DocumentStatus,
  extractBodyParts,
  isImageAttachment,
  isPdfAttachment,
  MedicalDocItem,
  MedicalDocumentReferences,
  SORT_OPTIONS,
  SortOption,
  STATUS_META,
} from "./types";

interface MedicalDocumentListProps {
  references: MedicalDocumentReferences;
  isAdmin: boolean;
  trashMode?: boolean;
  refreshKey: number;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectMany: (ids: string[]) => void;
  onClearSelection: () => void;
  onOpenDetail: (id: string) => void;
  onEditDocument: (doc: MedicalDocItem) => void;
  onOpenPresentation: (ids: string[]) => void;
  onStatsUpdated?: (stats: DocumentStats) => void;
  onMutated: () => void;
  onNotify: (msg: string, tone?: "success" | "error") => void;
}

const PAGE_LIMIT = 12;

export default function MedicalDocumentList({
  references,
  isAdmin,
  trashMode = false,
  refreshKey,
  selectedIds,
  onToggleSelect,
  onSelectMany,
  onClearSelection,
  onOpenDetail,
  onEditDocument,
  onOpenPresentation,
  onStatsUpdated,
  onMutated,
  onNotify,
}: MedicalDocumentListProps) {
  const [filters, setFilters] = useState<DocumentFilterState>(DEFAULT_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState("");
  const [debouncedRegNo, setDebouncedRegNo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [page, setPage] = useState(1);

  const [documents, setDocuments] = useState<MedicalDocItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [stats, setStats] = useState<DocumentStats>({
    current: 0,
    doctor: 0,
    archived: 0,
    total: 0,
    pinned: 0,
    trash: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Soft delete modal state
  const [deleteTarget, setDeleteTarget] = useState<MedicalDocItem | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  // Debounce free-text inputs
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(filters.q);
      setDebouncedRegNo(filters.regNo);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [filters.q, filters.regNo]);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const effectiveFilters: DocumentFilterState = {
        ...filters,
        q: debouncedQ,
        regNo: debouncedRegNo,
      };
      const params = buildDocumentQueryParams(effectiveFilters, {
        page,
        limit: PAGE_LIMIT,
        deleted: trashMode,
      });

      const res = await fetch(`/api/medical-documents?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "بارگذاری فهرست اسناد با خطا مواجه شد.");
      }

      const docsList = Array.isArray(data.documents) ? data.documents : [];
      setDocuments(docsList);
      const nextTotal =
        typeof data.pagination?.total === "number"
          ? data.pagination.total
          : typeof data.total === "number"
            ? data.total
            : docsList.length;
      const nextTotalPages =
        typeof data.pagination?.totalPages === "number"
          ? data.pagination.totalPages
          : typeof data.totalPages === "number"
            ? data.totalPages
            : 1;
      setTotal(nextTotal);
      setTotalPages(Math.max(1, nextTotalPages));
      if (data.stats) {
        setStats(data.stats);
        onStatsUpdated?.(data.stats);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "خطا در دریافت فهرست اسناد پزشکی"
      );
    } finally {
      setLoading(false);
    }
  }, [
    debouncedQ,
    debouncedRegNo,
    filters.docDateFrom,
    filters.docDateTo,
    filters.createdFrom,
    filters.createdTo,
    filters.updatedFrom,
    filters.updatedTo,
    filters.typeId,
    filters.doctorId,
    filters.centerId,
    filters.bodyPartIds.join(","),
    filters.status,
    filters.hasCd,
    filters.hasFilm,
    filters.hasAttachments,
    filters.hasExternalUrl,
    filters.hasTranslation,
    filters.pinned,
    filters.sort,
    page,
    trashMode,
    refreshKey,
    onStatsUpdated,
  ]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  function updateFilter<K extends keyof DocumentFilterState>(
    key: K,
    value: DocumentFilterState[K]
  ) {
    setFilters((prev) => ({ ...prev, [key]: value }));
    if (key !== "q" && key !== "regNo") {
      setPage(1);
    }
  }

  function resetAllFilters() {
    setFilters(DEFAULT_FILTERS);
    setDebouncedQ("");
    setDebouncedRegNo("");
    setPage(1);
  }

  function toggleFilterBodyPart(id: string) {
    setFilters((prev) => ({
      ...prev,
      bodyPartIds: prev.bodyPartIds.includes(id)
        ? prev.bodyPartIds.filter((x) => x !== id)
        : [...prev.bodyPartIds, id],
    }));
    setPage(1);
  }

  async function handleArchiveToggle(doc: MedicalDocItem) {
    setActionBusyId(doc.id);
    try {
      const nextStatus: DocumentStatus =
        doc.status === "ARCHIVED" ? "CURRENT" : "ARCHIVED";
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(doc.id)}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: nextStatus,
            reason:
              nextStatus === "ARCHIVED"
                ? "انتقال سریع به آرشیو از فهرست"
                : "خروج از آرشیو به جاری",
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "تغییر وضعیت ناموفق بود.");
      onNotify(
        nextStatus === "ARCHIVED"
          ? "سند به آرشیو منتقل شد."
          : "سند از آرشیو خارج و به وضعیت جاری برگشت.",
        "success"
      );
      onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در تغییر وضعیت سند",
        "error"
      );
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleConfirmSoftDelete() {
    if (!deleteTarget || !deleteReason.trim()) return;
    setActionBusyId(deleteTarget.id);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(deleteTarget.id)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: deleteReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "حذف سند با خطا مواجه شد.");
      setDeleteTarget(null);
      setDeleteReason("");
      onNotify("سند به زباله‌دان منتقل شد و قابل بازیابی است.", "success");
      onMutated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "خطا در حذف سند", "error");
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRestore(doc: MedicalDocItem) {
    setActionBusyId(doc.id);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(doc.id)}/restore`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "بازیابی سند با خطا مواجه شد.");
      onNotify("سند با موفقیت بازیابی شد.", "success");
      onMutated();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در بازیابی سند",
        "error"
      );
    } finally {
      setActionBusyId(null);
    }
  }

  const activeFilterCount = countActiveFilters(filters);
  const allOnPageSelected =
    documents.length > 0 && documents.every((d) => selectedIds.includes(d.id));

  return (
    <div className="space-y-4">
      {/* Quick Status Stats Strip (Non-Trash) */}
      {!trashMode && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {[
            {
              key: "all",
              label: "کل اسناد",
              count: stats.total,
              active: !filters.status && !filters.pinned,
              onClick: () => {
                updateFilter("status", "");
                updateFilter("pinned", false);
              },
              accent: "border-slate-200 dark:border-slate-800",
            },
            {
              key: "CURRENT",
              label: "جاری",
              count: stats.current,
              active: filters.status === "CURRENT",
              onClick: () => {
                updateFilter(
                  "status",
                  filters.status === "CURRENT" ? "" : "CURRENT"
                );
              },
              accent: "border-emerald-200/80 dark:border-emerald-800/70",
            },
            {
              key: "DOCTOR",
              label: "نزد پزشک",
              count: stats.doctor,
              active: filters.status === "DOCTOR",
              onClick: () => {
                updateFilter(
                  "status",
                  filters.status === "DOCTOR" ? "" : "DOCTOR"
                );
              },
              accent: "border-amber-200/80 dark:border-amber-800/70",
            },
            {
              key: "ARCHIVED",
              label: "آرشیو",
              count: stats.archived,
              active: filters.status === "ARCHIVED",
              onClick: () => {
                updateFilter(
                  "status",
                  filters.status === "ARCHIVED" ? "" : "ARCHIVED"
                );
              },
              accent: "border-slate-200 dark:border-slate-800",
            },
            {
              key: "pinned",
              label: "مهم / پین‌شده",
              count: stats.pinned,
              active: filters.pinned,
              onClick: () => updateFilter("pinned", !filters.pinned),
              accent: "border-amber-200/80 dark:border-amber-800/70",
            },
          ].map((tile) => (
            <button
              key={tile.key}
              type="button"
              onClick={tile.onClick}
              className={`min-h-14 rounded-2xl border p-3 text-right transition flex items-center justify-between gap-2 ${
                tile.active
                  ? "bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600 shadow-sm"
                  : `bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 ${tile.accent}`
              }`}
            >
              <span className="text-xs font-bold truncate">{tile.label}</span>
              <span
                className={`text-base font-black ${
                  tile.active
                    ? "text-emerald-300 dark:text-white"
                    : "text-slate-900 dark:text-slate-100"
                }`}
              >
                {toPersianDigits(tile.count)}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Trash Banner */}
      {trashMode && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30 p-4 flex items-start gap-3">
          <Trash2 className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed text-rose-900 dark:text-rose-200">
            <strong>زباله‌دان اسناد پزشکی (فقط مدیر):</strong> اسناد حذف‌شده به همراه فایل‌های پیوست آن‌ها به صورت امن نگهداری می‌شوند و هر زمان می‌توانید با یک کلیک آن‌ها را بازیابی کنید.
          </div>
        </div>
      )}

      {/* Search + Sort + Filter Toggle + View Toggle Toolbar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-2.5">
          {/* Free text search */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filters.q}
              onChange={(e) => updateFilter("q", e.target.value)}
              placeholder="جستجو در توضیحات، متن ترجمه، پزشک، مرکز، اندام..."
              className="w-full min-h-11 pr-10 pl-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Registration number quick search */}
          <div className="w-full lg:w-44 shrink-0">
            <input
              type="text"
              value={filters.regNo}
              onChange={(e) => updateFilter("regNo", e.target.value)}
              placeholder="شماره ثبت..."
              className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Controls row */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFiltersOpen((o) => !o)}
              className={`min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border text-xs font-bold transition ${
                filtersOpen || activeFilterCount > 0
                  ? "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200"
                  : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              }`}
            >
              <Filter className="w-4 h-4" />
              فیلترهای پیشرفته
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-lg bg-emerald-600 text-white text-[11px]">
                  {toPersianDigits(activeFilterCount)}
                </span>
              )}
            </button>

            <select
              aria-label="مرتب‌سازی اسناد"
              value={filters.sort}
              onChange={(e) => updateFilter("sort", e.target.value as SortOption)}
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {!trashMode && (
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  aria-label="نمای کارتی"
                  title="نمای کارتی"
                  className={`min-h-11 min-w-11 inline-flex items-center justify-center transition ${
                    viewMode === "grid"
                      ? "bg-slate-900 dark:bg-emerald-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  <LayoutGrid className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  aria-label="نمای جدولی"
                  title="نمای جدولی"
                  className={`min-h-11 min-w-11 inline-flex items-center justify-center transition ${
                    viewMode === "table"
                      ? "bg-slate-900 dark:bg-emerald-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  <List className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Collapsible 15-Filter Panel */}
        {filtersOpen && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* نوع سند */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  نوع سند
                </label>
                <select
                  value={filters.typeId}
                  onChange={(e) => updateFilter("typeId", e.target.value)}
                  className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                >
                  <option value="">همه انواع سند</option>
                  {references.types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* پزشک */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  پزشک
                </label>
                <select
                  value={filters.doctorId}
                  onChange={(e) => updateFilter("doctorId", e.target.value)}
                  className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                >
                  <option value="">همه پزشکان</option>
                  {references.doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                      {d.specialty ? ` (${d.specialty})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* مرکز درمانی */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  مرکز درمانی
                </label>
                <select
                  value={filters.centerId}
                  onChange={(e) => updateFilter("centerId", e.target.value)}
                  className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                >
                  <option value="">همه مراکز</option>
                  {references.centers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.city ? ` (${c.city})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* وضعیت */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  وضعیت
                </label>
                <select
                  value={filters.status}
                  onChange={(e) =>
                    updateFilter("status", e.target.value as "" | DocumentStatus)
                  }
                  className="w-full min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                >
                  <option value="">همه وضعیت‌ها</option>
                  <option value="CURRENT">جاری</option>
                  <option value="DOCTOR">نزد پزشک (دکتر)</option>
                  <option value="ARCHIVED">آرشیو</option>
                </select>
              </div>

              {/* بازه تاریخ سند */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  تاریخ سند از
                </label>
                <JalaliDatePicker
                  value={filters.docDateFrom}
                  onChange={(v) => updateFilter("docDateFrom", v)}
                  ariaLabel="تاریخ سند از"
                  placeholder="از تاریخ..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  تاریخ سند تا
                </label>
                <JalaliDatePicker
                  value={filters.docDateTo}
                  onChange={(v) => updateFilter("docDateTo", v)}
                  ariaLabel="تاریخ سند تا"
                  placeholder="تا تاریخ..."
                />
              </div>

              {/* بازه تاریخ ثبت */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  تاریخ ثبت از
                </label>
                <JalaliDatePicker
                  value={filters.createdFrom}
                  onChange={(v) => updateFilter("createdFrom", v)}
                  ariaLabel="تاریخ ثبت از"
                  placeholder="از تاریخ..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  تاریخ ثبت تا
                </label>
                <JalaliDatePicker
                  value={filters.createdTo}
                  onChange={(v) => updateFilter("createdTo", v)}
                  ariaLabel="تاریخ ثبت تا"
                  placeholder="تا تاریخ..."
                />
              </div>

              {/* بازه آخرین ویرایش */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  آخرین ویرایش از
                </label>
                <JalaliDatePicker
                  value={filters.updatedFrom}
                  onChange={(v) => updateFilter("updatedFrom", v)}
                  ariaLabel="آخرین ویرایش از"
                  placeholder="از تاریخ..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  آخرین ویرایش تا
                </label>
                <JalaliDatePicker
                  value={filters.updatedTo}
                  onChange={(v) => updateFilter("updatedTo", v)}
                  ariaLabel="آخرین ویرایش تا"
                  placeholder="تا تاریخ..."
                />
              </div>
            </div>

            {/* Body parts multi-select filter chips */}
            {references.bodyParts.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                  اندام / ناحیه بدن:
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {references.bodyParts.map((bp) => {
                    const selected = filters.bodyPartIds.includes(bp.id);
                    return (
                      <button
                        key={bp.id}
                        type="button"
                        onClick={() => toggleFilterBodyPart(bp.id)}
                        className={`min-h-9 px-3 rounded-xl border text-[11px] font-bold transition ${
                          selected
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                        }`}
                      >
                        {bp.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Boolean filter toggles */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {(
                [
                  ["hasCd", "دارای CD"],
                  ["hasFilm", "دارای کلیشه"],
                  ["hasAttachments", "دارای پیوست"],
                  ["hasExternalUrl", "دارای لینک خارجی"],
                  ["hasTranslation", "دارای متن/ترجمه"],
                  ["pinned", "فقط اسناد مهم/پین‌شده"],
                ] as const
              ).map(([key, label]) => {
                const active = Boolean(filters[key]);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateFilter(key, !active)}
                    className={`min-h-10 px-3 rounded-xl border text-xs font-bold transition ${
                      active
                        ? "bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="min-h-10 px-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-bold inline-flex items-center gap-1 mr-auto"
                >
                  <X className="w-3.5 h-3.5" />
                  پاک کردن همه فیلترها
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Multi-Select Presentation Action Bar */}
      {!trashMode && selectedIds.length > 0 && (
        <div className="rounded-2xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-black text-emerald-900 dark:text-emerald-200">
            <CheckSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>{toPersianDigits(selectedIds.length)} سند انتخاب شده است</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenPresentation(selectedIds)}
              className="min-h-11 inline-flex items-center gap-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition shadow-sm"
            >
              <Presentation className="w-4 h-4" />
              ارائه به پزشک ({toPersianDigits(selectedIds.length)} سند)
            </button>
            <button
              type="button"
              onClick={onClearSelection}
              className="min-h-11 px-3 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              لغو انتخاب
            </button>
          </div>
        </div>
      )}

      {/* Result Count & Select-All Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-bold text-slate-500 dark:text-slate-400">
        <span>
          {loading
            ? "در حال بارگذاری اسناد..."
            : `${toPersianDigits(total)} سند یافت شد`}
        </span>
        {!trashMode && documents.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (allOnPageSelected) {
                onClearSelection();
              } else {
                onSelectMany(documents.map((d) => d.id));
              }
            }}
            className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 hover:underline"
          >
            {allOnPageSelected ? (
              <CheckSquare className="w-4 h-4" />
            ) : (
              <Square className="w-4 h-4" />
            )}
            {allOnPageSelected ? "لغو انتخاب این صفحه" : "انتخاب همه اسناد این صفحه"}
          </button>
        )}
      </div>

      {/* Loading / Error / Empty / Data */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 animate-pulse"
            >
              <div className="flex gap-3">
                <div className="w-16 h-16 rounded-xl bg-slate-200 dark:bg-slate-800 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
                  <div className="h-3 w-1/2 rounded bg-slate-200 dark:bg-slate-800" />
                </div>
              </div>
              <div className="h-10 rounded-xl bg-slate-100 dark:bg-slate-800" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-6 text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
          <p className="text-sm font-bold text-rose-700 dark:text-rose-300">
            {error}
          </p>
          <button
            type="button"
            onClick={fetchDocuments}
            className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
          >
            <RefreshCw className="w-4 h-4" />
            تلاش مجدد
          </button>
        </div>
      ) : documents.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
          <FileText className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-black text-slate-700 dark:text-slate-200">
            {trashMode
              ? "زباله‌دان خالی است."
              : activeFilterCount > 0
                ? "سندی با فیلترهای انتخاب‌شده یافت نشد."
                : "هنوز هیچ سند پزشکی ثبت نشده است."}
          </p>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="mt-2 min-h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              نمایش همه اسناد
            </button>
          )}
        </div>
      ) : trashMode ? (
        /* Trash List */
        <div className="space-y-3">
          {documents.map((doc) => {
            const parts = extractBodyParts(doc);
            const busy = actionBusyId === doc.id;
            return (
              <div
                key={doc.id}
                className="rounded-2xl border border-rose-200/80 dark:border-rose-900/70 bg-white dark:bg-slate-900 p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-black text-slate-800 dark:text-slate-100">
                      {toPersianDigits(doc.registrationNumber)}
                    </span>
                    <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                      {doc.documentType?.name || "سند پزشکی"}
                    </span>
                    <span className="text-xs font-bold text-slate-500">
                      تاریخ سند: {formatJalaliDate(doc.documentDate)}
                    </span>
                  </div>

                  {parts.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {parts.map((bp) => (
                        <span
                          key={bp.id}
                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300"
                        >
                          {bp.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="text-xs font-bold text-rose-700 dark:text-rose-300">
                    دلیل حذف: {doc.deleteReason || "—"}
                  </div>
                  {doc.deletedAt && (
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      زمان حذف: {formatJalaliDateTime(doc.deletedAt)}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleRestore(doc)}
                    disabled={busy}
                    className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition disabled:opacity-50"
                  >
                    <RotateCcw className="w-4 h-4" />
                    {busy ? "در حال بازیابی..." : "بازیابی سند"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : viewMode === "grid" ? (
        /* Card / Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {documents.map((doc) => {
            const parts = extractBodyParts(doc);
            const firstAtt = doc.attachments?.[0] ?? null;
            const attCount =
              doc.attachmentCount ??
              doc._count?.attachments ??
              doc.attachments?.length ??
              0;
            const selected = selectedIds.includes(doc.id);
            const statusMeta = STATUS_META[doc.status] ?? STATUS_META.CURRENT;
            const busy = actionBusyId === doc.id;

            return (
              <article
                key={doc.id}
                className={`group rounded-2xl border bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-3 shadow-sm hover:shadow-md transition ${
                  selected
                    ? "border-emerald-500 ring-2 ring-emerald-500/20"
                    : doc.isPinned
                      ? "border-amber-300/80 dark:border-amber-700/70"
                      : "border-slate-200 dark:border-slate-800"
                }`}
              >
                <div className="space-y-3">
                  {/* Top Meta Row */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onToggleSelect(doc.id)}
                        aria-label={`انتخاب سند ${doc.registrationNumber}`}
                        className={`min-h-9 min-w-9 inline-flex items-center justify-center rounded-xl border transition ${
                          selected
                            ? "bg-emerald-600 border-emerald-600 text-white"
                            : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700"
                        }`}
                      >
                        {selected ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>

                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-black text-slate-800 dark:text-slate-100">
                        {toPersianDigits(doc.registrationNumber)}
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-bold ${statusMeta.badgeClass}`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`}
                        />
                        {statusMeta.label}
                      </span>

                      {doc.isPinned && (
                        <span
                          title="سند مهم / پین‌شده"
                          className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[11px] font-bold text-amber-700 dark:text-amber-300"
                        >
                          <Pin className="w-3 h-3 fill-current" />
                          مهم
                        </span>
                      )}
                    </div>

                    <div className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                      <Calendar className="w-3.5 h-3.5" />
                      {formatJalaliDate(doc.documentDate)}
                    </div>
                  </div>

                  {/* Body with Thumbnail + Main Info */}
                  <div
                    onClick={() => onOpenDetail(doc.id)}
                    className="flex items-start gap-3 cursor-pointer"
                  >
                    {/* First Attachment Thumbnail / PDF Icon */}
                    {firstAtt ? (
                      isImageAttachment(firstAtt) ? (
                        <div className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0">
                          <img
                            src={attachmentFileUrl(firstAtt.id, { thumb: true })}
                            alt={firstAtt.originalName}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                          {attCount > 1 && (
                            <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-black">
                              +{toPersianDigits(attCount - 1)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="w-16 h-16 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex flex-col items-center justify-center text-rose-600 dark:text-rose-400 shrink-0 px-1 text-center">
                          <FileText className="w-6 h-6" />
                          <span className="text-[10px] font-black mt-0.5 leading-tight">
                            {isPdfAttachment(firstAtt) && firstAtt.pageCount
                              ? `${toPersianDigits(firstAtt.pageCount)} ص PDF`
                              : "PDF"}
                          </span>
                        </div>
                      )
                    ) : (
                      <div className="w-16 h-16 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-dashed border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-300 dark:text-slate-600 shrink-0">
                        <FileText className="w-6 h-6" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 transition truncate">
                        {doc.documentType?.name || "سند پزشکی"}
                      </h3>

                      {parts.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {parts.slice(0, 3).map((bp) => (
                            <span
                              key={bp.id}
                              className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-[11px] font-bold text-emerald-700 dark:text-emerald-300"
                            >
                              {bp.name}
                            </span>
                          ))}
                          {parts.length > 3 && (
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500">
                              +{toPersianDigits(parts.length - 3)}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="space-y-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        {doc.doctor && (
                          <div className="flex items-center gap-1 truncate">
                            <Stethoscope className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">{doc.doctor.name}</span>
                          </div>
                        )}
                        {doc.medicalCenter && (
                          <div className="flex items-center gap-1 truncate">
                            <Building2 className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">
                              {doc.medicalCenter.name}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Description Preview */}
                  {doc.description && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                      {doc.description}
                    </p>
                  )}

                  {/* Badges Row */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {attCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        <Paperclip className="w-3 h-3" />
                        {toPersianDigits(attCount)} پیوست
                      </span>
                    )}
                    {doc.hasCd && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-[11px] font-bold text-sky-700 dark:text-sky-300">
                        <Disc3 className="w-3 h-3" />
                        CD
                      </span>
                    )}
                    {doc.hasFilm && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                        <Film className="w-3 h-3" />
                        کلیشه
                      </span>
                    )}
                    {doc.hasPrintedReport && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                        <Printer className="w-3 h-3" />
                        چاپی
                      </span>
                    )}
                    {doc.extractedText && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-violet-50 dark:bg-violet-950/60 text-[11px] font-bold text-violet-700 dark:text-violet-300">
                        <Languages className="w-3 h-3" />
                        متن/ترجمه
                      </span>
                    )}
                    {doc.externalUrl && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <ExternalLink className="w-3 h-3" />
                        لینک
                      </span>
                    )}
                  </div>
                </div>

                {/* Quick Actions Footer */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenDetail(doc.id)}
                      className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-700 text-white text-xs font-bold transition"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      مشاهده
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenPresentation([doc.id])}
                      title="حالت نمایش برای پزشک"
                      aria-label="حالت نمایش برای پزشک"
                      className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition"
                    >
                      <Presentation className="w-4 h-4" />
                    </button>
                  </div>

                  {isAdmin && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onEditDocument(doc)}
                        disabled={busy}
                        title="ویرایش سند"
                        aria-label="ویرایش سند"
                        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchiveToggle(doc)}
                        disabled={busy}
                        title={
                          doc.status === "ARCHIVED"
                            ? "خروج از آرشیو"
                            : "انتقال به آرشیو"
                        }
                        aria-label={
                          doc.status === "ARCHIVED"
                            ? "خروج از آرشیو"
                            : "انتقال به آرشیو"
                        }
                        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                      >
                        <Archive className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(doc);
                          setDeleteReason("");
                        }}
                        disabled={busy}
                        title="انتقال به زباله‌دان"
                        aria-label="انتقال به زباله‌دان"
                        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-rose-200 dark:border-rose-800/80 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* Compact List / Table View */
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-[11px] font-black text-slate-600 dark:text-slate-300">
                  <th className="p-3 w-10">انتخاب</th>
                  <th className="p-3 whitespace-nowrap">شماره ثبت</th>
                  <th className="p-3 whitespace-nowrap">تاریخ سند</th>
                  <th className="p-3">نوع سند و اندام</th>
                  <th className="p-3">پزشک / مرکز</th>
                  <th className="p-3 whitespace-nowrap">وضعیت</th>
                  <th className="p-3 whitespace-nowrap">پیوست‌ها</th>
                  <th className="p-3 whitespace-nowrap text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {documents.map((doc) => {
                  const parts = extractBodyParts(doc);
                  const attCount =
                    doc.attachmentCount ??
                    doc._count?.attachments ??
                    doc.attachments?.length ??
                    0;
                  const selected = selectedIds.includes(doc.id);
                  const statusMeta = STATUS_META[doc.status] ?? STATUS_META.CURRENT;
                  return (
                    <tr
                      key={doc.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${
                        selected ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""
                      }`}
                    >
                      <td className="p-3">
                        <button
                          type="button"
                          onClick={() => onToggleSelect(doc.id)}
                          aria-label={`انتخاب ${doc.registrationNumber}`}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg text-emerald-600"
                        >
                          {selected ? (
                            <CheckSquare className="w-4 h-4" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-400" />
                          )}
                        </button>
                      </td>
                      <td className="p-3 whitespace-nowrap font-black text-slate-800 dark:text-slate-100">
                        <div className="flex items-center gap-1">
                          {doc.isPinned && (
                            <Pin className="w-3.5 h-3.5 text-amber-500 fill-current shrink-0" />
                          )}
                          {toPersianDigits(doc.registrationNumber)}
                        </div>
                      </td>
                      <td className="p-3 whitespace-nowrap font-bold text-slate-600 dark:text-slate-300">
                        {formatJalaliDate(doc.documentDate)}
                      </td>
                      <td className="p-3">
                        <button
                          type="button"
                          onClick={() => onOpenDetail(doc.id)}
                          className="font-black text-slate-900 dark:text-slate-100 hover:text-emerald-700 dark:hover:text-emerald-400 text-right"
                        >
                          {doc.documentType?.name || "سند پزشکی"}
                        </button>
                        {parts.length > 0 && (
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                            {parts.map((p) => p.name).join("، ")}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-slate-600 dark:text-slate-300">
                        <div className="font-bold">{doc.doctor?.name || "—"}</div>
                        {doc.medicalCenter && (
                          <div className="text-[11px] text-slate-400">
                            {doc.medicalCenter.name}
                          </div>
                        )}
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-bold ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                          <span>{toPersianDigits(attCount)} فایل</span>
                          {doc.hasCd && <span className="text-sky-600">• CD</span>}
                          {doc.hasFilm && (
                            <span className="text-indigo-600">• کلیشه</span>
                          )}
                          {doc.extractedText && (
                            <span className="text-violet-600">• متن</span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenDetail(doc.id)}
                            className="min-h-10 px-2.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-[11px] font-bold"
                          >
                            مشاهده
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenPresentation([doc.id])}
                            className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300"
                            title="ارائه به پزشک"
                          >
                            <Presentation className="w-4 h-4" />
                          </button>
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => onEditDocument(doc)}
                                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                                title="ویرایش"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTarget(doc);
                                  setDeleteReason("");
                                }}
                                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400"
                                title="حذف"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Server-side Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <ChevronRight className="w-4 h-4" />
            صفحه قبل
          </button>

          <span className="text-xs font-black text-slate-600 dark:text-slate-300">
            صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)}
          </span>

          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            صفحه بعد
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Soft-Delete Mandatory Reason Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <Trash2 className="w-5 h-5" />
              <h3 className="text-base font-black">
                انتقال سند به زباله‌دان ({toPersianDigits(deleteTarget.registrationNumber)})
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              سند به صورت نرم حذف شده و به زباله‌دان منتقل می‌شود (قابل بازیابی). برای ثبت در تاریخچه، وارد کردن دلیل حذف الزامی است:
            </p>
            <textarea
              rows={3}
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="دلیل حذف سند را بنویسید (مثلاً: ثبت تکراری)..."
              autoFocus
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleConfirmSoftDelete}
                disabled={!deleteReason.trim() || actionBusyId === deleteTarget.id}
                className="min-h-11 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {actionBusyId === deleteTarget.id
                  ? "در حال حذف..."
                  : "تأیید و انتقال به زباله‌دان"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
