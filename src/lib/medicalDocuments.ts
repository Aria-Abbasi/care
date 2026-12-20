import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import sharp from "sharp";

import { getUserFromRequest, type AuthUser } from "./auth";
import {
  formatJalaliDate,
  jalaliToISO,
  tehranMoment,
  tehranTodayISO,
  toEnglishDigits,
} from "./jalali";
import { prisma } from "./prisma";

export type MedicalDocumentStatus = "CURRENT" | "DOCTOR" | "ARCHIVED";

export const VALID_MEDICAL_DOC_STATUSES: readonly MedicalDocumentStatus[] = [
  "CURRENT",
  "DOCTOR",
  "ARCHIVED",
] as const;

export const INITIAL_MEDICAL_DOC_TYPES = [
  { id: "mdt_ultrasound", name: "سونوگرافی", slug: "ultrasound", requiresBodyPart: true, sortOrder: 1 },
  { id: "mdt_ct", name: "سی‌تی‌اسکن", slug: "ct-scan", requiresBodyPart: true, sortOrder: 2 },
  { id: "mdt_mri", name: "MRI", slug: "mri", requiresBodyPart: true, sortOrder: 3 },
  { id: "mdt_xray", name: "رادیولوژی / عکس‌برداری", slug: "radiology", requiresBodyPart: true, sortOrder: 4 },
  { id: "mdt_blood", name: "آزمایش خون", slug: "blood-test", requiresBodyPart: false, sortOrder: 5 },
  { id: "mdt_urine", name: "آزمایش ادرار", slug: "urine-test", requiresBodyPart: false, sortOrder: 6 },
  { id: "mdt_echo", name: "اکوکاردیوگرافی", slug: "echocardiography", requiresBodyPart: true, sortOrder: 7 },
  { id: "mdt_ecg", name: "نوار قلب", slug: "ecg", requiresBodyPart: false, sortOrder: 8 },
  { id: "mdt_pathology", name: "پاتولوژی", slug: "pathology", requiresBodyPart: false, sortOrder: 9 },
  { id: "mdt_report", name: "گزارش پزشکی", slug: "medical-report", requiresBodyPart: false, sortOrder: 10 },
  { id: "mdt_other", name: "سایر", slug: "other", requiresBodyPart: false, sortOrder: 99 },
] as const;

export const INITIAL_BODY_PARTS = [
  { id: "bp_head", name: "سر", sortOrder: 1 },
  { id: "bp_brain", name: "مغز", sortOrder: 2 },
  { id: "bp_ear", name: "گوش", sortOrder: 3 },
  { id: "bp_neck", name: "گردن", sortOrder: 4 },
  { id: "bp_heart", name: "قلب", sortOrder: 5 },
  { id: "bp_lung", name: "ریه", sortOrder: 6 },
  { id: "bp_chest", name: "قفسه سینه", sortOrder: 7 },
  { id: "bp_abdomen", name: "شکم", sortOrder: 8 },
  { id: "bp_stomach", name: "معده", sortOrder: 9 },
  { id: "bp_liver", name: "کبد", sortOrder: 10 },
  { id: "bp_kidney", name: "کلیه", sortOrder: 11 },
  { id: "bp_pelvis", name: "لگن", sortOrder: 12 },
  { id: "bp_spine", name: "ستون فقرات", sortOrder: 13 },
  { id: "bp_knee", name: "زانو", sortOrder: 14 },
  { id: "bp_right_leg", name: "پای راست", sortOrder: 15 },
  { id: "bp_left_leg", name: "پای چپ", sortOrder: 16 },
] as const;

export function getMaxPdfMb(): number {
  const n = Number(process.env.CARE_MED_DOC_MAX_PDF_MB);
  return Number.isFinite(n) && n > 0 ? n : 50;
}

export function getMaxImageMb(): number {
  const n = Number(process.env.CARE_MED_DOC_MAX_IMAGE_MB);
  return Number.isFinite(n) && n > 0 ? n : 20;
}

export function getMaxPdfBytes(): number {
  return Math.floor(getMaxPdfMb() * 1024 * 1024);
}

export function getMaxImageBytes(): number {
  return Math.floor(getMaxImageMb() * 1024 * 1024);
}

export const MAX_PDF_BYTES = getMaxPdfBytes();
export const MAX_IMAGE_BYTES = getMaxImageBytes();

export class MedicalDocumentValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "MedicalDocumentValidationError";
    this.status = status;
  }
}

export function getMedicalDocsDir(): string {
  const directory = path.resolve(
    process.env.CARE_MEDICAL_DOCS_DIR ||
      path.join(path.resolve(process.env.CARE_UPLOAD_DIR || "uploads"), "medical-documents")
  );
  const publicDir = path.resolve("public");
  if (directory === publicDir || directory.startsWith(publicDir + path.sep)) {
    throw new Error("Medical documents require private storage outside public/");
  }
  return directory;
}

export function getMedicalThumbsDir(): string {
  return path.join(getMedicalDocsDir(), "thumbs");
}

const ALLOWED_EXTENSIONS = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp"]);
const STORAGE_KEY_RE = /^[a-f0-9-]{36}\.(pdf|jpg|png|webp)$/;
const THUMB_KEY_RE = /^[a-f0-9-]{36}\.thumb\.webp$/;

type DetectedFormat = {
  kind: "pdf" | "jpeg" | "png" | "webp";
  mimeType: string;
  storageExt: string;
  validExts: readonly string[];
  validMimes: readonly string[];
};

function detectBufferFormat(buf: Buffer): DetectedFormat | null {
  if (buf.length >= 32 && buf.subarray(0, 5).toString("latin1") === "%PDF-") {
    const latin = buf.toString("latin1");
    const hasStructure =
      latin.includes("%%EOF") || /\/Root\b/.test(latin) || /\/Page\b/.test(latin);
    if (!hasStructure) return null;
    return {
      kind: "pdf",
      mimeType: "application/pdf",
      storageExt: "pdf",
      validExts: [".pdf"],
      validMimes: ["application/pdf"],
    };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return {
      kind: "jpeg",
      mimeType: "image/jpeg",
      storageExt: "jpg",
      validExts: [".jpg", ".jpeg"],
      validMimes: ["image/jpeg", "image/jpg", "image/pjpeg"],
    };
  }
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  ) {
    return {
      kind: "png",
      mimeType: "image/png",
      storageExt: "png",
      validExts: [".png"],
      validMimes: ["image/png"],
    };
  }
  if (
    buf.length >= 12 &&
    buf.toString("latin1", 0, 4) === "RIFF" &&
    buf.toString("latin1", 8, 12) === "WEBP"
  ) {
    return {
      kind: "webp",
      mimeType: "image/webp",
      storageExt: "webp",
      validExts: [".webp"],
      validMimes: ["image/webp"],
    };
  }
  return null;
}

export function estimatePdfPageCount(buf: Buffer): number {
  const latin = buf.toString("latin1");
  const matches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches && matches.length > 0 ? matches.length : 1;
}

export function sanitizeDownloadFilename(name: string): string {
  const cleaned = name
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[\/\\:*?"<>|]/g, "_")
    .replace(/\.\.+/g, ".")
    .trim();
  return cleaned || "document";
}

function validateUploadedFilename(rawName: string): string {
  if (!rawName || typeof rawName !== "string") {
    throw new MedicalDocumentValidationError("نام فایل نامعتبر است.", 400);
  }
  if (
    rawName.includes("\0") ||
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\")
  ) {
    throw new MedicalDocumentValidationError("نام فایل حاوی کاراکترهای غیرمجاز است.", 400);
  }
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.length > 255) {
    throw new MedicalDocumentValidationError("نام فایل نامعتبر یا بیش از حد طولانی است.", 400);
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    throw new MedicalDocumentValidationError(
      "فرمت فایل مجاز نیست. فقط فایل‌های PDF، JPG، PNG و WEBP پذیرفته می‌شوند.",
      400
    );
  }
  return trimmed;
}

export interface SavedMedicalAttachment {
  storageKey: string;
  thumbKey: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number | null;
  discard: () => Promise<void>;
}

export async function saveMedicalAttachment(file: File): Promise<SavedMedicalAttachment> {
  const originalName = validateUploadedFilename(file.name);
  const ext = path.extname(originalName).toLowerCase();

  const maxAllowedPreCheck = Math.max(getMaxPdfBytes(), getMaxImageBytes());
  if (!file.size || file.size <= 0) {
    throw new MedicalDocumentValidationError("فایل خالی است.", 400);
  }
  if (file.size > maxAllowedPreCheck) {
    throw new MedicalDocumentValidationError("حجم فایل بیش از حد مجاز است.", 413);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length === 0) {
    throw new MedicalDocumentValidationError("فایل خالی است.", 400);
  }

  const detected = detectBufferFormat(buffer);
  if (!detected) {
    throw new MedicalDocumentValidationError(
      "محتوای فایل معتبر نیست یا با فرمت‌های مجاز (PDF/JPG/PNG/WEBP) مطابقت ندارد.",
      400
    );
  }

  if (!detected.validExts.includes(ext)) {
    throw new MedicalDocumentValidationError(
      "پسوند فایل با محتوای واقعی آن مطابقت ندارد.",
      400
    );
  }

  const declaredMime = (file.type || "").toLowerCase().trim();
  if (
    declaredMime &&
    declaredMime !== "application/octet-stream" &&
    !detected.validMimes.includes(declaredMime)
  ) {
    throw new MedicalDocumentValidationError(
      "نوع MIME فایل با محتوای واقعی آن مطابقت ندارد.",
      400
    );
  }

  if (detected.kind === "pdf") {
    const maxPdf = getMaxPdfBytes();
    if (buffer.length > maxPdf) {
      throw new MedicalDocumentValidationError(
        `حجم فایل PDF نباید بیشتر از ${getMaxPdfMb()} مگابایت باشد.`,
        413
      );
    }
  } else {
    const maxImg = getMaxImageBytes();
    if (buffer.length > maxImg) {
      throw new MedicalDocumentValidationError(
        `حجم تصویر نباید بیشتر از ${getMaxImageMb()} مگابایت باشد.`,
        413
      );
    }
  }

  // Exact SHA-256 of untouched original bytes
  const sha256 = createHash("sha256").update(buffer).digest("hex");

  let thumbBuffer: Buffer | null = null;
  let pageCount: number | null = null;

  if (detected.kind === "pdf") {
    pageCount = estimatePdfPageCount(buffer);
  } else {
    try {
      const img = sharp(buffer, { limitInputPixels: 100_000_000, failOn: "error" });
      const meta = await img.metadata();
      if (meta.format !== detected.kind) {
        throw new Error("Image format mismatch");
      }
      thumbBuffer = await sharp(buffer, { limitInputPixels: 100_000_000, failOn: "none" })
        .rotate()
        .resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    } catch {
      throw new MedicalDocumentValidationError("فایل تصویر خراب یا نامعتبر است.", 400);
    }
  }

  const id = randomUUID();
  const storageKey = `${id}.${detected.storageExt}`;
  const thumbKey = thumbBuffer ? `${id}.thumb.webp` : null;

  const docsDir = getMedicalDocsDir();
  const thumbsDir = getMedicalThumbsDir();
  await mkdir(docsDir, { recursive: true, mode: 0o700 });
  if (thumbKey) {
    await mkdir(thumbsDir, { recursive: true, mode: 0o700 });
  }

  const destPath = path.join(docsDir, storageKey);
  const thumbPath = thumbKey ? path.join(thumbsDir, thumbKey) : null;

  // Preserve original file BYTE-FOR-BYTE
  await writeFile(destPath, buffer, { flag: "wx", mode: 0o600 });
  if (thumbBuffer && thumbPath) {
    try {
      await writeFile(thumbPath, thumbBuffer, { flag: "wx", mode: 0o600 });
    } catch (err) {
      await unlink(destPath).catch(() => {});
      throw err;
    }
  }

  const discard = async () => {
    await unlink(destPath).catch(() => {});
    if (thumbPath) {
      await unlink(thumbPath).catch(() => {});
    }
  };

  return {
    storageKey,
    thumbKey,
    originalName,
    mimeType: detected.mimeType,
    sizeBytes: buffer.length,
    sha256,
    pageCount,
    discard,
  };
}

export async function readMedicalAttachmentFile(
  storageKey: string,
  isThumb = false
): Promise<Buffer | null> {
  if (!storageKey || typeof storageKey !== "string") return null;
  if (isThumb) {
    if (!THUMB_KEY_RE.test(storageKey)) return null;
  } else {
    if (!STORAGE_KEY_RE.test(storageKey)) return null;
  }

  const baseDir = isThumb ? getMedicalThumbsDir() : getMedicalDocsDir();
  const resolved = path.resolve(baseDir, storageKey);
  if (!resolved.startsWith(baseDir + path.sep)) return null;

  const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export function normalizeMedicalSearch(text: string | null | undefined): string {
  if (!text) return "";
  return toEnglishDigits(text)
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D-\u200F\u202A-\u202E\uFEFF]/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\u064A/g, "\u06CC") // Arabic yeh -> Persian yeh
    .replace(/\u0649/g, "\u06CC") // Alef maksura -> Persian yeh
    .replace(/\u0643/g, "\u06A9") // Arabic kaf -> Persian kaf
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function matchesNormalizedSearch(
  haystackParts: Array<string | null | undefined>,
  query: string
): boolean {
  const normQuery = normalizeMedicalSearch(query);
  if (!normQuery) return true;
  const combined = normalizeMedicalSearch(haystackParts.filter(Boolean).join(" "));
  if (!combined) return false;
  if (combined.includes(normQuery)) return true;
  const compactCombined = combined.replace(/\s+/g, "");
  const compactQuery = normQuery.replace(/\s+/g, "");
  if (compactCombined.includes(compactQuery)) return true;

  const tokens = normQuery.split(" ").filter(Boolean);
  if (tokens.length > 1) {
    return tokens.every((tok) => combined.includes(tok) || compactCombined.includes(tok));
  }
  return false;
}

export function validateExternalUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) return null;
  if (typeof url !== "string") {
    throw new MedicalDocumentValidationError("لینک خارجی نامعتبر است.", 400);
  }
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2000) {
    throw new MedicalDocumentValidationError("آدرس لینک خارجی بیش از حد طولانی است.", 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MedicalDocumentValidationError(
      "فرمت لینک خارجی نامعتبر است. لینک باید با http:// یا https:// شروع شود.",
      400
    );
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new MedicalDocumentValidationError(
      "لینک خارجی فقط با پروتکل http:// یا https:// مجاز است.",
      400
    );
  }
  return trimmed;
}

export function parseMedicalDate(
  input: string | Date | null | undefined,
  fallbackToToday = false
): Date | null {
  if (input === null || input === undefined || input === "") {
    if (!fallbackToToday) return null;
    return new Date(`${tehranTodayISO()}T12:00:00+03:30`);
  }
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new MedicalDocumentValidationError("تاریخ نامعتبر است.", 400);
    }
    return input;
  }
  if (typeof input !== "string") {
    throw new MedicalDocumentValidationError("تاریخ نامعتبر است.", 400);
  }
  const raw = toEnglishDigits(input).trim();
  if (!raw) {
    return fallbackToToday ? new Date(`${tehranTodayISO()}T12:00:00+03:30`) : null;
  }

  // Jalali YYYY/MM/DD or YYYY-MM-DD (year 1300-1599)
  const jMatch = raw.match(/^(1[345]\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (jMatch) {
    const iso = jalaliToISO(Number(jMatch[1]), Number(jMatch[2]), Number(jMatch[3]));
    if (!iso) {
      throw new MedicalDocumentValidationError("تاریخ شمسی نامعتبر است.", 400);
    }
    return new Date(`${iso}T12:00:00+03:30`);
  }

  // Gregorian YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const m = tehranMoment(`${raw}T12:00:00+03:30`);
    if (!m.isValid() || m.locale("en").format("YYYY-MM-DD") !== raw) {
      throw new MedicalDocumentValidationError("تاریخ میلادی نامعتبر است.", 400);
    }
    return m.toDate();
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new MedicalDocumentValidationError("فرمت تاریخ نامعتبر است.", 400);
  }
  return parsed;
}

export function parseTehranBoundaryDate(
  input: string | null | undefined,
  boundary: "start" | "end"
): Date | null {
  if (!input || !input.trim()) return null;
  const raw = toEnglishDigits(input).trim();
  // A calendar filter is a Tehran day, independent of the browser's zone.
  // Never let Date.parse reinterpret an invalid Jalali date as Gregorian.
  if (/^(?:1[345]\d{2}[/-]\d{1,2}[/-]\d{1,2}|\d{4}-\d{2}-\d{2})$/.test(raw)) {
    try {
      const m = tehranMoment(parseMedicalDate(raw));
      return (boundary === "start" ? m.startOf("day") : m.endOf("day")).toDate();
    } catch (error) {
      if (error instanceof MedicalDocumentValidationError) return null;
      throw error;
    }
  }
  // Retain support for clients supplying an exact ISO instant.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) return null;
  const instant = tehranMoment(raw);
  return instant.isValid() ? instant.toDate() : null;
}

export function medicalDateFilters(sp: URLSearchParams) {
  const dates = {
    docDateFrom: parseTehranBoundaryDate(sp.get("docDateFrom"), "start"),
    docDateTo: parseTehranBoundaryDate(sp.get("docDateTo"), "end"),
    createdFrom: parseTehranBoundaryDate(sp.get("createdFrom"), "start"),
    createdTo: parseTehranBoundaryDate(sp.get("createdTo"), "end"),
    updatedFrom: parseTehranBoundaryDate(sp.get("updatedFrom"), "start"),
    updatedTo: parseTehranBoundaryDate(sp.get("updatedTo"), "end"),
  };
  for (const [key, date] of Object.entries(dates)) {
    if (sp.get(key) && !date) return null;
  }
  for (const key of ["docDate", "created", "updated"] as const) {
    const from = dates[(key + "From") as keyof typeof dates];
    const to = dates[(key + "To") as keyof typeof dates];
    if (from && to && from > to) return null;
  }
  return dates;
}

export async function ensureInitialMedicalReferences(): Promise<void> {
  const [typeCount, bpCount] = await Promise.all([
    prisma.medicalDocumentType.count(),
    prisma.bodyPart.count(),
  ]);

  if (typeCount === 0) {
    for (const item of INITIAL_MEDICAL_DOC_TYPES) {
      await prisma.medicalDocumentType
        .upsert({
          where: { slug: item.slug },
          update: {},
          create: {
            id: item.id,
            name: item.name,
            slug: item.slug,
            requiresBodyPart: item.requiresBodyPart,
            sortOrder: item.sortOrder,
            isActive: true,
          },
        })
        .catch(() => {});
    }
  }

  if (bpCount === 0) {
    for (const item of INITIAL_BODY_PARTS) {
      await prisma.bodyPart
        .upsert({
          where: { name: item.name },
          update: {},
          create: {
            id: item.id,
            name: item.name,
            sortOrder: item.sortOrder,
            isActive: true,
          },
        })
        .catch(() => {});
    }
  }
}

type TxClient = Prisma.TransactionClient | typeof prisma;

export async function generateNextRegistrationNumber(tx: TxClient = prisma): Promise<string> {
  const yearKey = toEnglishDigits(tehranMoment().locale("fa").format("jYYYY"));
  const rows = await tx.$queryRaw<Array<{ lastNumber: number | bigint }>>`
    INSERT INTO "DocumentSequence" ("yearKey", "lastNumber", "updatedAt")
    VALUES (${yearKey}, 1, CURRENT_TIMESTAMP)
    ON CONFLICT("yearKey") DO UPDATE SET
      "lastNumber" = "lastNumber" + 1,
      "updatedAt" = CURRENT_TIMESTAMP
    RETURNING "lastNumber"
  `;
  const seq = Number(rows[0]?.lastNumber ?? 1);
  return `DOC-${yearKey}-${String(seq).padStart(4, "0")}`;
}

export async function withSqliteRetry<T>(fn: () => Promise<T>, maxAttempts = 10): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string })?.code;
      const isLockError =
        code === "P2028" ||
        code === "P2034" ||
        /SQLITE_BUSY|database is locked|Transaction already closed|deadlock|write conflict/i.test(msg);
      if (!isLockError || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = Math.min(250, 15 * attempt + Math.floor(Math.random() * 25));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export type RequireMedicalDocUserResult =
  | { user: AuthUser; error: null }
  | { user: null; error: NextResponse };

export async function requireMedicalDocUser(
  request: NextRequest
): Promise<RequireMedicalDocUserResult> {
  const user = await getUserFromRequest(request);
  if (!user) {
    return {
      user: null,
      error: NextResponse.json({ error: "لطفاً ابتدا وارد حساب کاربری شوید." }, { status: 401 }),
    };
  }
  if (user.role !== "ADMIN") {
    return {
      user: null,
      error: NextResponse.json(
        { error: "دسترسی به اسناد پزشکی فقط برای مدیر مجاز است" },
        { status: 403 }
      ),
    };
  }
  return { user, error: null };
}

export function serializeAttachment(att: {
  id: string;
  documentId: string;
  storageKey?: string;
  thumbKey: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number | null;
  caption: string | null;
  sortOrder: number;
  uploadedById: string;
  uploadedBy?: { id: string; fullName: string } | null;
  createdAt: Date | string;
}) {
  return {
    id: att.id,
    documentId: att.documentId,
    originalName: att.originalName,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    sha256: att.sha256,
    pageCount: att.pageCount,
    caption: att.caption,
    sortOrder: att.sortOrder,
    uploadedById: att.uploadedById,
    uploadedBy: att.uploadedBy ?? null,
    createdAt: att.createdAt,
    fileUrl: `/api/medical-documents/attachments/${att.id}/file`,
    thumbUrl: att.thumbKey ? `/api/medical-documents/attachments/${att.id}/file?thumb=1` : null,
    downloadUrl: `/api/medical-documents/attachments/${att.id}/file?download=1`,
  };
}

function sanitizeHistoryDiff(diffJson: string | null, stripInternal: boolean): string | null {
  if (!diffJson) return null;
  if (!stripInternal) return diffJson;
  try {
    const sanitized = JSON.parse(diffJson, (key, value) => key === "internalNotes" ? undefined : value);
    if (!sanitized || typeof sanitized !== "object" || Object.keys(sanitized).length === 0) return null;
    return JSON.stringify(sanitized);
  } catch {
    // Unparseable historical diffs cannot safely be displayed in read-only views.
    return null;
  }
}

export function serializeDocument(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  role: string,
  presentation = false
) {
  const hideInternal = role !== "ADMIN" || presentation === true;
  const activeAttachments = Array.isArray(doc.attachments)
    ? doc.attachments
        .filter((a: { deletedAt?: Date | null }) => !a.deletedAt)
        .sort(
          (
            a: { sortOrder: number; createdAt: Date | string },
            b: { sortOrder: number; createdAt: Date | string }
          ) =>
            a.sortOrder - b.sortOrder ||
            new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        )
        .map(serializeAttachment)
    : [];

  const bodyParts = Array.isArray(doc.bodyParts)
    ? doc.bodyParts
        .map((bp: { bodyPart?: unknown } | Record<string, unknown>) =>
          "bodyPart" in bp && bp.bodyPart ? bp.bodyPart : bp
        )
        .filter(Boolean)
    : [];

  const history = Array.isArray(doc.history)
    ? doc.history.map((h: { diffJson?: string | null; [k: string]: unknown }) => ({
        ...h,
        diffJson: sanitizeHistoryDiff(h.diffJson ?? null, hideInternal),
      }))
    : undefined;

  return {
    id: doc.id,
    registrationNumber: doc.registrationNumber,
    documentDate: doc.documentDate,
    documentDateJalali: formatJalaliDate(doc.documentDate),
    status: doc.status,
    documentTypeId: doc.documentTypeId,
    documentType: doc.documentType ?? null,
    doctorId: doc.doctorId ?? null,
    doctor: doc.doctor ?? null,
    medicalCenterId: doc.medicalCenterId ?? null,
    medicalCenter: doc.medicalCenter ?? null,
    bodyParts,
    description: doc.description ?? null,
    extractedText: doc.extractedText ?? null,
    internalNotes: hideInternal ? null : (doc.internalNotes ?? null),
    physicalLocation: doc.physicalLocation ?? null,
    deliveredToDoctorAt: doc.deliveredToDoctorAt ?? null,
    deliveredToDoctorAtJalali: doc.deliveredToDoctorAt
      ? formatJalaliDate(doc.deliveredToDoctorAt)
      : null,
    returnedFromDoctorAt: doc.returnedFromDoctorAt ?? null,
    returnedFromDoctorAtJalali: doc.returnedFromDoctorAt
      ? formatJalaliDate(doc.returnedFromDoctorAt)
      : null,
    isPinned: Boolean(doc.isPinned),
    externalUrl: doc.externalUrl ?? null,
    hasCd: Boolean(doc.hasCd),
    hasFilm: Boolean(doc.hasFilm),
    hasPrintedReport: Boolean(doc.hasPrintedReport),
    physicalMaterialsNote: doc.physicalMaterialsNote ?? null,
    createdById: doc.createdById,
    createdBy: doc.createdBy ?? null,
    updatedById: doc.updatedById ?? null,
    updatedBy: doc.updatedBy ?? null,
    archivedAt: doc.archivedAt ?? null,
    archivedById: doc.archivedById ?? null,
    deletedAt: doc.deletedAt ?? null,
    deletedById: doc.deletedById ?? null,
    deleteReason: doc.deleteReason ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    attachments: activeAttachments,
    attachmentCount: activeAttachments.length,
    ...(history !== undefined ? { history } : {}),
  };
}

export const MEDICAL_DOC_INCLUDE = {
  documentType: {
    select: { id: true, name: true, slug: true, requiresBodyPart: true, isActive: true, sortOrder: true },
  },
  doctor: {
    select: { id: true, name: true, specialty: true, isActive: true },
  },
  medicalCenter: {
    select: { id: true, name: true, city: true, isActive: true },
  },
  bodyParts: {
    include: {
      bodyPart: {
        select: { id: true, name: true, isActive: true, sortOrder: true },
      },
    },
  },
  attachments: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }],
    include: {
      uploadedBy: { select: { id: true, fullName: true } },
    },
  },
  createdBy: { select: { id: true, fullName: true } },
  updatedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.MedicalDocumentInclude;

export const MEDICAL_DOC_DETAIL_INCLUDE = {
  ...MEDICAL_DOC_INCLUDE,
  history: {
    orderBy: { createdAt: "desc" as const },
    include: {
      actor: { select: { id: true, fullName: true, role: true } },
    },
  },
} satisfies Prisma.MedicalDocumentInclude;

export function parseOptionalBoolParam(val: string | null): boolean | null {
  if (val === null || val === "") return null;
  const v = val.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return null;
}

export function cleanOptionalString(val: unknown, maxLen = 20000): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") {
    throw new MedicalDocumentValidationError("مقدار متنی نامعتبر است.", 400);
  }
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new MedicalDocumentValidationError(`طول متن نباید بیشتر از ${maxLen} کاراکتر باشد.`, 400);
  }
  return trimmed;
}

// Preserve exact multiline/mixed RTL-LTR formatting for extractedText (only normalize empty -> null)
export function cleanPreservedText(val: unknown, maxLen = 100000): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") {
    throw new MedicalDocumentValidationError("متن استخراج‌شده نامعتبر است.", 400);
  }
  if (!val.trim()) return null;
  if (val.length > maxLen) {
    throw new MedicalDocumentValidationError(`طول متن نباید بیشتر از ${maxLen} کاراکتر باشد.`, 400);
  }
  return val;
}
