"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Check, Play, Sparkles, Timer, X } from "lucide-react";
import { compressImage, formatFileSize } from "@/lib/imageCompression";
import { toPersianDigits } from "@/lib/jalali";

export interface DvtStartTarget {
  scheduleId?: string;
  taskTitle?: string;
  occurrenceTime?: string;
}

interface DvtStartPhotoModalProps {
  open: boolean;
  target: DvtStartTarget | null;
  onClose: () => void;
  /** Called once photo is uploaded (withPhoto=true) or skipped in an emergency (withPhoto=false). */
  onStartTimer: (target: DvtStartTarget, withPhoto: boolean) => Promise<void>;
}

/**
 * Pre-start photo capture prompt for DVT timer.
 * Captures and uploads a right-leg elevation photo (`category: "dvt_leg"`)
 * before starting the DVT timer so leg angle is documented, while preserving
 * an explicit emergency bypass button.
 */
export default function DvtStartPhotoModal({
  open,
  target,
  onClose,
  onStartTimer,
}: DvtStartPhotoModalProps) {
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isCompressing, setIsCompressing] = useState(false);
  const [compressionStats, setCompressionStats] = useState<{
    original: string;
    compressed: string;
  } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
      setPhotoFile(null);
      setPhotoPreview(null);
      setIsCompressing(false);
      setCompressionStats(null);
      setNoteText("");
      setSubmitting(false);
      setErrorMsg(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || !target) return null;

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    const tempPreview = URL.createObjectURL(file);
    setPhotoPreview(tempPreview);
    setIsCompressing(true);
    try {
      const result = await compressImage(file, { maxWidthOrHeight: 1280, quality: 0.82 });
      setPhotoFile(result.file);
      setCompressionStats({
        original: formatFileSize(result.originalSize),
        compressed: formatFileSize(result.compressedSize),
      });
    } catch {
      setPhotoFile(file);
    } finally {
      setIsCompressing(false);
    }
  }

  async function handleSubmitWithPhoto() {
    if (!photoFile || !target) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("category", "dvt_leg");
      fd.append(
        "noteText",
        noteText.trim() || "تصویر زاویه پای راست پیش از شروع تایمر مراقبت DVT"
      );
      fd.append("photo", photoFile);
      fd.append("taskTitle", target.taskTitle || "مراقبت DVT پای راست");
      // Intentionally omit markDone so the DVT schedule remains open until the timer stops.

      const res = await fetch("/api/nurse/notes", {
        method: "POST",
        body: fd,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({} as { error?: string }));
        setErrorMsg(err.error || "خطا در آپلود تصویر پای راست. لطفاً دوباره تلاش کنید.");
        setSubmitting(false);
        return;
      }

      await onStartTimer(target, true);
      onClose();
    } catch {
      setErrorMsg("خطا در ارتباط با سرور هنگام ارسال تصویر");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEmergencyStart() {
    if (!target) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onStartTimer(target, false);
      onClose();
    } catch {
      setErrorMsg("خطا در شروع تایمر DVT");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-900/65 dark:bg-slate-950/85 backdrop-blur-sm p-0 sm:p-4"
      onClick={() => !submitting && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dvt-photo-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 border border-teal-200 dark:border-teal-800/80 max-h-[92dvh] overflow-y-auto animate-in fade-in zoom-in-95 duration-200"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-teal-100 dark:bg-teal-900/60 text-teal-700 dark:text-teal-300">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h3 id="dvt-photo-modal-title" className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100">
                عکس پای راست قبل از شروع تایمر DVT
              </h3>
              <p className="text-[11px] font-bold text-teal-700 dark:text-teal-400">
                {target.taskTitle || "مراقبت DVT پای راست"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="بستن"
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 rounded-2xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/80 text-xs font-bold text-teal-950 dark:text-teal-200 mb-4 flex items-start gap-2 leading-relaxed">
          <Timer className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
          <span>
            زاویه و وضعیت بالا قرار گرفتن پای راست بسیار مهم است. لطفاً قبل از شروع تایمر، از پای راست عکس بگیرید تا در پرونده بالینی ثبت شود.
          </span>
        </div>

        <input
          type="file"
          accept="image/*"
          capture="environment"
          ref={fileInputRef}
          className="hidden"
          onChange={handleFileSelect}
        />

        <div className="mb-3.5">
          {photoPreview ? (
            <div className="relative rounded-2xl overflow-hidden border-2 border-teal-500 bg-slate-900/10">
              <img src={photoPreview} alt="پیش‌نمایش عکس پای راست" className="w-full h-48 object-cover" />
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  if (photoPreview) URL.revokeObjectURL(photoPreview);
                  setPhotoFile(null);
                  setPhotoPreview(null);
                  setCompressionStats(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                aria-label="حذف عکس"
                className="absolute top-2 left-2 bg-slate-900/80 text-white p-1.5 rounded-full hover:bg-slate-900"
              >
                <X className="w-4 h-4" />
              </button>

              {isCompressing ? (
                <div className="absolute bottom-0 inset-x-0 bg-slate-950/80 backdrop-blur-sm p-2 text-center text-[11px] text-teal-300 font-bold flex items-center justify-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 animate-spin" />
                  <span>در حال بهینه‌سازی خودکار تصویر...</span>
                </div>
              ) : compressionStats ? (
                <div className="absolute bottom-0 inset-x-0 bg-slate-950/80 backdrop-blur-sm px-2.5 py-1.5 flex items-center justify-between text-[10px] text-teal-300 font-bold">
                  <span className="flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 text-teal-400" />
                    آماده ارسال:
                  </span>
                  <span dir="ltr" className="text-white">
                    {toPersianDigits(compressionStats.original)} ➔ {toPersianDigits(compressionStats.compressed)}
                  </span>
                </div>
              ) : null}
            </div>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-7 border-2 border-dashed border-teal-300 dark:border-teal-700/70 bg-teal-50/40 dark:bg-teal-950/30 rounded-2xl flex flex-col items-center justify-center text-teal-800 dark:text-teal-300 hover:bg-teal-100/70 dark:hover:bg-teal-950/50 transition active:scale-98 gap-1.5"
            >
              <Camera className="w-9 h-9" />
              <span className="text-xs font-black">گرفتن عکس پای راست با دوربین / انتخاب تصویر</span>
              <span className="text-[10px] font-semibold text-teal-700/80 dark:text-teal-400/80">
                دسته تصویر به‌صورت خودکار روی «عکس پا / DVT» ثبت می‌شود
              </span>
            </button>
          )}
        </div>

        <div className="mb-4">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
            یادداشت زاویه یا وضعیت پا (اختیاری):
          </label>
          <textarea
            rows={2}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="مثلاً زاویه حدود ۳۰ درجه با بالش، بدون تورم جدید..."
            className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs font-medium focus:ring-2 focus:ring-teal-500 outline-none"
          />
        </div>

        {errorMsg && (
          <div className="mb-3 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="space-y-2">
          <button
            type="button"
            disabled={!photoFile || isCompressing || submitting}
            onClick={handleSubmitWithPhoto}
            className="w-full py-3.5 rounded-2xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white font-black text-xs shadow-lg shadow-teal-600/30 active:scale-95 transition flex items-center justify-center gap-2"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>{submitting ? "در حال ثبت عکس و شروع..." : "ثبت عکس و شروع تایمر DVT"}</span>
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={handleEmergencyStart}
            className="w-full py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 border border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-300 font-bold text-[11px] transition flex items-center justify-center gap-1.5"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span>شروع بدون عکس (اضطراری)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
