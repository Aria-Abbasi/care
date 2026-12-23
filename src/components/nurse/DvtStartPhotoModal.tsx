"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Check, Lock, Play, Sparkles, Timer, X } from "lucide-react";
import { compressImage, formatFileSize } from "@/lib/imageCompression";
import { toPersianDigits } from "@/lib/jalali";

import PhotoPreview from "./PhotoPreview";
import type { ActiveTimer } from "./SharedTimers";
import { formatJalaliDate } from "@/lib/jalali";

export interface DvtStartTarget {
  templateId?: string;
  scheduleId?: string;
  taskTitle?: string;
  occurrenceTime?: string;
  lockedLegSide?: "left" | "right" | "both" | null;
}

interface DvtStartPhotoModalProps {
  open: boolean;
  target: DvtStartTarget | null;
  onClose: () => void;
  timers: ActiveTimer[];
  onStarted: () => void;
}

export default function DvtStartPhotoModal({
  open,
  target,
  onClose,
  timers,
  onStarted,
}: DvtStartPhotoModalProps) {
  const [legSide, setLegSide] = useState<"left" | "right">("right");
  const [photoNoteId, setPhotoNoteId] = useState<string | null>(null);
  const side = legSide === "left" ? "پای چپ" : "پای راست";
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

  const running = timers.filter(timer => {
    if (!target) return false;
    if (target.scheduleId) return timer.scheduleId === target.scheduleId &&
      timer.occurrenceTime === target.occurrenceTime && formatJalaliDate(timer.startTime) === formatJalaliDate(new Date());
    if (target.templateId) return timer.templateId === target.templateId;
    return !timer.scheduleId && !timer.templateId && timer.taskTitle === target.taskTitle;
  });
  const lockedSide: "left" | "right" | null =
    target?.lockedLegSide === "left" || target?.lockedLegSide === "right"
      ? target.lockedLegSide
      : null;
  const rightBusy = running.some(t => t.legSide === "right");
  const leftBusy = running.some(t => t.legSide === "left");
  const sideBusy = legSide === "left" ? leftBusy : rightBusy;

  const initializedRef = useRef<string | null>(null);

  useEffect(() => {
    if (open && target) {
      const key = `${target.scheduleId ?? ""}|${target.templateId ?? ""}|${target.taskTitle ?? ""}|${target.occurrenceTime ?? ""}|${lockedSide ?? ""}`;
      if (initializedRef.current !== key) {
        initializedRef.current = key;
        if (lockedSide) {
          setLegSide(lockedSide);
        } else {
          setLegSide(rightBusy || (!leftBusy && target?.taskTitle?.includes("چپ")) ? "left" : "right");
        }
      }
    } else if (!open) {
      initializedRef.current = null;
      setPhotoNoteId(null);
      setPhotoFile(null);
      setPhotoPreview(null);
      setIsCompressing(false);
      setCompressionStats(null);
      setNoteText("");
      setSubmitting(false);
      setErrorMsg(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }, [open, target, lockedSide, rightBusy, leftBusy]);

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const video = useRef<HTMLVideoElement>(null);
  const [cameraReady,setCameraReady] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    if (!open || !target || photoPreview || sideBusy) return;
    let closed = false;
    let stream:MediaStream | undefined;
    const unavailable = () => {
      if (!closed) {
        setCameraReady(false);
        setErrorMsg("دوربین در دسترس نیست. از گالری انتخاب کنید.");
      }
    };
    async function connect() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
        if (closed || !video.current) return stream.getTracks().forEach(t=>t.stop());
        stream.getVideoTracks()[0].onended = unavailable;
        video.current.srcObject = stream;
        await video.current.play();
        if (!closed) setCameraReady(true);
      } catch { unavailable(); }
    }
    void connect();
    return () => {
      closed = true;
      setCameraReady(false);
      stream?.getTracks().forEach(t=>t.stop());
    };
  },[open,!!target,photoPreview,sideBusy,legSide]);

  useEffect(()=>()=>{generation.current++;},[open,legSide,target?.scheduleId,target?.templateId]);
  if (!open || !target) return null;

  function capture() {
    const v=video.current;
    if (!v?.videoWidth || !v.videoHeight || v.readyState<2) return;
    const canvas=document.createElement("canvas");
    canvas.width=v.videoWidth;
    canvas.height=v.videoHeight;
    const ctx=canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v,0,0);
    const key=generation.current;
    canvas.toBlob(blob=>{
      if (key===generation.current && blob) void choose(new File([blob],"camera.jpg",{type:"image/jpeg"}));
    },"image/jpeg",0.9);
  }

  async function choose(file:File) {
    const key=++generation.current;
    setPhotoNoteId(null);
    setPhotoFile(null);
    setErrorMsg(null);
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    const tempPreview = URL.createObjectURL(file);
    setPhotoPreview(tempPreview);
    setIsCompressing(true);
    try {
      const result = await compressImage(file, { maxWidthOrHeight: 1280, quality: 0.82 });
      if (key!==generation.current) return;
      setPhotoFile(result.file);
      setCompressionStats({
        original: formatFileSize(result.originalSize),
        compressed: formatFileSize(result.compressedSize),
      });
    } catch {
      if (key===generation.current) setPhotoFile(file);
    } finally {
      setIsCompressing(false);
    }
  }

  async function start() {
    if (!target || sideBusy || submitting || isCompressing || !photoFile) return;
    const key=generation.current;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      // Retain an uploaded note on failure so retries never upload a second copy.
      let noteId = photoNoteId;
      if (!noteId) {
        if (!photoFile) return;
        const fd = new FormData();
        fd.append("dvtStart","1");
        fd.append("category", "dvt_leg");
        fd.append("noteText", `تصویر ${side} پیش از شروع مراقبت DVT
${noteText.trim()}`.trim());
        fd.append("photo", photoFile);
        fd.append("taskTitle", target.taskTitle || "مراقبت DVT");
        fd.append("legSide", legSide);
        const res = await fetch("/api/nurse/notes", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok || !data.note?.id) {
          setErrorMsg(data.error || "ثبت تصویر انجام نشد.");
          return;
        }
        if (key!==generation.current) return;
        noteId = data.note.id;
        setPhotoNoteId(noteId);
      }
      const res = await fetch("/api/nurse/dvt-timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...target, action: "START", legSide,
          photoNoteId: noteId,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({} as { error?: string }));
        if (res.status === 409) {
          onStarted();
        }
        setErrorMsg(errData.error || "تایمر شروع نشد.");
        return;
      }
      onStarted();
      onClose();
    } catch {
      onStarted();
      setErrorMsg("پاسخ سرور دریافت نشد. وضعیت تایمرها مجدداً بررسی شد؛ پیش از تلاش مجدد بالای صفحه را ببینید.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-900/65 dark:bg-slate-950/85 backdrop-blur-sm p-0 sm:p-4"
      onClick={() => !submitting && !isCompressing && onClose()}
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
                عکس {side} قبل از شروع تایمر DVT
              </h3>
              <p className="text-[11px] font-bold text-teal-700 dark:text-teal-400">
                {target.taskTitle || "مراقبت DVT"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting || isCompressing}
            onClick={onClose}
            aria-label="بستن"
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {lockedSide ? (
          <div className="mb-3 px-3.5 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-bold text-slate-600 dark:text-slate-300">
              <Lock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              سمت پا (تعیین‌شده در فعالیت):
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-teal-600 text-white font-black">
              {lockedSide === "left" ? "پای چپ" : "پای راست"}{sideBusy && " · فعال"}
            </span>
          </div>
        ) : (
          <fieldset disabled={submitting || isCompressing || !!photoPreview} className="mb-3 flex gap-2 text-xs font-bold">
            <legend className="mb-2 text-slate-700 dark:text-slate-300">سمت پا را پیش از ثبت عکس مشخص کنید</legend>
            {(["right", "left"] as const).map(value => (
              <button key={value} type="button" aria-pressed={legSide === value} disabled={submitting || isCompressing || (value === "left" ? leftBusy : rightBusy)}
                onClick={() => { if (legSide !== value) {setPhotoFile(null);setPhotoNoteId(null);setPhotoPreview(null);setLegSide(value);} }}
                className={`flex-1 rounded-xl min-h-11 border transition ${legSide === value ? "bg-teal-700 border-teal-700 text-white shadow-xs" : "border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300"}`}>
                {value === "left" ? "پای چپ" : "پای راست"}{(value === "left" ? leftBusy : rightBusy) && " · فعال"}
              </button>
            ))}
          </fieldset>
        )}
        <div className="p-3 rounded-2xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/80 text-xs font-bold text-teal-950 dark:text-teal-200 mb-4 flex items-start gap-2 leading-relaxed">
          <Timer className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
          <span>
            لطفاً پیش از شروع تایمر، از {side} عکس بگیرید. برای بررسی تصویر روی آن بزنید.
          </span>
        </div>

        {!photoPreview && <>
          <video ref={video} muted playsInline className={cameraReady?"w-full max-h-52 rounded-xl":"hidden"}/>
          {cameraReady && <button type="button" className="w-full py-3 font-bold" onClick={capture}>گرفتن عکس {side}</button>}
        </>}
        <input
          type="file"
          accept="image/*"
          ref={fileInputRef}
          className="hidden"
          onChange={e=>{const file=e.target.files?.[0]; if(file) void choose(file);}}
        />

        <div className="mb-3.5">
          {photoPreview ? (
            <div className="relative rounded-2xl overflow-hidden border-2 border-teal-500 bg-slate-900/10">
              <PhotoPreview src={photoPreview} alt={`پیش‌نمایش عکس ${side}`} />
              <button
                type="button"
                disabled={submitting || isCompressing}
                onClick={() => {
                  setPhotoNoteId(null);
                  setPhotoFile(null);
                  setPhotoPreview(null);
                  setCompressionStats(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                aria-label="برداشتن عکس از فرم"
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
              disabled={submitting || isCompressing}
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-7 border-2 border-dashed border-teal-300 dark:border-teal-700/70 bg-teal-50/40 dark:bg-teal-950/30 rounded-2xl flex flex-col items-center justify-center text-teal-800 dark:text-teal-300 hover:bg-teal-100/70 dark:hover:bg-teal-950/50 transition active:scale-98 gap-1.5"
            >
              <Camera className="w-9 h-9" />
              <span className="text-xs font-black">انتخاب تصویر از گالری</span>
              <span className="text-[10px] font-semibold text-teal-700/80 dark:text-teal-400/80">
                دسته تصویر به‌صورت خودکار روی «عکس پا / DVT» ثبت می‌شود
              </span>
            </button>
          )}
        </div>

        <div className="mb-4">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
            یادداشت وضعیت پا
          </label>
          <textarea
            rows={2}
            maxLength={500}
            disabled={!!photoNoteId || submitting}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="مثلاً زاویه حدود ۳۰ درجه با بالش، بدون تورم جدید..."
            className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs font-medium focus:ring-2 focus:ring-teal-500 outline-none"
          />
        </div>

        {sideBusy && <p role="alert" className="mb-2 text-xs text-amber-800 dark:text-amber-300">برای این پا تایمر فعال وجود دارد.</p>}
        {errorMsg && (
          <div className="mb-3 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="space-y-2">
          <button
            type="button"
            disabled={sideBusy || !photoFile || isCompressing || submitting}
            onClick={() => start()}
            className="w-full py-3.5 rounded-2xl bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white font-black text-xs shadow-lg shadow-teal-600/30 active:scale-95 transition flex items-center justify-center gap-2"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>{submitting ? "در حال ثبت عکس و شروع..." : photoNoteId ? "تلاش مجدد برای شروع با عکس ثبت‌شده" : "ثبت عکس و شروع تایمر DVT"}</span>
          </button>


        </div>
      </div>
    </div>
  );
}
