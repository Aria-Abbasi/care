"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Disc3,
  ExternalLink,
  FileImage,
  FileText,
  Film,
  Lock,
  Pin,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import { tehranTodayISO, toPersianDigits } from "@/lib/jalali";
import {
  attachmentFileUrl,
  DocumentStatus,
  DuplicateWarning,
  extractBodyParts,
  formatBytesFa,
  isImageAttachment,
  isPdfAttachment,
  isSafeHttpUrl,
  MedicalDocAttachment,
  MedicalDocItem,
  MedicalDocumentReferences,
  STATUS_META,
  toISODateOnly,
} from "./types";

interface MedicalDocumentFormProps {
  references: MedicalDocumentReferences;
  initialDocument?: MedicalDocItem | null;
  onSaved: (doc: MedicalDocItem, mode: "create" | "edit") => void;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onReferencesUpdated: () => Promise<void>;
  onNotify: (msg: string, tone?: "success" | "error") => void;
}

interface PendingUploadItem {
  localId: string;
  file: File;
  caption: string;
  status: "queued" | "uploading" | "done" | "error";
  progress: number;
  error?: string;
  previewUrl?: string;
  duplicateWarning?: DuplicateWarning;
  uploadedAttachment?: MedicalDocAttachment;
}

interface SearchableSelectOption {
  id: string;
  label: string;
  sublabel?: string | null;
  inactive?: boolean;
}

function SearchableSelect({
  value,
  onChange,
  options,
  placeholder,
  emptyLabel = "موردی یافت نشد",
  allowClear = true,
  ariaLabel,
}: {
  value: string;
  onChange: (id: string) => void;
  options: SearchableSelectOption[];
  placeholder: string;
  emptyLabel?: string;
  allowClear?: boolean;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const selected = options.find((o) => o.id === value);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter((o) => {
      if (o.inactive && o.id !== value) return false;
      if (!q) return true;
      return (
        o.label.toLowerCase().includes(q) ||
        (o.sublabel && o.sublabel.toLowerCase().includes(q))
      );
    });
  }, [options, query, value]);

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={ariaLabel}
        aria-expanded={open}
        className="w-full min-h-11 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between gap-2 text-right focus:outline-none focus:border-emerald-500 transition"
      >
        <span
          className={`truncate ${
            selected ? "" : "text-slate-400 dark:text-slate-500"
          }`}
        >
          {selected
            ? `${selected.label}${selected.sublabel ? ` (${selected.sublabel})` : ""}`
            : placeholder}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {allowClear && value && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
                setOpen(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.stopPropagation();
                  onChange("");
                }
              }}
              className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400"
              aria-label="پاک کردن انتخاب"
            >
              <X className="w-3.5 h-3.5" />
            </span>
          )}
          <ChevronDown className="w-4 h-4 text-slate-400" />
        </div>
      </button>

      {open && (
        <div className="absolute z-40 mt-1.5 w-full rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
          <div className="p-2 border-b border-slate-100 dark:border-slate-800">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="جستجو..."
                autoFocus
                className="w-full min-h-10 pr-8 pl-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-xs font-bold text-slate-400">
                {emptyLabel}
              </div>
            ) : (
              filtered.map((opt) => {
                const active = opt.id === value;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onChange(opt.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`w-full min-h-10 px-3 py-2 rounded-xl text-right text-xs font-bold flex items-center justify-between gap-2 transition ${
                      active
                        ? "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                        : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    <span className="truncate">
                      {opt.label}
                      {opt.sublabel && (
                        <span className="text-[11px] font-medium text-slate-400 mr-1.5">
                          ({opt.sublabel})
                        </span>
                      )}
                      {opt.inactive && (
                        <span className="text-[10px] text-rose-500 mr-1">
                          [غیرفعال]
                        </span>
                      )}
                    </span>
                    {active && <Check className="w-4 h-4 shrink-0 text-emerald-600" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const ACCEPTED_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

function uploadSingleFileXHR(
  documentId: string,
  file: File,
  caption: string,
  onProgress: (pct: number) => void
): Promise<{ attachment: MedicalDocAttachment; duplicateWarning?: DuplicateWarning }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/medical-documents/${encodeURIComponent(documentId)}/attachments`);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        // non-JSON error
      }
      const returnedAtt =
        (data.attachment as MedicalDocAttachment | undefined) ??
        (Array.isArray(data.attachments)
          ? (data.attachments[0] as MedicalDocAttachment | undefined)
          : undefined);

      if (xhr.status >= 200 && xhr.status < 300 && returnedAtt) {
        onProgress(100);
        // Normalize duplicateWarning across both backend shapes
        let normalizedWarning: DuplicateWarning | undefined;
        const rawWarn = data.duplicateWarning as
          | {
              exists?: boolean;
              matchingDocuments?: Array<{
                id: string;
                registrationNumber: string;
                originalName: string;
              }>;
              items?: Array<{
                matches?: Array<{
                  documentId: string;
                  registrationNumber: string;
                  originalName: string;
                }>;
              }>;
            }
          | null
          | undefined;

        if (rawWarn?.exists && Array.isArray(rawWarn.matchingDocuments)) {
          normalizedWarning = {
            exists: true,
            matchingDocuments: rawWarn.matchingDocuments,
          };
        } else if (rawWarn?.items && Array.isArray(rawWarn.items)) {
          const matches = rawWarn.items.flatMap((it) =>
            (it.matches ?? []).map((m) => ({
              id: m.documentId,
              registrationNumber: m.registrationNumber,
              originalName: m.originalName,
            }))
          );
          if (matches.length > 0) {
            normalizedWarning = {
              exists: true,
              matchingDocuments: matches,
            };
          }
        }

        resolve({
          attachment: returnedAtt,
          duplicateWarning: normalizedWarning,
        });
      } else {
        reject(
          new Error(
            (typeof data.error === "string" && data.error) ||
              `آپلود فایل ناموفق بود (کد ${toPersianDigits(xhr.status)})`
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(new Error("خطای ارتباط با سرور هنگام آپلود فایل. لطفاً مجدداً تلاش کنید."));
    };

    const formData = new FormData();
    formData.append("file", file);
    if (caption.trim()) {
      formData.append("caption", caption.trim());
    }
    xhr.send(formData);
  });
}

export default function MedicalDocumentForm({
  references,
  initialDocument,
  onSaved,
  onCancel,
  onDirtyChange,
  onReferencesUpdated,
  onNotify,
}: MedicalDocumentFormProps) {
  const isEditInitial = Boolean(initialDocument?.id);

  // If a create succeeded on metadata but an attachment failed, we switch into this created ID
  // so Retrying never creates a duplicate document!
  const [persistedDocId, setPersistedDocId] = useState<string | null>(
    initialDocument?.id ?? null
  );
  const [persistedDoc, setPersistedDoc] = useState<MedicalDocItem | null>(
    initialDocument ?? null
  );

  // Core 18 metadata fields
  const [documentDate, setDocumentDate] = useState<string>(
    toISODateOnly(initialDocument?.documentDate) || tehranTodayISO()
  );
  const [status, setStatus] = useState<DocumentStatus>(
    initialDocument?.status ?? "CURRENT"
  );
  const [isPinned, setIsPinned] = useState<boolean>(
    Boolean(initialDocument?.isPinned)
  );
  const [documentTypeId, setDocumentTypeId] = useState<string>(
    initialDocument?.documentTypeId ?? ""
  );
  const [bodyPartIds, setBodyPartIds] = useState<string[]>(() =>
    extractBodyParts(initialDocument).map((bp) => bp.id)
  );
  const [doctorId, setDoctorId] = useState<string>(
    initialDocument?.doctorId ?? ""
  );
  const [medicalCenterId, setMedicalCenterId] = useState<string>(
    initialDocument?.medicalCenterId ?? ""
  );
  const [deliveredToDoctorAt, setDeliveredToDoctorAt] = useState<string>(
    toISODateOnly(initialDocument?.deliveredToDoctorAt)
  );
  const [returnedFromDoctorAt, setReturnedFromDoctorAt] = useState<string>(
    toISODateOnly(initialDocument?.returnedFromDoctorAt)
  );
  const [hasCd, setHasCd] = useState<boolean>(Boolean(initialDocument?.hasCd));
  const [hasFilm, setHasFilm] = useState<boolean>(
    Boolean(initialDocument?.hasFilm)
  );
  const [hasPrintedReport, setHasPrintedReport] = useState<boolean>(
    Boolean(initialDocument?.hasPrintedReport)
  );
  const [physicalMaterialsNote, setPhysicalMaterialsNote] = useState<string>(
    initialDocument?.physicalMaterialsNote ?? ""
  );
  const [physicalLocation, setPhysicalLocation] = useState<string>(
    initialDocument?.physicalLocation ?? ""
  );
  const [externalUrl, setExternalUrl] = useState<string>(
    initialDocument?.externalUrl ?? ""
  );
  const [description, setDescription] = useState<string>(
    initialDocument?.description ?? ""
  );
  const [extractedText, setExtractedText] = useState<string>(
    initialDocument?.extractedText ?? ""
  );
  const [internalNotes, setInternalNotes] = useState<string>(
    initialDocument?.internalNotes ?? ""
  );

  // Existing attachments (edit mode) + pending queue (create/edit)
  const [existingAttachments, setExistingAttachments] = useState<
    MedicalDocAttachment[]
  >(() =>
    [...(initialDocument?.attachments ?? [])].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    )
  );
  const [captionEdits, setCaptionEdits] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const att of initialDocument?.attachments ?? []) {
      map[att.id] = att.caption ?? "";
    }
    return map;
  });
  const [pendingUploads, setPendingUploads] = useState<PendingUploadItem[]>([]);
  const [duplicateWarnings, setDuplicateWarnings] = useState<
    Array<{ fileName: string; warning: DuplicateWarning }>
  >([]);

  // UI states
  const [bodyPartSearch, setBodyPartSearch] = useState("");
  const [bodyPartOpen, setBodyPartOpen] = useState(false);
  const bodyPartRef = useRef<HTMLDivElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busyAttachmentId, setBusyAttachmentId] = useState<string | null>(null);

  // Quick-add inline panel state
  const [quickAddKind, setQuickAddKind] = useState<
    null | "type" | "bodyPart" | "doctor" | "center"
  >(null);
  const [qaName, setQaName] = useState("");
  const [qaExtra, setQaExtra] = useState("");
  const [qaRequiresBodyPart, setQaRequiresBodyPart] = useState(false);
  const [qaBusy, setQaBusy] = useState(false);

  const maxPdfMb = references.limits?.maxPdfMb || 50;
  const maxImageMb = references.limits?.maxImageMb || 20;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Cleanup object preview URLs on unmount
  const pendingRef = useRef(pendingUploads);
  pendingRef.current = pendingUploads;
  useEffect(() => {
    return () => {
      for (const item of pendingRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (!bodyPartOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (bodyPartRef.current && !bodyPartRef.current.contains(e.target as Node)) {
        setBodyPartOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [bodyPartOpen]);

  function markDirty() {
    if (!dirty) setDirty(true);
  }

  const selectedDocType = useMemo(
    () => references.types.find((t) => t.id === documentTypeId) ?? null,
    [references.types, documentTypeId]
  );

  const typeOptions: SearchableSelectOption[] = useMemo(
    () =>
      references.types.map((t) => ({
        id: t.id,
        label: t.name,
        sublabel: t.requiresBodyPart ? "اندام" : null,
        inactive: !t.isActive,
      })),
    [references.types]
  );

  const doctorOptions: SearchableSelectOption[] = useMemo(
    () =>
      references.doctors.map((d) => ({
        id: d.id,
        label: d.name,
        sublabel: d.specialty,
        inactive: !d.isActive,
      })),
    [references.doctors]
  );

  const centerOptions: SearchableSelectOption[] = useMemo(
    () =>
      references.centers.map((c) => ({
        id: c.id,
        label: c.name,
        sublabel: c.city,
        inactive: !c.isActive,
      })),
    [references.centers]
  );

  const filteredBodyParts = useMemo(() => {
    const q = bodyPartSearch.trim().toLowerCase();
    return references.bodyParts.filter((bp) => {
      if (!bp.isActive && !bodyPartIds.includes(bp.id)) return false;
      if (!q) return true;
      return bp.name.toLowerCase().includes(q);
    });
  }, [references.bodyParts, bodyPartSearch, bodyPartIds]);

  const urlTrimmed = externalUrl.trim();
  const urlInvalid = Boolean(urlTrimmed) && !isSafeHttpUrl(urlTrimmed);

  function toggleBodyPart(id: string) {
    markDirty();
    setBodyPartIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleQuickAddSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!quickAddKind || !qaName.trim()) return;
    setQaBusy(true);
    try {
      const payload: Record<string, unknown> = {
        kind: quickAddKind,
        name: qaName.trim(),
      };
      if (quickAddKind === "type") payload.requiresBodyPart = qaRequiresBodyPart;
      if (quickAddKind === "doctor" && qaExtra.trim()) payload.specialty = qaExtra.trim();
      if (quickAddKind === "center" && qaExtra.trim()) payload.city = qaExtra.trim();

      const res = await fetch("/api/medical-documents/references", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "ثبت مورد جدید ناموفق بود.");
      }

      const created = data.item || data.type || data.bodyPart || data.doctor || data.center || data;
      await onReferencesUpdated();

      if (created?.id) {
        markDirty();
        if (quickAddKind === "type") setDocumentTypeId(created.id);
        if (quickAddKind === "bodyPart") {
          setBodyPartIds((prev) =>
            prev.includes(created.id) ? prev : [...prev, created.id]
          );
        }
        if (quickAddKind === "doctor") setDoctorId(created.id);
        if (quickAddKind === "center") setMedicalCenterId(created.id);
      }

      setQuickAddKind(null);
      setQaName("");
      setQaExtra("");
      setQaRequiresBodyPart(false);
      onNotify("مورد جدید اضافه و انتخاب شد.", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در افزودن مورد جدید",
        "error"
      );
    } finally {
      setQaBusy(false);
    }
  }

  function validateAndQueueFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const accepted: PendingUploadItem[] = [];
    const rejectedErrors: string[] = [];

    for (const file of files) {
      const mime = file.type.toLowerCase();
      const isPdf = mime === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      const isAllowedMime =
        ACCEPTED_MIMES.has(mime) ||
        /\.(pdf|jpe?g|png|webp)$/i.test(file.name);

      if (!isAllowedMime) {
        rejectedErrors.push(
          `فایل «${file.name}» مجاز نیست (فقط PDF، JPEG، PNG یا WebP).`
        );
        continue;
      }

      const maxBytes = (isPdf ? maxPdfMb : maxImageMb) * 1024 * 1024;
      if (file.size > maxBytes) {
        rejectedErrors.push(
          `حجم فایل «${file.name}» (${formatBytesFa(file.size)}) بیش از حد مجاز (${toPersianDigits(
            isPdf ? maxPdfMb : maxImageMb
          )} مگابایت) است.`
        );
        continue;
      }

      accepted.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        caption: "",
        status: "queued",
        progress: 0,
        previewUrl: !isPdf ? URL.createObjectURL(file) : undefined,
      });
    }

    if (rejectedErrors.length > 0) {
      onNotify(rejectedErrors[0], "error");
    }

    if (accepted.length > 0) {
      markDirty();
      setPendingUploads((prev) => [...prev, ...accepted]);

      // In edit mode (document already exists on server), upload sequentially right away
      if (persistedDocId) {
        void uploadQueueSequentially(persistedDocId, accepted);
      }
    }
  }

  async function uploadSinglePendingItem(
    docId: string,
    item: PendingUploadItem
  ): Promise<boolean> {
    setPendingUploads((prev) =>
      prev.map((x) =>
        x.localId === item.localId
          ? { ...x, status: "uploading", progress: 1, error: undefined }
          : x
      )
    );

    try {
      const { attachment, duplicateWarning } = await uploadSingleFileXHR(
        docId,
        item.file,
        item.caption,
        (pct) => {
          setPendingUploads((prev) =>
            prev.map((x) =>
              x.localId === item.localId ? { ...x, progress: pct } : x
            )
          );
        }
      );

      setPendingUploads((prev) =>
        prev.map((x) =>
          x.localId === item.localId
            ? {
                ...x,
                status: "done",
                progress: 100,
                uploadedAttachment: attachment,
                duplicateWarning,
              }
            : x
        )
      );

      setExistingAttachments((prev) => {
        if (prev.some((a) => a.id === attachment.id)) return prev;
        return [...prev, attachment];
      });
      setCaptionEdits((prev) => ({
        ...prev,
        [attachment.id]: attachment.caption ?? item.caption ?? "",
      }));

      if (duplicateWarning?.exists && duplicateWarning.matchingDocuments.length > 0) {
        setDuplicateWarnings((prev) => [
          ...prev,
          { fileName: item.file.name, warning: duplicateWarning },
        ]);
      }

      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "آپلود فایل با خطا مواجه شد.";
      setPendingUploads((prev) =>
        prev.map((x) =>
          x.localId === item.localId
            ? { ...x, status: "error", error: message }
            : x
        )
      );
      return false;
    }
  }

  async function uploadQueueSequentially(
    docId: string,
    items: PendingUploadItem[]
  ): Promise<boolean> {
    let allOk = true;
    for (const item of items) {
      if (item.status === "done") continue;
      const ok = await uploadSinglePendingItem(docId, item);
      if (!ok) allOk = false;
    }
    return allOk;
  }

  function movePending(index: number, delta: -1 | 1) {
    setPendingUploads((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function removePending(localId: string) {
    setPendingUploads((prev) => {
      const found = prev.find((x) => x.localId === localId);
      if (found?.previewUrl) URL.revokeObjectURL(found.previewUrl);
      return prev.filter((x) => x.localId !== localId);
    });
  }

  async function moveExistingAttachment(index: number, delta: -1 | 1) {
    if (!persistedDocId) return;
    const target = index + delta;
    if (target < 0 || target >= existingAttachments.length) return;

    const reordered = [...existingAttachments];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    setExistingAttachments(reordered);

    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(persistedDocId)}/attachments`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order: reordered.map((a) => a.id) }),
        }
      );
      if (!res.ok) throw new Error("خطا در ذخیره ترتیب پیوست‌ها");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در تغییر ترتیب پیوست",
        "error"
      );
    }
  }

  async function saveExistingCaption(attachmentId: string) {
    if (!persistedDocId) return;
    setBusyAttachmentId(attachmentId);
    try {
      const caption = captionEdits[attachmentId] ?? "";
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(persistedDocId)}/attachments`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attachmentId, caption }),
        }
      );
      if (!res.ok) throw new Error("ذخیره توضیح پیوست ناموفق بود.");
      setExistingAttachments((prev) =>
        prev.map((a) => (a.id === attachmentId ? { ...a, caption } : a))
      );
      onNotify("توضیح پیوست ذخیره شد.", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در ذخیره توضیح پیوست",
        "error"
      );
    } finally {
      setBusyAttachmentId(null);
    }
  }

  async function deleteExistingAttachment(attachmentId: string) {
    if (!persistedDocId) return;
    setBusyAttachmentId(attachmentId);
    try {
      const res = await fetch(
        `/api/medical-documents/${encodeURIComponent(
          persistedDocId
        )}/attachments/${encodeURIComponent(attachmentId)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "حذف از فرم ویرایش سند" }),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "حذف پیوست ناموفق بود.");
      }
      setExistingAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
      onNotify("پیوست حذف شد.", "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "خطا در حذف پیوست", "error");
    } finally {
      setBusyAttachmentId(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!documentDate) {
      setFormError("لطفاً تاریخ سند را انتخاب کنید.");
      return;
    }
    if (!documentTypeId) {
      setFormError("لطفاً نوع سند را انتخاب کنید.");
      return;
    }
    if (urlInvalid) {
      setFormError("لینک خارجی باید با http:// یا https:// شروع شود.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        documentDate,
        status,
        documentTypeId,
        doctorId: doctorId || null,
        medicalCenterId: medicalCenterId || null,
        bodyPartIds,
        description: description.trim() || null,
        extractedText: extractedText.trim() ? extractedText : null,
        internalNotes: internalNotes.trim() ? internalNotes : null,
        physicalLocation: physicalLocation.trim() || null,
        deliveredToDoctorAt: deliveredToDoctorAt || null,
        returnedFromDoctorAt: returnedFromDoctorAt || null,
        isPinned,
        externalUrl: urlTrimmed || null,
        hasCd,
        hasFilm,
        hasPrintedReport,
        physicalMaterialsNote: physicalMaterialsNote.trim() || null,
      };

      const isUpdating = Boolean(persistedDocId);
      const endpoint = isUpdating
        ? `/api/medical-documents/${encodeURIComponent(persistedDocId!)}`
        : "/api/medical-documents";

      const res = await fetch(endpoint, {
        method: isUpdating ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.document) {
        throw new Error(data.error || "ذخیره سند با خطا مواجه شد.");
      }

      const savedDoc = data.document as MedicalDocItem;
      setPersistedDocId(savedDoc.id);
      setPersistedDoc(savedDoc);

      // Upload any queued or failed files sequentially ONE-BY-ONE via XHR
      const remainingToUpload = pendingUploads.filter((x) => x.status !== "done");
      if (remainingToUpload.length > 0) {
        const allUploaded = await uploadQueueSequentially(
          savedDoc.id,
          remainingToUpload
        );
        if (!allUploaded) {
          setFormError(
            "اطلاعات سند ذخیره شد، اما آپلود یک یا چند پیوست با خطا مواجه شد. می‌توانید با دکمه «تلاش مجدد» فایل‌های ناموفق را دوباره ارسال کنید."
          );
          setSubmitting(false);
          return;
        }
      }

      // Refresh full doc so parent receives complete attachments
      let finalDoc = savedDoc;
      try {
        const freshRes = await fetch(
          `/api/medical-documents/${encodeURIComponent(savedDoc.id)}`
        );
        if (freshRes.ok) {
          const freshData = await freshRes.json();
          if (freshData.document) finalDoc = freshData.document;
        }
      } catch {
        // fallback to savedDoc
      }

      setDirty(false);
      onDirtyChange?.(false);
      onSaved(finalDoc, isEditInitial ? "edit" : "create");
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "خطا در ذخیره سند پزشکی"
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm">
        <div>
          <h2 className="text-base font-black text-slate-900 dark:text-slate-100">
            {isEditInitial
              ? `ویرایش سند پزشکی (${toPersianDigits(initialDocument?.registrationNumber)})`
              : persistedDoc
                ? `تکمیل پیوست‌های سند (${toPersianDigits(persistedDoc.registrationNumber)})`
                : "ثبت سند پزشکی جدید"}
          </h2>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
            شماره ثبت سند به صورت خودکار و یکتا توسط سامانه صادر می‌شود.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              markDirty();
              setIsPinned((p) => !p);
            }}
            className={`min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border text-xs font-bold transition ${
              isPinned
                ? "bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300"
                : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
            }`}
          >
            <Pin className={`w-4 h-4 ${isPinned ? "fill-current" : ""}`} />
            {isPinned ? "سند مهم / پین‌شده" : "پین کردن سند"}
          </button>

          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition"
            >
              بازگشت
            </button>
          )}
        </div>
      </div>

      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-4 text-xs font-bold text-rose-700 dark:text-rose-300"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{formError}</span>
        </div>
      )}

      {/* Duplicate Warning Banner (SHA-256) */}
      {duplicateWarnings.length > 0 && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-black text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              هشدار فایل تکراری (فایل با موفقیت ذخیره شد و حذف نشده است)
            </div>
            <button
              type="button"
              onClick={() => setDuplicateWarnings([])}
              className="text-amber-700 dark:text-amber-300 hover:opacity-75 p-1"
              aria-label="بستن هشدار"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <ul className="space-y-1 text-xs font-medium text-amber-800 dark:text-amber-300">
            {duplicateWarnings.map((dw, idx) => (
              <li key={idx}>
                فایل «{dw.fileName}» از نظر محتوا (SHA-256) مشابه پیوست ثبت‌شده در سند{" "}
                {dw.warning.matchingDocuments
                  .map((m) => `شماره ${toPersianDigits(m.registrationNumber)} (${m.originalName})`)
                  .join("، ")}{" "}
                است.
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Inline Quick Add Drawer */}
      {quickAddKind && (
        <div className="rounded-2xl border-2 border-emerald-400 dark:border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-emerald-900 dark:text-emerald-200">
              {quickAddKind === "type"
                ? "افزودن سریع نوع سند جدید"
                : quickAddKind === "bodyPart"
                  ? "افزودن سریع اندام / ناحیه بدن جدید"
                  : quickAddKind === "doctor"
                    ? "ثبت سریع پزشک جدید"
                    : "ثبت سریع مرکز درمانی جدید"}
            </span>
            <button
              type="button"
              onClick={() => setQuickAddKind(null)}
              className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-white/60 dark:hover:bg-slate-800"
              aria-label="بستن"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
            <input
              type="text"
              value={qaName}
              onChange={(e) => setQaName(e.target.value)}
              placeholder="عنوان / نام..."
              className="sm:col-span-5 min-h-11 px-3 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
            />
            {quickAddKind === "doctor" && (
              <input
                type="text"
                value={qaExtra}
                onChange={(e) => setQaExtra(e.target.value)}
                placeholder="تخصص (اختیاری)"
                className="sm:col-span-4 min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
              />
            )}
            {quickAddKind === "center" && (
              <input
                type="text"
                value={qaExtra}
                onChange={(e) => setQaExtra(e.target.value)}
                placeholder="شهر (اختیاری)"
                className="sm:col-span-4 min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
              />
            )}
            {quickAddKind === "type" && (
              <label className="sm:col-span-4 min-h-11 flex items-center gap-2 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={qaRequiresBodyPart}
                  onChange={(e) => setQaRequiresBodyPart(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600"
                />
                مرتبط با اندام
              </label>
            )}
            <div
              className={
                quickAddKind === "bodyPart" ? "sm:col-span-7 flex justify-end" : "sm:col-span-3"
              }
            >
              <button
                type="button"
                onClick={handleQuickAddSubmit}
                disabled={qaBusy || !qaName.trim()}
                className="w-full sm:w-auto min-h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                {qaBusy ? "در حال ثبت..." : "ثبت و انتخاب"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Section 1: اطلاعات پایه */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2.5">
          ۱. اطلاعات پایه سند
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* تاریخ سند */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              تاریخ سند <span className="text-rose-500">*</span>
            </label>
            <JalaliDatePicker
              value={documentDate}
              onChange={(val) => {
                markDirty();
                setDocumentDate(val);
              }}
              required
              ariaLabel="تاریخ سند"
              placeholder="انتخاب تاریخ سند"
            />
          </div>

          {/* وضعیت */}
          <div className="space-y-1.5 lg:col-span-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              وضعیت سند
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(["CURRENT", "DOCTOR", "ARCHIVED"] as DocumentStatus[]).map((st) => {
                const active = status === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      markDirty();
                      setStatus(st);
                    }}
                    className={`min-h-11 px-3 rounded-xl border text-xs font-bold transition flex items-center justify-center gap-2 ${
                      active
                        ? STATUS_META[st].activeButtonClass
                        : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        active ? "bg-white" : STATUS_META[st].dotClass
                      }`}
                    />
                    {STATUS_META[st].label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* نوع سند */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                نوع سند <span className="text-rose-500">*</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setQuickAddKind("type");
                  setQaName("");
                  setQaExtra("");
                  setQaRequiresBodyPart(false);
                }}
                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <Plus className="w-3.5 h-3.5" />
                افزودن نوع جدید
              </button>
            </div>
            <SearchableSelect
              value={documentTypeId}
              onChange={(id) => {
                markDirty();
                setDocumentTypeId(id);
              }}
              options={typeOptions}
              placeholder="انتخاب نوع سند..."
              allowClear={false}
              ariaLabel="نوع سند"
            />
          </div>

          {/* اندام‌ها / نواحی بدن */}
          <div ref={bodyPartRef} className="space-y-1.5 md:col-span-2 relative">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                اندام‌ها / نواحی بدن{" "}
                {selectedDocType?.requiresBodyPart ? (
                  <span className="text-amber-600 dark:text-amber-400 text-[11px]">
                    (توصیه‌شده برای این نوع سند)
                  </span>
                ) : (
                  <span className="text-slate-400 text-[11px]">(اختیاری)</span>
                )}
              </label>
              <button
                type="button"
                onClick={() => {
                  setQuickAddKind("bodyPart");
                  setQaName("");
                  setQaExtra("");
                }}
                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <Plus className="w-3.5 h-3.5" />
                افزودن ناحیه جدید
              </button>
            </div>

            <div className="min-h-11 p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex flex-wrap items-center gap-1.5">
              {bodyPartIds.map((bpId) => {
                const bp = references.bodyParts.find((b) => b.id === bpId);
                return (
                  <span
                    key={bpId}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-800 dark:text-emerald-200"
                  >
                    {bp?.name ?? bpId}
                    <button
                      type="button"
                      onClick={() => toggleBodyPart(bpId)}
                      className="hover:text-rose-600"
                      aria-label={`حذف ${bp?.name ?? ""}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                );
              })}
              <input
                type="text"
                value={bodyPartSearch}
                onFocus={() => setBodyPartOpen(true)}
                onChange={(e) => {
                  setBodyPartSearch(e.target.value);
                  setBodyPartOpen(true);
                }}
                placeholder={
                  bodyPartIds.length === 0
                    ? "جستجو و انتخاب یک یا چند اندام/ناحیه..."
                    : "افزودن ناحیه دیگر..."
                }
                className="flex-1 min-w-[140px] bg-transparent text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none px-1 py-1"
              />
            </div>

            {bodyPartOpen && (
              <div className="absolute z-40 mt-1 w-full rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl max-h-52 overflow-y-auto p-1.5">
                {filteredBodyParts.length === 0 ? (
                  <div className="py-3 text-center text-xs font-bold text-slate-400">
                    ناحیه‌ای یافت نشد
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                    {filteredBodyParts.map((bp) => {
                      const checked = bodyPartIds.includes(bp.id);
                      return (
                        <button
                          key={bp.id}
                          type="button"
                          onClick={() => toggleBodyPart(bp.id)}
                          className={`min-h-10 px-3 py-1.5 rounded-xl text-right text-xs font-bold flex items-center justify-between gap-2 transition ${
                            checked
                              ? "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                              : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          }`}
                        >
                          <span className="truncate">{bp.name}</span>
                          {checked && <Check className="w-4 h-4 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section 2: پزشک و مرکز درمانی */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2.5">
          ۲. پزشک، مرکز درمانی و گردش سند
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* پزشک */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                پزشک تجویزکننده / معالج
              </label>
              <button
                type="button"
                onClick={() => {
                  setQuickAddKind("doctor");
                  setQaName("");
                  setQaExtra("");
                }}
                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <Plus className="w-3.5 h-3.5" />
                ثبت پزشک جدید
              </button>
            </div>
            <SearchableSelect
              value={doctorId}
              onChange={(id) => {
                markDirty();
                setDoctorId(id);
              }}
              options={doctorOptions}
              placeholder="انتخاب پزشک (اختیاری)..."
              ariaLabel="پزشک تجویزکننده"
            />
          </div>

          {/* مرکز درمانی */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                مرکز درمانی / آزمایشگاه / تصویربرداری
              </label>
              <button
                type="button"
                onClick={() => {
                  setQuickAddKind("center");
                  setQaName("");
                  setQaExtra("");
                }}
                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <Plus className="w-3.5 h-3.5" />
                ثبت مرکز جدید
              </button>
            </div>
            <SearchableSelect
              value={medicalCenterId}
              onChange={(id) => {
                markDirty();
                setMedicalCenterId(id);
              }}
              options={centerOptions}
              placeholder="انتخاب مرکز درمانی (اختیاری)..."
              ariaLabel="مرکز درمانی"
            />
          </div>

          {/* تاریخ تحویل به پزشک */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              تاریخ تحویل به پزشک (اختیاری)
            </label>
            <JalaliDatePicker
              value={deliveredToDoctorAt}
              onChange={(val) => {
                markDirty();
                setDeliveredToDoctorAt(val);
              }}
              ariaLabel="تاریخ تحویل به پزشک"
              placeholder="انتخاب تاریخ تحویل"
            />
          </div>

          {/* تاریخ بازگشت از پزشک */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              تاریخ بازگشت از پزشک (اختیاری)
            </label>
            <JalaliDatePicker
              value={returnedFromDoctorAt}
              onChange={(val) => {
                markDirty();
                setReturnedFromDoctorAt(val);
              }}
              ariaLabel="تاریخ بازگشت از پزشک"
              placeholder="انتخاب تاریخ بازگشت"
            />
          </div>
        </div>
      </section>

      {/* Section 3: مدارک فیزیکی و لینک خارجی */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2.5">
          ۳. مدارک فیزیکی، محل نگهداری و لینک خارجی
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label
            className={`min-h-11 px-3.5 py-2 rounded-xl border flex items-center gap-2.5 cursor-pointer transition ${
              hasCd
                ? "bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-700 text-sky-800 dark:text-sky-200"
                : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
            }`}
          >
            <input
              type="checkbox"
              checked={hasCd}
              onChange={(e) => {
                markDirty();
                setHasCd(e.target.checked);
              }}
              className="w-4 h-4 accent-sky-600"
            />
            <Disc3 className="w-4 h-4 shrink-0" />
            <span className="text-xs font-bold">CD / DVD دارد</span>
          </label>

          <label
            className={`min-h-11 px-3.5 py-2 rounded-xl border flex items-center gap-2.5 cursor-pointer transition ${
              hasFilm
                ? "bg-indigo-50 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-700 text-indigo-800 dark:text-indigo-200"
                : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
            }`}
          >
            <input
              type="checkbox"
              checked={hasFilm}
              onChange={(e) => {
                markDirty();
                setHasFilm(e.target.checked);
              }}
              className="w-4 h-4 accent-indigo-600"
            />
            <Film className="w-4 h-4 shrink-0" />
            <span className="text-xs font-bold">کلیشه دارد</span>
          </label>

          <label
            className={`min-h-11 px-3.5 py-2 rounded-xl border flex items-center gap-2.5 cursor-pointer transition ${
              hasPrintedReport
                ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200"
                : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
            }`}
          >
            <input
              type="checkbox"
              checked={hasPrintedReport}
              onChange={(e) => {
                markDirty();
                setHasPrintedReport(e.target.checked);
              }}
              className="w-4 h-4 accent-emerald-600"
            />
            <Printer className="w-4 h-4 shrink-0" />
            <span className="text-xs font-bold">گزارش چاپی دارد</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              توضیح مدارک فیزیکی
            </label>
            <input
              type="text"
              value={physicalMaterialsNote}
              onChange={(e) => {
                markDirty();
                setPhysicalMaterialsNote(e.target.value);
              }}
              placeholder="مثلاً: ۲ برگ کلیشه بزرگ + ۱ عدد سی‌دی..."
              className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              محل نگهداری فیزیکی
            </label>
            <input
              type="text"
              value={physicalLocation}
              onChange={(e) => {
                markDirty();
                setPhysicalLocation(e.target.value);
              }}
              placeholder="مثلاً: زونکن سبز مدارک، قفسه بالای میز..."
              className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="space-y-1.5 md:col-span-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              لینک خارجی (جواب آنلاین آزمایشگاه / PACS تصویربرداری)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                dir="ltr"
                value={externalUrl}
                onChange={(e) => {
                  markDirty();
                  setExternalUrl(e.target.value);
                }}
                placeholder="https://..."
                className={`flex-1 min-h-11 px-3.5 rounded-xl border bg-white dark:bg-slate-800 text-xs font-bold text-left focus:outline-none ${
                  urlInvalid
                    ? "border-rose-500 text-rose-700 dark:text-rose-300"
                    : "border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:border-emerald-500"
                }`}
              />
              {urlTrimmed && !urlInvalid && (
                <a
                  href={urlTrimmed}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-11 inline-flex items-center justify-center gap-1.5 px-4 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 text-xs font-bold hover:bg-sky-100 dark:hover:bg-sky-900/60 transition shrink-0"
                >
                  <ExternalLink className="w-4 h-4" />
                  پیش‌نمایش لینک
                </a>
              )}
            </div>
            {urlInvalid && (
              <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                آدرس لینک معتبر نیست. آدرس باید با http:// یا https:// شروع شود.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Section 4: توضیحات، متن گزارش/ترجمه و یادداشت داخلی */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2.5">
          ۴. توضیحات، متن گزارش / ترجمه و یادداشت محرمانه
        </h3>

        <div className="space-y-1.5">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
            توضیحات کوتاه / خلاصه سند
          </label>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => {
              markDirty();
              setDescription(e.target.value);
            }}
            placeholder="خلاصه‌ای کوتاه برای شناسایی سریع سند در فهرست..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 leading-relaxed"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
              متن کامل گزارش / ترجمه فارسی یا انگلیسی
            </label>
            <span className="text-[11px] font-medium text-slate-400">
              پشتیبانی از متن ترکیبی فارسی و انگلیسی با حفظ خطوط جدید
            </span>
          </div>
          <textarea
            rows={7}
            dir="auto"
            value={extractedText}
            onChange={(e) => {
              markDirty();
              setExtractedText(e.target.value);
            }}
            placeholder="متن تایپ‌شده گزارش رادیولوژی، آزمایش یا ترجمه فارسی آن را اینجا وارد کنید..."
            className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 whitespace-pre-wrap leading-relaxed"
          />
        </div>

        {/* Private Internal Notes (Admin Only) */}
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/50 dark:bg-amber-950/20 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs font-black text-amber-900 dark:text-amber-200">
              <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              یادداشت خصوصی داخلی
            </label>
            <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-900/60 text-[11px] font-bold text-amber-800 dark:text-amber-200">
              فقط قابل مشاهده برای مدیر
            </span>
          </div>
          <textarea
            rows={3}
            value={internalNotes}
            onChange={(e) => {
              markDirty();
              setInternalNotes(e.target.value);
            }}
            placeholder="یادداشت‌های شخصی یا پیگیری‌های خانوادگی (در حالت نمایش برای پزشک، چاپ و برای کاربر مشاهده‌گر نمایش داده نمی‌شود)..."
            className="w-full p-3 rounded-xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500 leading-relaxed"
          />
        </div>
      </section>

      {/* Section 5: پیوست‌ها */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            ۵. پیوست‌ها (تصاویر و فایل‌های PDF)
          </h3>
          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
            حداکثر {toPersianDigits(maxPdfMb)} مگابایت PDF / {toPersianDigits(maxImageMb)} مگابایت تصویر
          </span>
        </div>

        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files?.length) {
              validateAndQueueFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-2xl border-2 border-dashed p-6 text-center transition ${
            dragActive
              ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30"
              : "border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40"
          }`}
        >
          <UploadCloud className="w-9 h-9 text-emerald-600 dark:text-emerald-400 mx-auto mb-2" />
          <p className="text-xs font-black text-slate-800 dark:text-slate-100">
            فایل‌ها را اینجا بکشید و رها کنید یا از دستگاه انتخاب نمایید
          </p>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1">
            فرمت‌های مجاز: PDF، JPEG، PNG، WebP — آپلود تک‌تک با نوار پیشرفت واقعی
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => {
              if (e.target.files?.length) {
                validateAndQueueFiles(e.target.files);
                e.target.value = "";
              }
            }}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 min-h-11 inline-flex items-center gap-2 px-5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-700 text-white text-xs font-bold transition shadow-sm"
          >
            <Plus className="w-4 h-4" />
            انتخاب فایل / دوربین یا گالری
          </button>
        </div>

        {/* Pending Uploads Queue */}
        {pendingUploads.filter((x) => x.status !== "done").length > 0 && (
          <div className="space-y-2.5">
            <div className="text-xs font-black text-slate-700 dark:text-slate-300">
              صف آپلود فایل‌های جدید (
              {toPersianDigits(
                pendingUploads.filter((x) => x.status !== "done").length
              )}
              )
            </div>
            {pendingUploads.map((item, idx) => {
              if (item.status === "done") return null;
              const isPdf =
                item.file.type === "application/pdf" ||
                item.file.name.toLowerCase().endsWith(".pdf");
              return (
                <div
                  key={item.localId}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-3 space-y-2.5"
                >
                  <div className="flex items-start gap-3">
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                        {isPdf ? (
                          <FileText className="w-6 h-6" />
                        ) : (
                          <FileImage className="w-6 h-6" />
                        )}
                      </div>
                    )}

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {item.file.name}
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                          {formatBytesFa(item.file.size)}
                        </span>
                      </div>

                      <input
                        type="text"
                        value={item.caption}
                        disabled={item.status === "uploading"}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPendingUploads((prev) =>
                            prev.map((x) =>
                              x.localId === item.localId
                                ? { ...x, caption: val }
                                : x
                            )
                          );
                        }}
                        placeholder="کپشن یا توضیح این پیوست (اختیاری)..."
                        className="w-full min-h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />

                      {/* Progress bar */}
                      {(item.status === "uploading" || item.progress > 0) && (
                        <div className="space-y-1">
                          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className="h-full bg-emerald-600 transition-all duration-150"
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                          <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                            در حال آپلود... {toPersianDigits(item.progress)}٪
                          </div>
                        </div>
                      )}

                      {item.status === "error" && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2">
                          <span className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                            {item.error || "خطا در آپلود"}
                          </span>
                          {persistedDocId && (
                            <button
                              type="button"
                              onClick={() =>
                                uploadSinglePendingItem(persistedDocId, item)
                              }
                              className="min-h-9 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              تلاش مجدد
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Queue reorder & remove */}
                    <div className="flex flex-col gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => movePending(idx, -1)}
                        disabled={idx === 0 || item.status === "uploading"}
                        className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 disabled:opacity-40"
                        aria-label="انتقال به بالا"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePending(idx, 1)}
                        disabled={
                          idx === pendingUploads.length - 1 ||
                          item.status === "uploading"
                        }
                        className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 disabled:opacity-40"
                        aria-label="انتقال به پایین"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePending(item.localId)}
                        disabled={item.status === "uploading"}
                        className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 disabled:opacity-40"
                        aria-label="حذف از صف"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Existing Uploaded Attachments */}
        {existingAttachments.length > 0 && (
          <div className="space-y-2.5">
            <div className="text-xs font-black text-slate-700 dark:text-slate-300">
              پیوست‌های ثبت‌شده ({toPersianDigits(existingAttachments.length)})
            </div>
            {existingAttachments.map((att, idx) => {
              const isPdf = isPdfAttachment(att);
              const isImg = isImageAttachment(att);
              const busy = busyAttachmentId === att.id;
              return (
                <div
                  key={att.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-3 flex flex-col sm:flex-row sm:items-center gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {isImg ? (
                      <img
                        src={attachmentFileUrl(att.id, { thumb: true })}
                        alt={att.originalName}
                        className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex flex-col items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                        <FileText className="w-5 h-5" />
                        {isPdf && att.pageCount ? (
                          <span className="text-[10px] font-black">
                            {toPersianDigits(att.pageCount)} ص
                          </span>
                        ) : null}
                      </div>
                    )}

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {att.originalName}
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                          {formatBytesFa(att.sizeBytes)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={captionEdits[att.id] ?? ""}
                          onChange={(e) =>
                            setCaptionEdits((prev) => ({
                              ...prev,
                              [att.id]: e.target.value,
                            }))
                          }
                          placeholder="توضیح / کپشن پیوست..."
                          className="flex-1 min-h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => saveExistingCaption(att.id)}
                          disabled={busy}
                          className="min-h-10 px-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition shrink-0"
                        >
                          ذخیره کپشن
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 justify-end">
                    <button
                      type="button"
                      onClick={() => moveExistingAttachment(idx, -1)}
                      disabled={idx === 0 || busy}
                      className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40"
                      aria-label="بالا بردن"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveExistingAttachment(idx, 1)}
                      disabled={idx === existingAttachments.length - 1 || busy}
                      className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40"
                      aria-label="پایین آوردن"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteExistingAttachment(att.id)}
                      disabled={busy}
                      className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-40"
                      aria-label="حذف پیوست"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sticky Footer Actions */}
      <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur p-3.5 shadow-lg">
        <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
          {dirty ? "تغییرات ذخیره نشده است." : "آماده ثبت سند پزشکی"}
        </div>
        <div className="flex items-center gap-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="min-h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition"
            >
              انصراف
            </button>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="min-h-11 inline-flex items-center gap-2 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black transition shadow-md shadow-emerald-600/25"
          >
            <Save className="w-4 h-4" />
            {submitting
              ? "در حال ذخیره و ارسال پیوست‌ها..."
              : isEditInitial
                ? "ذخیره تغییرات سند"
                : "ثبت نهایی سند پزشکی"}
          </button>
        </div>
      </div>
    </form>
  );
}
