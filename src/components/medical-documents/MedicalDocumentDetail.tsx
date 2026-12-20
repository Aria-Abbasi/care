"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  Disc3,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Film,
  History,
  Lock,
  MapPin,
  Maximize2,
  Pin,
  Presentation,
  Printer,
  RotateCcw,
  RotateCw,
  Stethoscope,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  formatJalaliDate,
  formatJalaliDateTime,
  toPersianDigits,
} from "@/lib/jalali";
import dynamic from "next/dynamic";
const PdfViewer = dynamic(() => import("./PdfViewer"), { ssr: false });
import {
  attachmentFileUrl,
  DocumentStatus,
  extractBodyParts,
  formatBytesFa,
  HISTORY_ACTION_LABELS,
  isImageAttachment,
  isPdfAttachment,
  isSafeHttpUrl,
  MedicalDocAttachment,
  MedicalDocItem,
  STATUS_META,
} from "./types";

interface MedicalDocumentDetailProps {
  documentId: string;
  isAdmin: boolean;
  onClose: () => void;
  onEdit: (doc: MedicalDocItem) => void;
  onOpenPresentation: (ids: string[]) => void;
  onMutated: () => void;
  onNotify: (msg: string, tone?: "success" | "error") => void;
}

export default function MedicalDocumentDetail({
  documentId,
  isAdmin,
  onClose,
  onEdit,
  onOpenPresentation,
  onMutated,
  onNotify,
}: MedicalDocumentDetailProps) {
  const [doc, setDoc] = useState<MedicalDocItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeAttId, setActiveAttId] = useState<string | null>(null);

  // Image viewer state
  const [imgZoom, setImgZoom] = useState(1);
  const [imgRotate, setImgRotate] = useState(0);
  const [imgPan, setImgPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [fullscreenImg, setFullscreenImg] = useState(false);

  // Copy feedback
  const [copiedText, setCopiedText] = useState(false);

  // Admin status/delete inline panels
  const [statusBusy, setStatusBusy] = useState(false);
  const [showDeleteBox, setShowDeleteBox] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(documentId)}`
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "دریافت جزئیات سند با خطا مواجه شد.");
      }
      const loaded = data.document as MedicalDocItem;
      setDoc(loaded);
      const sortedAtts = [...(loaded.attachments ?? [])].sort(
        (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
      );
      setActiveAttId((prev) =>
        prev && sortedAtts.some((a) => a.id === prev)
          ? prev
          : sortedAtts[0]?.id ?? null
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "خطا در بارگذاری جزئیات سند"
      );
    } finally {
      setLoading(false);
    }
  }, [documentId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  // Escape key closes fullscreen first, then detail modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (fullscreenImg) {
        setFullscreenImg(false);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreenImg, onClose]);

  // Reset image transform on attachment change
  useEffect(() => {
    setImgZoom(1);
    setImgRotate(0);
    setImgPan({ x: 0, y: 0 });
  }, [activeAttId]);

  async function handleStatusChange(nextStatus: DocumentStatus) {
    if (!doc || doc.status === nextStatus) return;
    setStatusBusy(true);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(doc.id)}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "تغییر وضعیت ناموفق بود.");
      onNotify(
        `وضعیت سند به «${STATUS_META[nextStatus].label}» تغییر یافت.`,
        "success"
      );
      onMutated();
      await loadDetail();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در تغییر وضعیت",
        "error"
      );
    } finally {
      setStatusBusy(false);
    }
  }

  async function handleSoftDelete() {
    if (!doc || !deleteReason.trim()) return;
    setDeleting(true);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(doc.id)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: deleteReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "حذف سند ناموفق بود.");
      onNotify("سند به زباله‌دان منتقل شد.", "success");
      onMutated();
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "خطا در حذف سند", "error");
    } finally {
      setDeleting(false);
    }
  }

  async function handleRestore() {
    if (!doc) return;
    setStatusBusy(true);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(doc.id)}/restore`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "بازیابی سند ناموفق بود.");
      onNotify("سند بازیابی شد.", "success");
      onMutated();
      await loadDetail();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در بازیابی سند",
        "error"
      );
    } finally {
      setStatusBusy(false);
    }
  }

  async function copyExtractedText() {
    if (!doc?.extractedText) return;
    try {
      await navigator.clipboard.writeText(doc.extractedText);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
    } catch {
      onNotify("کپی متن در حافظه ممکن نشد.", "error");
    }
  }

  const attachments: MedicalDocAttachment[] = [...(doc?.attachments ?? [])].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  const activeAtt = attachments.find((a) => a.id === activeAttId) ?? attachments[0] ?? null;
  const bodyParts = extractBodyParts(doc);
  const statusMeta = doc ? STATUS_META[doc.status] ?? STATUS_META.CURRENT : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center items-start sm:items-center bg-slate-950/65 p-0 sm:p-4 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="جزئیات سند پزشکی"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl min-h-screen sm:min-h-0 sm:max-h-[92vh] sm:rounded-3xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
        {/* Sticky Header */}
        <div className="sticky top-0 z-20 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {doc ? (
              <>
                <span className="px-2.5 py-1 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-black">
                  {toPersianDigits(doc.registrationNumber)}
                </span>
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 truncate">
                  {doc.documentType?.name || "سند پزشکی"}
                </h2>
                {statusMeta && (
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${statusMeta.badgeClass}`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`}
                    />
                    {statusMeta.label}
                  </span>
                )}
                {doc.isPinned && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                    <Pin className="w-3 h-3 fill-current" />
                    مهم
                  </span>
                )}
              </>
            ) : (
              <span className="text-sm font-black text-slate-700 dark:text-slate-200">
                جزئیات سند پزشکی
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {doc && (
              <button
                type="button"
                onClick={() => onOpenPresentation([doc.id])}
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-sm"
              >
                <Presentation className="w-4 h-4" />
                <span className="hidden sm:inline">حالت نمایش برای پزشک</span>
                <span className="sm:hidden">نمایش پزشک</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="بستن جزئیات"
              className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {loading ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-24 rounded-2xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-72 rounded-2xl bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : error || !doc ? (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-6 text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
              <p className="text-sm font-bold text-rose-700 dark:text-rose-300">
                {error || "سند یافت نشد."}
              </p>
            </div>
          ) : (
            <>
              {/* ADMIN-ONLY Control Strip */}
              {isAdmin && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">
                      تغییر سریع وضعیت:
                    </span>
                    {(["CURRENT", "DOCTOR", "ARCHIVED"] as DocumentStatus[]).map(
                      (st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={statusBusy}
                          onClick={() => handleStatusChange(st)}
                          className={`min-h-10 px-3 rounded-xl border text-xs font-bold transition ${
                            doc.status === st
                              ? STATUS_META[st].activeButtonClass
                              : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                          }`}
                        >
                          {STATUS_META[st].label}
                        </button>
                      )
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onEdit(doc)}
                      className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100"
                    >
                      <Edit3 className="w-4 h-4" />
                      ویرایش
                    </button>

                    {doc.status === "ARCHIVED" || doc.deletedAt ? (
                      <button
                        type="button"
                        onClick={handleRestore}
                        disabled={statusBusy}
                        className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold"
                      >
                        <RotateCcw className="w-4 h-4" />
                        بازیابی
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleStatusChange("ARCHIVED")}
                        disabled={statusBusy}
                        className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
                      >
                        <Archive className="w-4 h-4" />
                        آرشیو
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteBox((v) => !v);
                        setDeleteReason("");
                      }}
                      className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-bold"
                    >
                      <Trash2 className="w-4 h-4" />
                      حذف
                    </button>
                  </div>

                  {showDeleteBox && (
                    <div className="w-full pt-3 border-t border-rose-100 dark:border-rose-900/60 space-y-2">
                      <label className="block text-xs font-black text-rose-700 dark:text-rose-300">
                        دلیل انتقال به زباله‌دان (الزامی):
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={deleteReason}
                          onChange={(e) => setDeleteReason(e.target.value)}
                          placeholder="مثلاً: ثبت اشتباه یا تکراری..."
                          className="flex-1 min-h-11 px-3 rounded-xl border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleSoftDelete}
                          disabled={!deleteReason.trim() || deleting}
                          className="min-h-11 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
                        >
                          {deleting ? "در حال حذف..." : "تأیید حذف نرم"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Metadata Grid */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" />
                    تاریخ سند
                  </div>
                  <div className="font-black text-slate-900 dark:text-slate-100">
                    {formatJalaliDate(doc.documentDate)}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
                    <Stethoscope className="w-3.5 h-3.5" />
                    پزشک تجویزکننده
                  </div>
                  <div className="font-black text-slate-900 dark:text-slate-100">
                    {doc.doctor
                      ? `${doc.doctor.name}${
                          doc.doctor.specialty ? ` (${doc.doctor.specialty})` : ""
                        }`
                      : "—"}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5" />
                    مرکز درمانی
                  </div>
                  <div className="font-black text-slate-900 dark:text-slate-100">
                    {doc.medicalCenter
                      ? `${doc.medicalCenter.name}${
                          doc.medicalCenter.city ? ` (${doc.medicalCenter.city})` : ""
                        }`
                      : "—"}
                  </div>
                </div>

                {bodyParts.length > 0 && (
                  <div className="space-y-1 sm:col-span-2 lg:col-span-3">
                    <div className="text-[11px] font-bold text-slate-400">
                      اندام‌ها / نواحی بدن
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {bodyParts.map((bp) => (
                        <span
                          key={bp.id}
                          className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-800 dark:text-emerald-200"
                        >
                          {bp.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {doc.physicalLocation && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5" />
                      محل نگهداری فیزیکی
                    </div>
                    <div className="font-bold text-slate-800 dark:text-slate-200">
                      {doc.physicalLocation}
                    </div>
                  </div>
                )}

                {doc.deliveredToDoctorAt && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-slate-400">
                      تاریخ تحویل به پزشک
                    </div>
                    <div className="font-bold text-slate-800 dark:text-slate-200">
                      {formatJalaliDate(doc.deliveredToDoctorAt)}
                    </div>
                  </div>
                )}

                {doc.returnedFromDoctorAt && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-slate-400">
                      تاریخ بازگشت از پزشک
                    </div>
                    <div className="font-bold text-slate-800 dark:text-slate-200">
                      {formatJalaliDate(doc.returnedFromDoctorAt)}
                    </div>
                  </div>
                )}

                {/* Physical Materials */}
                {(doc.hasCd ||
                  doc.hasFilm ||
                  doc.hasPrintedReport ||
                  doc.physicalMaterialsNote) && (
                  <div className="space-y-1.5 sm:col-span-2 lg:col-span-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="text-[11px] font-bold text-slate-400">
                      مدارک فیزیکی همراه
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {doc.hasCd && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-xs font-bold text-sky-700 dark:text-sky-300">
                          <Disc3 className="w-3.5 h-3.5" />
                          CD / DVD
                        </span>
                      )}
                      {doc.hasFilm && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          <Film className="w-3.5 h-3.5" />
                          کلیشه
                        </span>
                      )}
                      {doc.hasPrintedReport && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                          <Printer className="w-3.5 h-3.5" />
                          گزارش چاپی
                        </span>
                      )}
                      {doc.physicalMaterialsNote && (
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          {doc.physicalMaterialsNote}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Safe External URL */}
                {isSafeHttpUrl(doc.externalUrl) && (
                  <div className="sm:col-span-2 lg:col-span-3 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-bold text-slate-400">
                      لینک خارجی (آزمایشگاه / تصویربرداری):
                    </span>
                    <a
                      href={doc.externalUrl!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-10 inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-xs font-bold hover:bg-sky-100 dark:hover:bg-sky-900/50 transition"
                    >
                      <ExternalLink className="w-4 h-4" />
                      باز کردن لینک در پنجره جدید
                    </a>
                  </div>
                )}
              </div>

              {/* Description & Extracted Text */}
              {(doc.description || doc.extractedText) && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
                  {doc.description && (
                    <div className="space-y-1">
                      <div className="text-xs font-black text-slate-500 dark:text-slate-400">
                        توضیحات کوتاه
                      </div>
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                        {doc.description}
                      </p>
                    </div>
                  )}

                  {doc.extractedText && (
                    <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-slate-700 dark:text-slate-200">
                          متن گزارش / ترجمه
                        </span>
                        <button
                          type="button"
                          onClick={copyExtractedText}
                          className="min-h-9 inline-flex items-center gap-1.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                        >
                          {copiedText ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              کپی شد
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              کپی متن
                            </>
                          )}
                        </button>
                      </div>
                      <div
                        dir="auto"
                        className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 text-sm text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-loose select-text"
                      >
                        {doc.extractedText}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Private Internal Notes — STRICTLY ADMIN ONLY */}
              {isAdmin && doc.internalNotes && (
                <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-black text-amber-900 dark:text-amber-200">
                    <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    یادداشت محرمانه داخلی (فقط قابل مشاهده برای مدیر)
                  </div>
                  <p className="text-xs font-medium text-amber-950 dark:text-amber-100 whitespace-pre-wrap leading-relaxed">
                    {doc.internalNotes}
                  </p>
                </div>
              )}

              {/* Attachments Gallery & Inline Viewer */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                    پیوست‌های سند ({toPersianDigits(attachments.length)})
                  </h3>
                  {activeAtt && (
                    <a
                      href={attachmentFileUrl(activeAtt.id, { download: true })}
                      download={activeAtt.originalName}
                      className="min-h-10 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                    >
                      <Download className="w-4 h-4" />
                      دانلود فایل اصلی ({formatBytesFa(activeAtt.sizeBytes)})
                    </a>
                  )}
                </div>

                {attachments.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center text-xs font-bold text-slate-400">
                    پیوستی برای این سند ثبت نشده است.
                  </div>
                ) : (
                  <>
                    {/* Attachment Strip */}
                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                      {attachments.map((att, idx) => {
                        const isActive = activeAtt?.id === att.id;
                        const isPdf = isPdfAttachment(att);
                        return (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() => setActiveAttId(att.id)}
                            className={`min-h-14 p-2 rounded-xl border flex items-center gap-2.5 shrink-0 max-w-[230px] text-right transition ${
                              isActive
                                ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/50 ring-2 ring-emerald-500/20"
                                : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
                            }`}
                          >
                            {isImageAttachment(att) ? (
                              <img
                                src={attachmentFileUrl(att.id, { thumb: true })}
                                alt={att.originalName}
                                className="w-10 h-10 rounded-lg object-cover shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-lg bg-rose-100 dark:bg-rose-950/70 text-rose-600 dark:text-rose-400 flex flex-col items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                                {isPdf && att.pageCount ? (
                                  <span className="text-[9px] font-black">
                                    {toPersianDigits(att.pageCount)} ص
                                  </span>
                                ) : null}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                {att.caption || `پیوست ${toPersianDigits(idx + 1)}`}
                              </div>
                              <div className="text-[10px] font-medium text-slate-500 truncate">
                                {att.originalName}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Active Attachment Viewer */}
                    {activeAtt && (
                      <div className="space-y-2">
                        {activeAtt.caption && (
                          <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
                            توضیح پیوست: {activeAtt.caption}
                          </div>
                        )}

                        {isPdfAttachment(activeAtt) ? (
                          <PdfViewer
                            url={attachmentFileUrl(activeAtt.id)}
                            downloadUrl={attachmentFileUrl(activeAtt.id, {
                              download: true,
                            })}
                            fileName={activeAtt.originalName}
                          />
                        ) : (
                          /* Interactive Image Viewer with Zoom / Pan / Rotate / Fullscreen */
                          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 overflow-hidden">
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setImgZoom((z) => Math.max(0.5, z - 0.25))
                                  }
                                  className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                                  aria-label="کوچک‌نمایی"
                                >
                                  <ZoomOut className="w-4 h-4" />
                                </button>
                                <span className="text-xs font-black min-w-[46px] text-center">
                                  {toPersianDigits(Math.round(imgZoom * 100))}٪
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setImgZoom((z) => Math.min(3.5, z + 0.25))
                                  }
                                  className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                                  aria-label="بزرگ‌نمایی"
                                >
                                  <ZoomIn className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setImgRotate((r) => (r + 90) % 360)
                                  }
                                  className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                                  aria-label="چرخش ۹۰ درجه"
                                >
                                  <RotateCw className="w-4 h-4" />
                                </button>
                                {(imgZoom !== 1 ||
                                  imgRotate !== 0 ||
                                  imgPan.x !== 0 ||
                                  imgPan.y !== 0) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setImgZoom(1);
                                      setImgRotate(0);
                                      setImgPan({ x: 0, y: 0 });
                                    }}
                                    className="min-h-10 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300"
                                  >
                                    بازنشانی
                                  </button>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setFullscreenImg(true)}
                                className="min-h-10 inline-flex items-center gap-1.5 px-3 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-bold"
                              >
                                <Maximize2 className="w-4 h-4" />
                                تمام‌صفحه
                              </button>
                            </div>

                            <div
                              className={`relative h-[420px] sm:h-[520px] overflow-hidden flex items-center justify-center select-none ${
                                imgZoom > 1 ? "cursor-grab active:cursor-grabbing" : ""
                              }`}
                              onPointerDown={(e) => {
                                if (imgZoom <= 1) return;
                                setDragging(true);
                                setDragStart({
                                  x: e.clientX - imgPan.x,
                                  y: e.clientY - imgPan.y,
                                });
                              }}
                              onPointerMove={(e) => {
                                if (!dragging) return;
                                setImgPan({
                                  x: e.clientX - dragStart.x,
                                  y: e.clientY - dragStart.y,
                                });
                              }}
                              onPointerUp={() => setDragging(false)}
                              onPointerLeave={() => setDragging(false)}
                            >
                              <img
                                src={attachmentFileUrl(activeAtt.id)}
                                alt={activeAtt.originalName}
                                draggable={false}
                                style={{
                                  transform: `translate(${imgPan.x}px, ${imgPan.y}px) scale(${imgZoom}) rotate(${imgRotate}deg)`,
                                }}
                                className="max-h-full max-w-full object-contain transition-transform duration-75"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Audit History Timeline */}
              {doc.history && doc.history.length > 0 && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-black text-slate-900 dark:text-slate-100">
                    <History className="w-4 h-4 text-emerald-600" />
                    تاریخچه تغییرات سند ({toPersianDigits(doc.history.length)})
                  </div>
                  <ol className="space-y-2.5 border-r-2 border-slate-200 dark:border-slate-700 pr-4">
                    {doc.history.map((item) => (
                      <li key={item.id} className="relative text-xs space-y-0.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 absolute -right-[21px] top-1.5 ring-4 ring-white dark:ring-slate-900" />
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-black text-slate-900 dark:text-slate-100">
                            {HISTORY_ACTION_LABELS[item.action] || item.action}
                          </span>
                          {item.fromStatus && item.toStatus && (
                            <span className="text-[11px] font-bold text-slate-500">
                              (
                              {STATUS_META[item.fromStatus as DocumentStatus]
                                ?.label || item.fromStatus}{" "}
                              ←{" "}
                              {STATUS_META[item.toStatus as DocumentStatus]
                                ?.label || item.toStatus}
                              )
                            </span>
                          )}
                        </div>
                        {item.reason && (
                          <div className="text-slate-600 dark:text-slate-300">
                            توضیح: {item.reason}
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-[11px] text-slate-400">
                          <Clock className="w-3 h-3" />
                          <span>{formatJalaliDateTime(item.createdAt)}</span>
                          {item.actor?.fullName && (
                            <span>• توسط {item.actor.fullName}</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {/* Footer audit stamp */}
              <div className="text-[11px] font-medium text-slate-400 flex flex-wrap items-center justify-between gap-2 px-1">
                <span>
                  تاریخ ثبت: {formatJalaliDateTime(doc.createdAt)}
                  {doc.createdBy?.fullName ? ` (${doc.createdBy.fullName})` : ""}
                </span>
                <span>آخرین ویرایش: {formatJalaliDateTime(doc.updatedAt)}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Fullscreen Image Lightbox */}
      {fullscreenImg && activeAtt && isImageAttachment(activeAtt) && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/95 flex flex-col"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFullscreenImg(false);
          }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 text-white">
            <span className="text-xs font-bold truncate">
              {activeAtt.caption || activeAtt.originalName}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setImgZoom((z) => Math.max(0.5, z - 0.25))}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700"
                aria-label="کوچک‌نمایی"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-black min-w-[44px] text-center">
                {toPersianDigits(Math.round(imgZoom * 100))}٪
              </span>
              <button
                type="button"
                onClick={() => setImgZoom((z) => Math.min(4, z + 0.25))}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700"
                aria-label="بزرگ‌نمایی"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setImgRotate((r) => (r + 90) % 360)}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700"
                aria-label="چرخش"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setFullscreenImg(false)}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl bg-rose-600 hover:bg-rose-700"
                aria-label="بستن تمام‌صفحه"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto flex items-center justify-center p-4">
            <img
              src={attachmentFileUrl(activeAtt.id)}
              alt={activeAtt.originalName}
              style={{
                transform: `scale(${imgZoom}) rotate(${imgRotate}deg)`,
              }}
              className="max-h-full max-w-full object-contain transition-transform"
            />
          </div>
        </div>
      )}
    </div>
  );
}
