"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Download,
  ExternalLink,
  FileText,
  Film,
  Moon,
  Printer,
  RotateCw,
  Stethoscope,
  Sun,
  Type,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { formatJalaliDate, toPersianDigits } from "@/lib/jalali";
import dynamic from "next/dynamic";
const PdfViewer = dynamic(() => import("./PdfViewer"), { ssr: false });
import {
  attachmentFileUrl,
  extractBodyParts,
  isImageAttachment,
  isPdfAttachment,
  isSafeHttpUrl,
  MedicalDocAttachment,
  MedicalDocItem,
} from "./types";

interface DoctorPresentationModeProps {
  documentIds: string[];
  onClose: () => void;
}

export default function DoctorPresentationMode({
  documentIds,
  onClose,
}: DoctorPresentationModeProps) {
  const [docs, setDocs] = useState<MedicalDocItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeDocIndex, setActiveDocIndex] = useState(0);
  const [activeAttId, setActiveAttId] = useState<string | null>(null);

  // Clinical high-contrast viewing controls
  const [darkClinical, setDarkClinical] = useState(true);
  const [textScale, setTextScale] = useState<"sm" | "base" | "lg" | "xl">("base");
  const [imgZoom, setImgZoom] = useState(1);
  const [imgRotate, setImgRotate] = useState(0);
  const [imgPan, setImgPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  // Fetch clean presentation documents (strictly ignoring any internalNotes)
  useEffect(() => {
    let cancelled = false;
    async function loadAll() {
      setLoading(true);
      setError(null);
      try {
        const uniqueIds = Array.from(new Set(documentIds)).filter(Boolean);
        if (uniqueIds.length === 0) {
          setDocs([]);
          setLoading(false);
          return;
        }

        // Prefer presentation report endpoint; fallback to individual GET if needed
        let loadedDocs: MedicalDocItem[] = [];
        try {
          const qs = new URLSearchParams({
            groupBy: "chronological",
            ids: uniqueIds.join(","),
            presentation: "1",
          });
          const repRes = await fetch(
            `/api/medical-documents/reports?${qs.toString()}`
          );
          if (repRes.ok) {
            const repData = await repRes.json();
            if (Array.isArray(repData.groups)) {
              const flattened: MedicalDocItem[] = [];
              for (const g of repData.groups) {
                if (Array.isArray(g.documents)) {
                  flattened.push(...g.documents);
                }
              }
              loadedDocs = flattened;
            }
          }
        } catch {
          // fallback below
        }

        // If report didn't return full attachments/extractedText or missed docs, fetch each doc directly
        const needsIndividualFetch =
          loadedDocs.length === 0 ||
          loadedDocs.some((d) => !Array.isArray(d.attachments));

        if (needsIndividualFetch) {
          const results = await Promise.all(
            uniqueIds.map(async (id) => {
              const res = await fetch(
                `/api/medical-documents/${encodeURIComponent(id)}`
              );
              if (!res.ok) return null;
              const data = await res.json();
              return (data.document as MedicalDocItem) ?? null;
            })
          );
          loadedDocs = results.filter((d): d is MedicalDocItem => Boolean(d));
        }

        if (cancelled) return;

        // Strip internalNotes defensively in client memory as well
        const sanitized = loadedDocs.map((d) => {
          const { internalNotes: _omit, ...rest } = d;
          void _omit;
          return rest as MedicalDocItem;
        });

        setDocs(sanitized);
        setActiveDocIndex(0);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "خطا در بارگذاری اسناد برای حالت نمایش پزشک"
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadAll();
    return () => {
      cancelled = true;
    };
  }, [documentIds]);

  const activeDoc = docs[activeDocIndex] ?? null;
  const activeAttachments: MedicalDocAttachment[] = [
    ...(activeDoc?.attachments ?? []),
  ].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  useEffect(() => {
    setActiveAttId(activeAttachments[0]?.id ?? null);
    setImgZoom(1);
    setImgRotate(0);
    setImgPan({ x: 0, y: 0 });
  }, [activeDoc?.id]);

  useEffect(() => {
    setImgZoom(1);
    setImgRotate(0);
    setImgPan({ x: 0, y: 0 });
  }, [activeAttId]);

  // Escape exits presentation mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const activeAtt =
    activeAttachments.find((a) => a.id === activeAttId) ??
    activeAttachments[0] ??
    null;
  const bodyParts = extractBodyParts(activeDoc);

  const rootSurface = darkClinical
    ? "bg-slate-950 text-slate-100"
    : "bg-white text-slate-900";
  const barSurface = darkClinical
    ? "bg-slate-900 border-slate-800"
    : "bg-slate-50 border-slate-200";
  const panelSurface = darkClinical
    ? "bg-slate-900/90 border-slate-800"
    : "bg-slate-50 border-slate-200";

  const textSizeClass =
    textScale === "sm"
      ? "text-sm"
      : textScale === "base"
        ? "text-base"
        : textScale === "lg"
          ? "text-lg"
          : "text-xl";

  return (
    <div
      className={`fixed inset-0 z-[75] flex flex-col overflow-hidden ${rootSurface}`}
      role="dialog"
      aria-modal="true"
      aria-label="حالت نمایش برای پزشک"
    >
      {/* Clean Clinical Top Bar — ZERO admin controls */}
      <header
        className={`no-print border-b px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0 ${barSurface}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
            <Stethoscope className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-black truncate">
              حالت نمایش برای پزشک
            </div>
            {docs.length > 0 && (
              <div className="text-[11px] font-bold opacity-75">
                سند {toPersianDigits(activeDocIndex + 1)} از{" "}
                {toPersianDigits(docs.length)}
              </div>
            )}
          </div>
        </div>

        {/* Document Prev/Next when multiple */}
        {docs.length > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveDocIndex((i) => Math.max(0, i - 1))}
              disabled={activeDocIndex <= 0}
              className={`min-h-11 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1 disabled:opacity-40 ${
                darkClinical
                  ? "border-slate-700 bg-slate-800 hover:bg-slate-700"
                  : "border-slate-300 bg-white hover:bg-slate-100"
              }`}
            >
              <ChevronRight className="w-4 h-4" />
              سند قبلی
            </button>
            <button
              type="button"
              onClick={() =>
                setActiveDocIndex((i) => Math.min(docs.length - 1, i + 1))
              }
              disabled={activeDocIndex >= docs.length - 1}
              className={`min-h-11 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1 disabled:opacity-40 ${
                darkClinical
                  ? "border-slate-700 bg-slate-800 hover:bg-slate-700"
                  : "border-slate-300 bg-white hover:bg-slate-100"
              }`}
            >
              سند بعدی
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Theme & Exit Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDarkClinical((d) => !d)}
            className={`min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl border text-xs font-bold ${
              darkClinical
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-amber-300"
                : "border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
            }`}
            title="تغییر کنتراست زمینه"
          >
            {darkClinical ? (
              <>
                <Sun className="w-4 h-4" />
                <span className="hidden sm:inline">زمینه روشن</span>
              </>
            ) : (
              <>
                <Moon className="w-4 h-4" />
                <span className="hidden sm:inline">زمینه تیره</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className={`min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl border text-xs font-bold ${
              darkClinical
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700"
                : "border-slate-300 bg-white hover:bg-slate-100"
            }`}
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">چاپ</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black transition"
          >
            <X className="w-4 h-4" />
            خروج
          </button>
        </div>
      </header>

      {/* Main Presentation Stage */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Document Switcher Sidebar / Strip (when multiple docs) */}
        {docs.length > 1 && (
          <aside
            className={`no-print lg:w-64 xl:w-72 border-b lg:border-b-0 lg:border-l shrink-0 overflow-x-auto lg:overflow-y-auto p-2.5 flex lg:flex-col gap-2 ${barSurface}`}
          >
            {docs.map((doc, idx) => {
              const active = idx === activeDocIndex;
              const parts = extractBodyParts(doc);
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => setActiveDocIndex(idx)}
                  className={`min-w-[200px] lg:min-w-0 w-full text-right p-3 rounded-xl border transition shrink-0 space-y-1 ${
                    active
                      ? "bg-emerald-600 text-white border-emerald-500 shadow-md"
                      : darkClinical
                        ? "bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-800"
                        : "bg-white border-slate-200 text-slate-800 hover:bg-slate-100"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-bold opacity-85">
                    <span>{formatJalaliDate(doc.documentDate)}</span>
                    <span>{toPersianDigits(doc.registrationNumber)}</span>
                  </div>
                  <div className="text-xs font-black truncate">
                    {doc.documentType?.name || "سند پزشکی"}
                  </div>
                  {parts.length > 0 && (
                    <div className="text-[11px] opacity-80 truncate">
                      {parts.map((p) => p.name).join("، ")}
                    </div>
                  )}
                </button>
              );
            })}
          </aside>
        )}

        {/* Active Document Stage */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5">
          {loading ? (
            <div className="h-full flex items-center justify-center">
              <div className="text-sm font-bold opacity-75 animate-pulse">
                در حال آماده‌سازی اسناد برای نمایش پزشک...
              </div>
            </div>
          ) : error || !activeDoc ? (
            <div className="max-w-md mx-auto my-12 rounded-2xl border border-rose-500/40 bg-rose-950/30 p-6 text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
              <p className="text-sm font-bold">
                {error || "سندی برای نمایش انتخاب نشده است."}
              </p>
            </div>
          ) : (
            <div className="max-w-7xl mx-auto space-y-4">
              {/* Clinical Summary Header */}
              <div
                className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${panelSurface}`}
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg bg-emerald-600 text-white text-xs font-black">
                      {toPersianDigits(activeDoc.registrationNumber)}
                    </span>
                    <h1 className="text-base sm:text-lg font-black">
                      {activeDoc.documentType?.name || "سند پزشکی"}
                    </h1>
                    {bodyParts.map((bp) => (
                      <span
                        key={bp.id}
                        className={`px-2.5 py-0.5 rounded-lg text-xs font-bold ${
                          darkClinical
                            ? "bg-emerald-950 text-emerald-300 border border-emerald-800"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        }`}
                      >
                        {bp.name}
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs font-bold opacity-80">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5" />
                      تاریخ سند: {formatJalaliDate(activeDoc.documentDate)}
                    </span>
                    {activeDoc.doctor && (
                      <span className="inline-flex items-center gap-1">
                        <Stethoscope className="w-3.5 h-3.5" />
                        {activeDoc.doctor.name}
                      </span>
                    )}
                    {activeDoc.medicalCenter && (
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="w-3.5 h-3.5" />
                        {activeDoc.medicalCenter.name}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {activeDoc.hasCd && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/20 text-sky-400 text-xs font-bold">
                      <Disc3 className="w-3.5 h-3.5" />
                      CD دارد
                    </span>
                  )}
                  {activeDoc.hasFilm && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/20 text-indigo-400 text-xs font-bold">
                      <Film className="w-3.5 h-3.5" />
                      کلیشه دارد
                    </span>
                  )}
                  {activeDoc.hasPrintedReport && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-400 text-xs font-bold">
                      <Printer className="w-3.5 h-3.5" />
                      گزارش چاپی
                    </span>
                  )}
                  {isSafeHttpUrl(activeDoc.externalUrl) && (
                    <a
                      href={activeDoc.externalUrl!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="no-print min-h-10 inline-flex items-center gap-1.5 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      لینک خارجی
                    </a>
                  )}
                </div>
              </div>

              {/* Side-by-side Viewer + Translation/Report Text */}
              <div
                className={`grid grid-cols-1 gap-4 ${
                  activeAttachments.length > 0 &&
                  (activeDoc.extractedText || activeDoc.description)
                    ? "xl:grid-cols-12"
                    : ""
                }`}
              >
                {/* Attachments Viewer Column */}
                {activeAttachments.length > 0 && (
                  <div
                    className={`space-y-3 ${
                      activeDoc.extractedText || activeDoc.description
                        ? "xl:col-span-7"
                        : ""
                    }`}
                  >
                    {/* Attachment Selector Tabs */}
                    {activeAttachments.length > 1 && (
                      <div className="no-print flex items-center gap-2 overflow-x-auto pb-1">
                        {activeAttachments.map((att, idx) => {
                          const isCurrent = activeAtt?.id === att.id;
                          return (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() => setActiveAttId(att.id)}
                              className={`min-h-11 px-3 py-1.5 rounded-xl border text-xs font-bold whitespace-nowrap shrink-0 flex items-center gap-2 ${
                                isCurrent
                                  ? "bg-emerald-600 text-white border-emerald-500"
                                  : darkClinical
                                    ? "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                                    : "bg-slate-100 border-slate-200 text-slate-800 hover:bg-slate-200"
                              }`}
                            >
                              <FileText className="w-3.5 h-3.5" />
                              {att.caption || `فایل ${toPersianDigits(idx + 1)}`}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {activeAtt &&
                      (isPdfAttachment(activeAtt) ? (
                        <PdfViewer
                          url={attachmentFileUrl(activeAtt.id)}
                          downloadUrl={attachmentFileUrl(activeAtt.id, {
                            download: true,
                          })}
                          fileName={activeAtt.originalName}
                          darkSurface={darkClinical}
                        />
                      ) : isImageAttachment(activeAtt) ? (
                        <div
                          className={`rounded-2xl border overflow-hidden ${panelSurface}`}
                        >
                          <div
                            className={`no-print flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b ${barSurface}`}
                          >
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setImgZoom((z) => Math.max(0.5, z - 0.25))
                                }
                                className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border ${
                                  darkClinical
                                    ? "border-slate-700 bg-slate-800"
                                    : "border-slate-300 bg-white"
                                }`}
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
                                  setImgZoom((z) => Math.min(4, z + 0.25))
                                }
                                className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border ${
                                  darkClinical
                                    ? "border-slate-700 bg-slate-800"
                                    : "border-slate-300 bg-white"
                                }`}
                                aria-label="بزرگ‌نمایی"
                              >
                                <ZoomIn className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setImgRotate((r) => (r + 90) % 360)
                                }
                                className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border ${
                                  darkClinical
                                    ? "border-slate-700 bg-slate-800"
                                    : "border-slate-300 bg-white"
                                }`}
                                aria-label="چرخش"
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
                                  className={`min-h-11 px-3 rounded-xl border text-xs font-bold ${
                                    darkClinical
                                      ? "border-slate-700 bg-slate-800"
                                      : "border-slate-300 bg-white"
                                  }`}
                                >
                                  بازنشانی
                                </button>
                              )}
                            </div>
                            <a
                              href={attachmentFileUrl(activeAtt.id, {
                                download: true,
                              })}
                              download={activeAtt.originalName}
                              className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                            >
                              <Download className="w-4 h-4" />
                              دانلود
                            </a>
                          </div>

                          <div
                            className={`relative h-[62vh] overflow-hidden flex items-center justify-center select-none ${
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
                      ) : null)}
                  </div>
                )}

                {/* Readable Side-by-Side Report / Translation Text Column */}
                {(activeDoc.extractedText ||
                  activeDoc.description ||
                  activeAttachments.length === 0) && (
                  <div
                    className={`rounded-2xl border p-4 sm:p-5 space-y-4 flex flex-col ${panelSurface} ${
                      activeAttachments.length > 0 ? "xl:col-span-5" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-current/10 pb-2.5">
                      <span className="text-sm font-black">
                        متن گزارش و ترجمه
                      </span>
                      <div className="no-print flex items-center gap-1">
                        <Type className="w-4 h-4 opacity-60 ml-1" />
                        {(["sm", "base", "lg", "xl"] as const).map((sz, i) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setTextScale(sz)}
                            className={`min-h-9 min-w-9 rounded-lg text-xs font-black transition ${
                              textScale === sz
                                ? "bg-emerald-600 text-white"
                                : darkClinical
                                  ? "bg-slate-800 text-slate-300"
                                  : "bg-slate-200 text-slate-700"
                            }`}
                          >
                            {toPersianDigits(i + 1)}
                          </button>
                        ))}
                      </div>
                    </div>

                    {activeDoc.description && (
                      <div className="space-y-1">
                        <div className="text-xs font-bold opacity-65">خلاصه:</div>
                        <p className={`${textSizeClass} leading-relaxed whitespace-pre-wrap`}>
                          {activeDoc.description}
                        </p>
                      </div>
                    )}

                    {activeDoc.extractedText ? (
                      <div
                        dir="auto"
                        className={`${textSizeClass} leading-loose whitespace-pre-wrap select-text flex-1`}
                      >
                        {activeDoc.extractedText}
                      </div>
                    ) : (
                      !activeDoc.description && (
                        <div className="text-sm opacity-60 py-6 text-center">
                          متن تایپ‌شده یا ترجمه‌ای برای این سند ثبت نشده است.
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
