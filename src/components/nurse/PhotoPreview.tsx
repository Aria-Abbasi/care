"use client";

import { useRef, useState } from "react";
import { ZoomIn, ZoomOut, X } from "lucide-react";

export default function PhotoPreview({ src, alt, compact = false }: {
  src: string; alt: string; compact?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(false);
  return (
    <>
      <button type="button" className={compact ? "relative block shrink-0" : "relative block w-full"}
        aria-label={`بزرگ‌نمایی ${alt}`} onClick={() => dialog.current?.showModal()}>
        <img src={src} alt={alt} loading="lazy"
          className={compact ? "rounded-xl h-16 w-16 object-cover" : "w-full h-48 object-contain"} />
        <ZoomIn className="absolute bottom-1 right-1 rounded-full bg-black/70 p-1 text-white w-6 h-6" />
      </button>
      <dialog ref={dialog} aria-label={alt} onClose={() => setZoom(false)}
        className="m-auto rounded-2xl bg-slate-950 text-white backdrop:bg-black/80 w-[95vw] max-w-4xl">
        <div className="flex items-center gap-3 p-2">
          <button type="button" className="p-2" aria-label="بستن تصویر" onClick={() => dialog.current?.close()}><X /></button>
          <span className="flex-1 text-xs">{alt}</span>
          <button type="button" className="p-2" onClick={() => setZoom(!zoom)}
            aria-label={zoom ? "اندازه اصلی" : "بزرگ‌نمایی"}>{zoom ? <ZoomOut /> : <ZoomIn />}</button>
        </div>
        <div className="overflow-auto max-h-[75dvh]" dir="ltr">
          <img src={src} alt={alt} loading="lazy" className={zoom ? "max-w-none w-[200%]" : "w-full object-contain max-h-[75dvh]"} />
        </div>
      </dialog>
    </>
  );
}
