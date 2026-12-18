import { tehranMoment, toPersianDigits } from "@/lib/jalali";

export type DocumentStatus = "CURRENT" | "DOCTOR" | "ARCHIVED";

export type SortOption =
  | "newest"
  | "oldest"
  | "updated"
  | "regNumber"
  | "regNumberAsc"
  | "type"
  | "doctor"
  | "center";

export interface PortalUser {
  id: string;
  fullName: string;
  role: "ADMIN" | "VIEWER" | "NURSE" | string;
}

export interface RefType {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  requiresBodyPart: boolean;
  sortOrder: number;
  _count?: { documents?: number };
}

export interface RefItem {
  id: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  _count?: { documents?: number };
}

export interface DoctorRef {
  id: string;
  name: string;
  specialty?: string | null;
  isActive: boolean;
  _count?: { documents?: number };
}

export interface CenterRef {
  id: string;
  name: string;
  city?: string | null;
  isActive: boolean;
  _count?: { documents?: number };
}

export interface MedicalDocumentReferences {
  types: RefType[];
  bodyParts: RefItem[];
  doctors: DoctorRef[];
  centers: CenterRef[];
  limits: {
    maxPdfMb: number;
    maxImageMb: number;
  };
}

export interface MedicalDocAttachment {
  id: string;
  documentId?: string;
  storageKey?: string;
  thumbKey?: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  pageCount?: number | null;
  caption?: string | null;
  sortOrder: number;
  createdAt?: string;
  uploadedBy?: { id: string; fullName: string } | null;
}

export interface MedicalDocBodyPartJoin {
  bodyPartId?: string;
  bodyPart?: { id: string; name: string; isActive?: boolean };
  id?: string;
  name?: string;
}

export interface MedicalDocHistoryItem {
  id: string;
  action: string;
  actorId?: string;
  actor?: { id: string; fullName: string; role?: string } | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  reason?: string | null;
  diffJson?: string | null;
  createdAt: string;
}

export interface MedicalDocItem {
  id: string;
  registrationNumber: string;
  documentDate: string;
  status: DocumentStatus;
  documentTypeId: string;
  documentType?: RefType | null;
  doctorId?: string | null;
  doctor?: DoctorRef | null;
  medicalCenterId?: string | null;
  medicalCenter?: CenterRef | null;
  description?: string | null;
  extractedText?: string | null;
  internalNotes?: string | null;
  physicalLocation?: string | null;
  deliveredToDoctorAt?: string | null;
  returnedFromDoctorAt?: string | null;
  isPinned: boolean;
  externalUrl?: string | null;
  hasCd: boolean;
  hasFilm: boolean;
  hasPrintedReport: boolean;
  physicalMaterialsNote?: string | null;
  createdById?: string;
  createdBy?: { id: string; fullName: string } | null;
  updatedById?: string | null;
  updatedBy?: { id: string; fullName: string } | null;
  archivedAt?: string | null;
  deletedAt?: string | null;
  deleteReason?: string | null;
  createdAt: string;
  updatedAt: string;
  bodyParts?: MedicalDocBodyPartJoin[];
  attachments?: MedicalDocAttachment[];
  attachmentCount?: number;
  history?: MedicalDocHistoryItem[];
  _count?: { attachments?: number };
}

export interface DocumentStats {
  current: number;
  doctor: number;
  archived: number;
  total: number;
  pinned: number;
  trash?: number;
  trashCount?: number;
  withAttachments?: number;
  withTranslation?: number;
}

export interface DocumentFilterState {
  q: string;
  regNo: string;
  docDateFrom: string;
  docDateTo: string;
  createdFrom: string;
  createdTo: string;
  updatedFrom: string;
  updatedTo: string;
  typeId: string;
  doctorId: string;
  centerId: string;
  bodyPartIds: string[];
  status: "" | DocumentStatus;
  hasCd: boolean;
  hasFilm: boolean;
  hasAttachments: boolean;
  hasExternalUrl: boolean;
  hasTranslation: boolean;
  pinned: boolean;
  sort: SortOption;
}

export const DEFAULT_FILTERS: DocumentFilterState = {
  q: "",
  regNo: "",
  docDateFrom: "",
  docDateTo: "",
  createdFrom: "",
  createdTo: "",
  updatedFrom: "",
  updatedTo: "",
  typeId: "",
  doctorId: "",
  centerId: "",
  bodyPartIds: [],
  status: "",
  hasCd: false,
  hasFilm: false,
  hasAttachments: false,
  hasExternalUrl: false,
  hasTranslation: false,
  pinned: false,
  sort: "newest",
};

export const STATUS_META: Record<
  DocumentStatus,
  {
    label: string;
    badgeClass: string;
    dotClass: string;
    activeButtonClass: string;
  }
> = {
  CURRENT: {
    label: "جاری",
    badgeClass:
      "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70",
    dotClass: "bg-emerald-500",
    activeButtonClass:
      "bg-emerald-600 text-white border-emerald-600 shadow-sm",
  },
  DOCTOR: {
    label: "دکتر",
    badgeClass:
      "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70",
    dotClass: "bg-amber-500",
    activeButtonClass:
      "bg-amber-600 text-white border-amber-600 shadow-sm",
  },
  ARCHIVED: {
    label: "آرشیو",
    badgeClass:
      "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
    dotClass: "bg-slate-500",
    activeButtonClass:
      "bg-slate-700 text-white border-slate-700 shadow-sm",
  },
};

export const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: "newest", label: "جدیدترین تاریخ سند" },
  { value: "oldest", label: "قدیمی‌ترین تاریخ سند" },
  { value: "updated", label: "آخرین ویرایش" },
  { value: "regNumber", label: "شماره ثبت (نزولی)" },
  { value: "regNumberAsc", label: "شماره ثبت (صعودی)" },
  { value: "type", label: "بر اساس نوع سند" },
  { value: "doctor", label: "بر اساس پزشک" },
  { value: "center", label: "بر اساس مرکز درمانی" },
];

export const HISTORY_ACTION_LABELS: Record<string, string> = {
  CREATED: "ثبت سند جدید",
  UPDATED: "ویرایش اطلاعات سند",
  STATUS_CHANGED: "تغییر وضعیت سند",
  ARCHIVED: "انتقال به آرشیو",
  RESTORED: "بازیابی سند",
  SOFT_DELETED: "انتقال به زباله‌دان",
  ATTACHMENT_ADDED: "افزودن پیوست",
  ATTACHMENT_REMOVED: "حذف پیوست",
  PIN_CHANGED: "تغییر وضعیت پین / مهم",
};

export interface DuplicateWarning {
  exists: boolean;
  matchingDocuments: Array<{
    id: string;
    registrationNumber: string;
    originalName: string;
  }>;
}

export function extractBodyParts(
  doc?: Pick<MedicalDocItem, "bodyParts"> | null
): Array<{ id: string; name: string }> {
  if (!doc?.bodyParts || !Array.isArray(doc.bodyParts)) return [];
  const result: Array<{ id: string; name: string }> = [];
  for (const item of doc.bodyParts) {
    if (item.bodyPart?.id && item.bodyPart?.name) {
      result.push({ id: item.bodyPart.id, name: item.bodyPart.name });
    } else if (item.id && item.name) {
      result.push({ id: item.id, name: item.name });
    }
  }
  return result;
}

export function toISODateOnly(dateStr?: string | null): string {
  if (!dateStr) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  try {
    const m = tehranMoment(dateStr);
    if (!m || !m.isValid()) return "";
    return m.locale("en").format("YYYY-MM-DD");
  } catch {
    return "";
  }
}

export function formatBytesFa(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return "";
  if (bytes < 1024) return `${toPersianDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) {
    return `${toPersianDigits((bytes / 1024).toFixed(1))} کیلوبایت`;
  }
  return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(2))} مگابایت`;
}

export function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isPdfAttachment(att?: Pick<MedicalDocAttachment, "mimeType" | "originalName"> | null): boolean {
  if (!att) return false;
  return (
    att.mimeType === "application/pdf" ||
    att.originalName.toLowerCase().endsWith(".pdf")
  );
}

export function isImageAttachment(att?: Pick<MedicalDocAttachment, "mimeType"> | null): boolean {
  if (!att) return false;
  return att.mimeType.startsWith("image/");
}

export function attachmentFileUrl(
  attachmentId: string,
  opts?: { thumb?: boolean; download?: boolean }
): string {
  const params = new URLSearchParams();
  if (opts?.thumb) params.set("thumb", "1");
  if (opts?.download) params.set("download", "1");
  const qs = params.toString();
  return `/api/medical-documents/attachments/${encodeURIComponent(attachmentId)}/file${qs ? `?${qs}` : ""}`;
}

export function countActiveFilters(f: DocumentFilterState): number {
  let count = 0;
  if (f.q.trim()) count++;
  if (f.regNo.trim()) count++;
  if (f.docDateFrom || f.docDateTo) count++;
  if (f.createdFrom || f.createdTo) count++;
  if (f.updatedFrom || f.updatedTo) count++;
  if (f.typeId) count++;
  if (f.doctorId) count++;
  if (f.centerId) count++;
  if (f.bodyPartIds.length > 0) count++;
  if (f.status) count++;
  if (f.hasCd) count++;
  if (f.hasFilm) count++;
  if (f.hasAttachments) count++;
  if (f.hasExternalUrl) count++;
  if (f.hasTranslation) count++;
  if (f.pinned) count++;
  return count;
}

export function buildDocumentQueryParams(
  filters: DocumentFilterState,
  extra?: { page?: number; limit?: number; deleted?: boolean }
): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.regNo.trim()) params.set("regNo", filters.regNo.trim());
  if (filters.docDateFrom) params.set("docDateFrom", filters.docDateFrom);
  if (filters.docDateTo) params.set("docDateTo", filters.docDateTo);
  if (filters.createdFrom) params.set("createdFrom", filters.createdFrom);
  if (filters.createdTo) params.set("createdTo", filters.createdTo);
  if (filters.updatedFrom) params.set("updatedFrom", filters.updatedFrom);
  if (filters.updatedTo) params.set("updatedTo", filters.updatedTo);
  if (filters.typeId) params.set("typeId", filters.typeId);
  if (filters.doctorId) params.set("doctorId", filters.doctorId);
  if (filters.centerId) params.set("centerId", filters.centerId);
  if (filters.bodyPartIds.length > 0) {
    params.set("bodyPartIds", filters.bodyPartIds.join(","));
  }
  if (filters.status) params.set("status", filters.status);
  if (filters.hasCd) params.set("hasCd", "1");
  if (filters.hasFilm) params.set("hasFilm", "1");
  if (filters.hasAttachments) params.set("hasAttachments", "1");
  if (filters.hasExternalUrl) params.set("hasExternalUrl", "1");
  if (filters.hasTranslation) params.set("hasTranslation", "1");
  if (filters.pinned) params.set("pinned", "1");
  if (filters.sort) params.set("sort", filters.sort);
  if (extra?.deleted) params.set("deleted", "1");
  if (extra?.page) params.set("page", String(extra.page));
  if (extra?.limit) params.set("limit", String(extra.limit));
  return params;
}
