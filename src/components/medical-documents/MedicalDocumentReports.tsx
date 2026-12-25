"use client";

import { ReportPdfButton } from "@/components/ReportPdfButton";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckSquare,
  Disc3,
  Eye,
  FileText,
  Film,
  Layers,
  Presentation,
  Printer,
  RefreshCw,
  Square,
  Stethoscope,
} from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import {
  formatJalaliDate,
  formatJalaliDateTime,
  isoToJalali,
  tehranMoment,
  tehranTodayISO,
  toPersianDigits,
} from "@/lib/jalali";
import {
  DocumentStatus,
  extractBodyParts,
  MedicalDocItem,
  MedicalDocumentReferences,
  STATUS_META,
} from "./types";

type ReportGroupBy =
  | "chronological"
  | "doctor"
  | "type"
  | "bodyPart"
  | "center"
  | "selected";

interface ReportGroup {
  key: string;
  label: string;
  count: number;
  documents: MedicalDocItem[];
}

interface MedicalDocumentReportsProps {
  references: MedicalDocumentReferences;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectMany: (ids: string[]) => void;
  onClearSelection: () => void;
  onOpenDetail: (id: string) => void;
  onOpenPresentation: (ids: string[]) => void;
}

const GROUP_OPTIONS: Array<{ value: ReportGroupBy; label: string }> = [
  { value: "chronological", label: "سیر زمانی" },
  { value: "doctor", label: "بر اساس پزشک" },
  { value: "type", label: "بر اساس نوع سند" },
  { value: "bodyPart", label: "بر اساس اندام / ناحیه" },
  { value: "center", label: "بر اساس مرکز درمانی" },
  { value: "selected", label: "مجموعه اسناد انتخاب‌شده" },
];

export default function MedicalDocumentReports({
  references,
  selectedIds,
  onToggleSelect,
  onSelectMany,
  onClearSelection,
  onOpenDetail,
  onOpenPresentation,
}: MedicalDocumentReportsProps) {
  const [groupBy, setGroupBy] = useState<ReportGroupBy>("chronological");
  const [datePreset, setDatePreset] = useState<"today" | "7d" | "30d" | "all" | "custom">("today");
  const [docDateFrom, setDocDateFrom] = useState(() => tehranTodayISO());
  const [docDateTo, setDocDateTo] = useState(() => tehranTodayISO());
  const [tehranDay, setTehranDay] = useState(() => tehranTodayISO());
  const [status, setStatus] = useState<"" | DocumentStatus>("");
  const [typeId, setTypeId] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [centerId, setCenterId] = useState("");
  const [includeTextInPrint, setIncludeTextInPrint] = useState(true);

  const [groups, setGroups] = useState<ReportGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [generatedAt, setGeneratedAt] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const request = useRef<AbortController | null>(null);
  const fetchReport = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (groupBy === "selected" && selectedIds.length === 0) {
      setGroups([]);
      setTotal(0);
      setGeneratedAt(new Date().toISOString());
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set(
        "groupBy",
        groupBy === "selected" ? "chronological" : groupBy
      );
      if (groupBy === "selected") {
        params.set("ids", selectedIds.join(","));
      } else {
        if (docDateFrom) params.set("docDateFrom", docDateFrom);
        if (docDateTo) params.set("docDateTo", docDateTo);
        if (status) params.set("status", status);
        if (typeId) params.set("typeId", typeId);
        if (doctorId) params.set("doctorId", doctorId);
        if (centerId) params.set("centerId", centerId);
      }

      const res = await fetch(
        `/api/medical-documents/reports?${params.toString()}`,
        { cache: "no-store", signal: controller.signal }
      );
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) {
        throw new Error(data.error || "تهیه گزارش اسناد با خطا مواجه شد.");
      }

      const groupsList = Array.isArray(data.groups) ? data.groups : [];
      setGroups(groupsList);
      const nextTotal =
        typeof data.summary?.totalDocuments === "number"
          ? data.summary.totalDocuments
          : typeof data.total === "number"
            ? data.total
            : groupsList.reduce(
                (acc: number, g: ReportGroup) => acc + (g.count ?? g.documents?.length ?? 0),
                0
              );
      setTotal(nextTotal);
      setGeneratedAt(data.generatedAt || new Date().toISOString());
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "خطا در بارگذاری گزارش");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [
    groupBy,
    selectedIds,
    docDateFrom,
    docDateTo,
    status,
    typeId,
    doctorId,
    centerId,
  ]);

  useEffect(() => {
    const checkDay = () => {
      const nowDay = tehranTodayISO();
      if (nowDay !== tehranDay) {
        setTehranDay(nowDay);
        if (datePreset === "today") {
          setDocDateFrom(nowDay);
          setDocDateTo(nowDay);
        }
      }
    };
    const interval = window.setInterval(checkDay, 30000);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, [tehranDay, datePreset]);

  function applyDatePreset(preset: "today" | "7d" | "30d" | "all" | "custom") {
    setDatePreset(preset);
    const today = tehranTodayISO();
    if (preset === "today") {
      setDocDateFrom(today);
      setDocDateTo(today);
    } else if (preset === "7d") {
      setDocDateFrom(tehranMoment().subtract(6, "days").locale("en").format("YYYY-MM-DD"));
      setDocDateTo(today);
    } else if (preset === "30d") {
      setDocDateFrom(tehranMoment().subtract(29, "days").locale("en").format("YYYY-MM-DD"));
      setDocDateTo(today);
    } else if (preset === "all") {
      setDocDateFrom("");
      setDocDateTo("");
    }
  }

  useEffect(() => {
    fetchReport();
    return () => request.current?.abort();
  }, [fetchReport]);

  const allReportDocIds = Array.from(
    new Set(groups.flatMap((g) => g.documents.map((d) => d.id)))
  );

  const activeGroupLabel =
    GROUP_OPTIONS.find((g) => g.value === groupBy)?.label || "";

  function pdfBlocks() {
    const filters = groupBy === "selected" ? [] : [
      docDateFrom && "از " + isoToJalali(docDateFrom),
      docDateTo && "تا " + isoToJalali(docDateTo),
      status && STATUS_META[status]?.label,
      references.types.find(t => t.id === typeId)?.name,
      references.doctors.find(d => d.id === doctorId)?.name,
      references.centers.find(c => c.id === centerId)?.name,
    ];
    const blocks = [{
      text: [activeGroupLabel, toPersianDigits(total) + " سند", formatJalaliDateTime(generatedAt), ...filters].filter(Boolean).join("  •  "),
      heading: false,
    }];
    for (const group of groups) {
      blocks.push({ heading: true, text: group.label + "  •  " + toPersianDigits(group.count) + " سند" });
      for (const doc of group.documents) {
        const parts = extractBodyParts(doc).map(p => p.name).join("، ");
        const attachments = doc.attachmentCount ?? doc._count?.attachments ?? doc.attachments?.length ?? 0;
        blocks.push({ heading: true, text: [
          "ثبت " + toPersianDigits(doc.registrationNumber), doc.documentType?.name || "سند پزشکی",
          parts, formatJalaliDate(doc.documentDate), STATUS_META[doc.status]?.label,
        ].filter(Boolean).join("  •  ") });
        blocks.push({ heading: false, text: [
          doc.doctor?.name, doc.medicalCenter?.name, toPersianDigits(attachments) + " پیوست",
          doc.hasCd && "CD", doc.hasFilm && "کلیشه", doc.hasPrintedReport && "گزارش چاپی",
        ].filter(Boolean).join("  •  ") });
        if (doc.description) blocks.push({ heading: false, text: doc.description });
        if (includeTextInPrint && doc.extractedText) blocks.push({ heading: false, text: doc.extractedText });
      }
    }
    return blocks;
  }

  return (
    <div className="space-y-5 min-w-0 [overflow-wrap:anywhere]">
      {/* Interactive Report Controls (hidden in print) */}
      <div className="no-print rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
        {/* Grouping Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex max-w-full items-center gap-1.5 overflow-x-auto pb-1">
            {GROUP_OPTIONS.map((opt) => {
              const active = groupBy === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setGroupBy(opt.value)}
                  className={`min-h-11 px-3.5 py-2 rounded-xl border text-xs font-bold whitespace-nowrap shrink-0 transition ${
                    active
                      ? "bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600 shadow-sm"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  {opt.label}
                  {opt.value === "selected" && selectedIds.length > 0 && (
                    <span className="mr-1.5 px-1.5 py-0.5 rounded-md bg-emerald-500 text-white text-[10px]">
                      {toPersianDigits(selectedIds.length)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onOpenPresentation(
                  selectedIds.length > 0 ? selectedIds : allReportDocIds
                )
              }
              disabled={
                selectedIds.length === 0 && allReportDocIds.length === 0
              }
              className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold transition shadow-sm"
            >
              <Presentation className="w-4 h-4" />
              {selectedIds.length > 0
                ? `ارائه اسناد انتخاب‌شده (${toPersianDigits(selectedIds.length)})`
                : "ارائه این گزارش به پزشک"}
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              disabled={total === 0 || loading || !!error}
              className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-bold transition"
            >
              <Printer className="w-4 h-4" />
              چاپ
            </button>
            <ReportPdfButton roles={["ADMIN"]} title="گزارش خلاصه اسناد پزشکی" file="care-medical-documents.pdf"
              disabled={loading || !!error || total === 0} blocks={pdfBlocks} />
          </div>
        </div>

        {/* Filters Row (when not in selected-only mode) */}
        {groupBy !== "selected" && (
          <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl overflow-x-auto scrollbar-none">
                {(
                  [
                    { id: "today", label: "امروز" },
                    { id: "7d", label: "۷ روز اخیر" },
                    { id: "30d", label: "۳۰ روز اخیر" },
                    { id: "all", label: "کل اسناد" },
                    { id: "custom", label: "بازه دلخواه" },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyDatePreset(p.id)}
                    className={`shrink-0 min-h-9 px-3 rounded-lg text-xs font-bold transition ${
                      datePreset === p.id
                        ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs font-black"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  applyDatePreset("today");
                  setTypeId("");
                  setDoctorId("");
                  setCenterId("");
                  setStatus("");
                }}
                className="min-h-9 px-3 rounded-lg text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition"
              >
                بازنشانی به امروز
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <JalaliDatePicker
                value={docDateFrom}
                onChange={(v) => {
                  setDatePreset("custom");
                  setDocDateFrom(v);
                }}
                ariaLabel="از تاریخ سند"
                placeholder="از تاریخ سند..."
              />
              <JalaliDatePicker
                value={docDateTo}
                onChange={(v) => {
                  setDatePreset("custom");
                  setDocDateTo(v);
                }}
                ariaLabel="تا تاریخ سند"
                placeholder="تا تاریخ سند..."
              />
            <select
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              aria-label="فیلتر نوع سند"
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
            >
              <option value="">همه انواع سند</option>
              {references.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
              aria-label="فیلتر پزشک"
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
            >
              <option value="">همه پزشکان</option>
              {references.doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <select
              value={centerId}
              onChange={(e) => setCenterId(e.target.value)}
              aria-label="فیلتر مرکز"
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
            >
              <option value="">همه مراکز درمانی</option>
              {references.centers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={status}
              onChange={(e) =>
                setStatus(e.target.value as "" | DocumentStatus)
              }
              aria-label="فیلتر وضعیت"
              className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
            >
              <option value="">همه وضعیت‌ها</option>
              <option value="CURRENT">جاری</option>
              <option value="DOCTOR">نزد پزشک</option>
              <option value="ARCHIVED">آرشیو</option>
            </select>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <label className="inline-flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeTextInPrint}
              onChange={(e) => setIncludeTextInPrint(e.target.checked)}
              className="w-4 h-4 accent-emerald-600"
            />
            نمایش متن گزارش / ترجمه در چاپ و PDF
          </label>

          {allReportDocIds.length > 0 && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onSelectMany(allReportDocIds)}
                className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                انتخاب همه ({toPersianDigits(allReportDocIds.length)})
              </button>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={onClearSelection}
                  className="font-bold text-rose-600 dark:text-rose-400 hover:underline"
                >
                  پاک کردن انتخاب ({toPersianDigits(selectedIds.length)})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Printable Report Surface */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-sm space-y-6 print:border-0 print:shadow-none print:p-0">
        {/* Report Header (Visible on Screen & Print) */}
        <div className="border-b-2 border-slate-200 dark:border-slate-700 pb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-900 dark:text-slate-100">
              گزارش خلاصه اسناد پزشکی — {activeGroupLabel}
            </h2>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">
              سامانه مراقبت در منزل • تعداد کل اسناد:{" "}
              <strong>{toPersianDigits(total)}</strong> سند
              {groupBy !== "selected" && (docDateFrom || docDateTo) && (
                <span>
                  {" "}
                  • بازه:{" "}
                  {docDateFrom ? isoToJalali(docDateFrom) : "ابتدا"} تا{" "}
                  {docDateTo ? isoToJalali(docDateTo) : "اکنون"}
                </span>
              )}
            </p>
          </div>
          {generatedAt && (
            <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
              تاریخ تهیه گزارش: {formatJalaliDateTime(generatedAt)}
            </div>
          )}
        </div>

        {/* Body */}
        {loading ? (
          <div className="space-y-3 animate-pulse">
            <div className="h-8 w-48 rounded-lg bg-slate-200 dark:bg-slate-800" />
            <div className="h-32 rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-6 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
            <p className="text-sm font-bold text-rose-700 dark:text-rose-300">
              {error}
            </p>
            <button
              type="button"
              onClick={fetchReport}
              className="no-print min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-rose-600 text-white text-xs font-bold"
            >
              <RefreshCw className="w-4 h-4" />
              تلاش مجدد
            </button>
          </div>
        ) : groups.length === 0 ? (
          <div className="py-10 text-center space-y-2 text-slate-500 dark:text-slate-400">
            <Layers className="w-9 h-9 mx-auto opacity-40" />
            <p className="text-sm font-bold">
              {groupBy === "selected"
                ? "هنوز سندی برای مجموعه انتخاب نشده است. از فهرست اسناد، تیک اسناد مورد نظر را بزنید."
                : "سندی برای این گزارش یافت نشد."}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {groups.map((group) => (
              <section key={group.key} className="space-y-3">
                <div className="flex items-center justify-between gap-2 bg-slate-100 dark:bg-slate-800/80 px-3.5 py-2 rounded-xl">
                  <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                    {group.label}
                  </h3>
                  <span className="text-xs font-black text-emerald-700 dark:text-emerald-400">
                    {toPersianDigits(group.count)} سند
                  </span>
                </div>

                <div className="space-y-2.5">
                  {group.documents.map((doc) => {
                    const parts = extractBodyParts(doc);
                    const selected = selectedIds.includes(doc.id);
                    const attCount =
                      doc.attachmentCount ??
                      doc._count?.attachments ??
                      doc.attachments?.length ??
                      0;
                    const statusMeta =
                      STATUS_META[doc.status] ?? STATUS_META.CURRENT;
                    return (
                      <div
                        key={`${group.key}-${doc.id}`}
                        className="break-inside-avoid rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 bg-white dark:bg-slate-900/50"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onToggleSelect(doc.id)}
                              aria-label={`انتخاب ${doc.registrationNumber}`}
                              className="no-print min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              {selected ? (
                                <CheckSquare className="w-4 h-4" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-400" />
                              )}
                            </button>

                            <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-black">
                              {toPersianDigits(doc.registrationNumber)}
                            </span>

                            <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                              {doc.documentType?.name || "سند پزشکی"}
                            </span>

                            {parts.length > 0 && (
                              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                                ({parts.map((p) => p.name).join("، ")})
                              </span>
                            )}

                            <span
                              className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${statusMeta.badgeClass}`}
                            >
                              {statusMeta.label}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 dark:text-slate-300">
                              <Calendar className="w-3.5 h-3.5" />
                              {formatJalaliDate(doc.documentDate)}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenDetail(doc.id)}
                              className="no-print min-h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              جزئیات
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                          {doc.doctor && (
                            <span className="inline-flex items-center gap-1 font-bold">
                              <Stethoscope className="w-3.5 h-3.5 text-slate-400" />
                              {doc.doctor.name}
                            </span>
                          )}
                          {doc.medicalCenter && (
                            <span className="inline-flex items-center gap-1">
                              <Building2 className="w-3.5 h-3.5 text-slate-400" />
                              {doc.medicalCenter.name}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <FileText className="w-3.5 h-3.5 text-slate-400" />
                            {toPersianDigits(attCount)} پیوست
                          </span>
                          {doc.hasCd && (
                            <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 font-bold">
                              <Disc3 className="w-3.5 h-3.5" />
                              CD
                            </span>
                          )}
                          {doc.hasFilm && (
                            <span className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400 font-bold">
                              <Film className="w-3.5 h-3.5" />
                              کلیشه
                            </span>
                          )}
                          {doc.hasPrintedReport && (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-bold">
                              <Printer className="w-3.5 h-3.5" />
                              گزارش چاپی
                            </span>
                          )}
                        </div>

                        {doc.description && (
                          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                            {doc.description}
                          </p>
                        )}

                        {includeTextInPrint && doc.extractedText && (
                          <div
                            dir="auto"
                            className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 p-2.5 text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed"
                          >
                            {doc.extractedText}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
