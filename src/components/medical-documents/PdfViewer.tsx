"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toEnglishDigits, toPersianDigits } from "@/lib/jalali";

interface PdfViewerProps {
  url: string;
  downloadUrl?: string;
  fileName?: string;
  initialPage?: number;
  darkSurface?: boolean;
  className?: string;
}

const ZOOM_PRESETS = [0.75, 1, 1.25, 1.5, 2, 2.5] as const;

type PdfDocumentProxy = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void> | void;
};

type PdfPageProxy = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvas: HTMLCanvasElement;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void>; cancel: () => void };
};

export default function PdfViewer({
  url,
  downloadUrl,
  fileName = "سند.pdf",
  initialPage = 1,
  darkSurface = false,
  className = "",
}: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<PdfDocumentProxy | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(initialPage);
  const [pageInput, setPageInput] = useState<string>(String(initialPage));
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [loadingDoc, setLoadingDoc] = useState<boolean>(true);
  const [renderingPage, setRenderingPage] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  // Measure container width for responsive fit-to-width rendering
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setContainerWidth(next);
    };
    updateWidth();

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => updateWidth());
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, []);

  // Load PDF document via authenticated fetch + local worker (zero CDN)
  useEffect(() => {
    let cancelled = false;
    const abortController = new AbortController();

    async function loadPdf() {
      setLoadingDoc(true);
      setError(null);
      setNumPages(0);

      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        renderTaskRef.current = null;
      }
      if (pdfDocRef.current) {
        try {
          await pdfDocRef.current.destroy();
        } catch {
          // ignore
        }
        pdfDocRef.current = null;
      }

      try {
        const res = await fetch(url, {
          credentials: "include",
          signal: abortController.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 403 || res.status === 401
              ? "دسترسی به فایل PDF مجاز نیست."
              : `خطا در دریافت فایل PDF (کد ${toPersianDigits(res.status)})`
          );
        }
        const buffer = await res.arrayBuffer();
        if (cancelled) return;

        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

        const loadParams = {
          data: new Uint8Array(buffer),
          isEvalSupported: false,
          useSystemFonts: true,
        } as Parameters<typeof pdfjs.getDocument>[0];

        const loadingTask = pdfjs.getDocument(loadParams);
        const doc = (await loadingTask.promise) as unknown as PdfDocumentProxy;
        if (cancelled) {
          await doc.destroy();
          return;
        }

        pdfDocRef.current = doc;
        const clampedStart = Math.max(1, Math.min(initialPage, doc.numPages));
        setNumPages(doc.numPages);
        setPageNumber(clampedStart);
        setPageInput(String(clampedStart));
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        console.error("PdfViewer load error:", err);
        setError(
          err instanceof Error && err.message
            ? err.message
            : "نمایش این فایل PDF در مرورگر با خطا مواجه شد. می‌توانید فایل اصلی را دانلود کنید."
        );
      } finally {
        if (!cancelled) setLoadingDoc(false);
      }
    }

    loadPdf();

    return () => {
      cancelled = true;
      abortController.abort();
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        renderTaskRef.current = null;
      }
      if (pdfDocRef.current) {
        const oldDoc = pdfDocRef.current;
        pdfDocRef.current = null;
        try {
          oldDoc.destroy();
        } catch {
          // ignore
        }
      }
    };
  }, [url, initialPage, reloadNonce]);

  // Render active page to canvas
  const renderPage = useCallback(async (signal: AbortSignal) => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages <= 0) return;

    setRenderingPage(true);

    try {
      const page = await doc.getPage(pageNumber);
      if (signal.aborted) return;

      const baseViewport = page.getViewport({ scale: 1 });
      let effectiveScale = zoom;
      if (fitWidth && containerWidth > 48) {
        const available = Math.max(260, containerWidth - 32);
        effectiveScale = Math.min(2.5, Math.max(0.5, available / baseViewport.width));
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const displayViewport = page.getViewport({ scale: effectiveScale });
      const renderViewport = page.getViewport({ scale: effectiveScale * dpr });

      canvas.width = Math.floor(renderViewport.width);
      canvas.height = Math.floor(renderViewport.height);
      canvas.style.width = `${Math.floor(displayViewport.width)}px`;
      canvas.style.height = `${Math.floor(displayViewport.height)}px`;

      const task = page.render({
        canvas,
        viewport: renderViewport,
      });
      renderTaskRef.current = task;
      await task.promise;
    } catch (err) {
      if (
        err &&
        typeof err === "object" &&
        "name" in err &&
        (err as { name?: string }).name === "RenderingCancelledException"
      ) {
        return;
      }
      if (!signal.aborted) {
        console.error("PdfViewer render error:", err);
        setError("خطا در رندر صفحه PDF. لطفاً دوباره تلاش کنید یا فایل را دانلود نمایید.");
      }
    } finally {
      if (!signal.aborted) {
        setRenderingPage(false);
      }
    }
  }, [numPages, pageNumber, zoom, fitWidth, containerWidth]);

  useEffect(() => {
    if (!loadingDoc && !error && numPages > 0) {
      // Register cleanup synchronously, including while getPage is pending.
      const controller = new AbortController();
      void renderPage(controller.signal);
      return () => {
        controller.abort();
        renderTaskRef.current?.cancel();
        renderTaskRef.current = null;
      };
    }
  }, [url, initialPage, reloadNonce, loadingDoc, error, numPages, renderPage]);

  function goToPage(nextPage: number) {
    if (numPages <= 0) return;
    const clamped = Math.max(1, Math.min(numPages, nextPage));
    setPageNumber(clamped);
    setPageInput(String(clamped));
  }

  function handlePageInputSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = Number(toEnglishDigits(pageInput).trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= numPages) {
      goToPage(parsed);
    } else {
      setPageInput(String(pageNumber));
    }
  }

  function stepZoom(direction: 1 | -1) {
    setFitWidth(false);
    const current = fitWidth ? 1 : zoom;
    const nextIdx = ZOOM_PRESETS.findIndex((z) =>
      direction === 1 ? z > current + 0.01 : z >= current - 0.01
    );
    if (direction === 1) {
      const target =
        nextIdx === -1 ? ZOOM_PRESETS[ZOOM_PRESETS.length - 1] : ZOOM_PRESETS[nextIdx];
      setZoom(target);
    } else {
      const idx = nextIdx <= 0 ? 0 : nextIdx - 1;
      setZoom(ZOOM_PRESETS[idx]);
    }
  }

  const effectiveDownloadUrl = downloadUrl || `${url}${url.includes("?") ? "&" : "?"}download=1`;

  const shellClass = darkSurface
    ? "bg-slate-900 border-slate-700 text-slate-100"
    : "bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100";

  const toolbarClass = darkSurface
    ? "bg-slate-900/95 border-slate-700"
    : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800";

  const btnClass = darkSurface
    ? "min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 disabled:opacity-40 transition"
    : "min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 transition";

  return (
    <div
      className={`flex flex-col rounded-2xl border overflow-hidden ${shellClass} ${className}`}
    >
      {/* Toolbar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b ${toolbarClass}`}
      >
        {/* Page Navigation */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => goToPage(pageNumber - 1)}
            disabled={loadingDoc || pageNumber <= 1}
            className={btnClass}
            aria-label="صفحه قبل"
            title="صفحه قبل"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <form onSubmit={handlePageInputSubmit} className="flex items-center gap-1.5">
            <input
              type="text"
              inputMode="numeric"
              value={toPersianDigits(pageInput)}
              onChange={(e) => setPageInput(toEnglishDigits(e.target.value))}
              onBlur={() => {
                const parsed = Number(toEnglishDigits(pageInput).trim());
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= numPages) {
                  goToPage(parsed);
                } else {
                  setPageInput(String(pageNumber));
                }
              }}
              aria-label="شماره صفحه"
              disabled={loadingDoc || numPages <= 0}
              className={`w-12 min-h-11 text-center text-xs font-bold rounded-xl border focus:outline-none focus:border-emerald-500 ${
                darkSurface
                  ? "bg-slate-800 border-slate-700 text-slate-100"
                  : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              }`}
            />
            <span className="text-xs font-bold opacity-75 whitespace-nowrap">
              از {numPages > 0 ? toPersianDigits(numPages) : "—"}
            </span>
          </form>

          <button
            type="button"
            onClick={() => goToPage(pageNumber + 1)}
            disabled={loadingDoc || pageNumber >= numPages}
            className={btnClass}
            aria-label="صفحه بعد"
            title="صفحه بعد"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>

        {/* Zoom & Download Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => stepZoom(-1)}
            disabled={loadingDoc || (!fitWidth && zoom <= ZOOM_PRESETS[0])}
            className={btnClass}
            aria-label="کوچک‌نمایی"
            title="کوچک‌نمایی"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <select
            aria-label="میزان بزرگ‌نمایی"
            value={fitWidth ? "fit" : String(zoom)}
            onChange={(e) => {
              if (e.target.value === "fit") {
                setFitWidth(true);
              } else {
                setFitWidth(false);
                setZoom(Number(e.target.value));
              }
            }}
            disabled={loadingDoc}
            className={`min-h-11 px-2.5 rounded-xl border text-xs font-bold focus:outline-none focus:border-emerald-500 ${
              darkSurface
                ? "bg-slate-800 border-slate-700 text-slate-100"
                : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100"
            }`}
          >
            <option value="fit">متناسب با عرض</option>
            {ZOOM_PRESETS.map((preset) => (
              <option key={preset} value={String(preset)}>
                {toPersianDigits(Math.round(preset * 100))}٪
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => stepZoom(1)}
            disabled={
              loadingDoc || (!fitWidth && zoom >= ZOOM_PRESETS[ZOOM_PRESETS.length - 1])
            }
            className={btnClass}
            aria-label="بزرگ‌نمایی"
            title="بزرگ‌نمایی"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setFitWidth(true)}
            disabled={loadingDoc || fitWidth}
            className={`${btnClass} px-3 gap-1.5 text-xs font-bold`}
            title="تطبیق با عرض صفحه"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">تناسب عرض</span>
          </button>

          <a
            href={effectiveDownloadUrl}
            download={fileName}
            className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-sm"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">دانلود PDF</span>
          </a>
        </div>
      </div>

      {/* Canvas Stage */}
      <div
        ref={containerRef}
        className="relative flex-1 overflow-auto p-4 min-h-[380px] max-h-[75vh] flex items-start"
      >
        {loadingDoc ? (
          <div className="w-full max-w-xl mx-auto my-6 space-y-3 animate-pulse">
            <div className="h-5 w-40 mx-auto rounded-lg bg-slate-200 dark:bg-slate-800" />
            <div className="aspect-[3/4] w-full rounded-2xl bg-slate-200 dark:bg-slate-800" />
          </div>
        ) : error ? (
          <div className="m-auto max-w-md w-full rounded-2xl border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 p-5 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
            <p className="text-sm font-bold text-rose-700 dark:text-rose-300 leading-relaxed">
              {error}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
              >
                <RefreshCw className="w-4 h-4" />
                تلاش مجدد
              </button>
              <a
                href={effectiveDownloadUrl}
                download={fileName}
                className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
              >
                <Download className="w-4 h-4" />
                دانلود فایل اصلی
              </a>
            </div>
          </div>
        ) : (
          <div className="relative mx-auto shrink-0 inline-flex flex-col items-center">
            {renderingPage && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-900/15 dark:bg-slate-950/35 rounded-xl backdrop-blur-[1px]">
                <div className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 shadow text-xs font-bold text-slate-700 dark:text-slate-200">
                  در حال بارگذاری صفحه {toPersianDigits(pageNumber)}...
                </div>
              </div>
            )}
            <canvas
              ref={canvasRef}
              className="rounded-xl shadow-lg bg-white max-w-none"
            />
          </div>
        )}
      </div>
    </div>
  );
}
