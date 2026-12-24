import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import type { BankAccount, Prisma } from "@prisma/client";
import { check, field, HrError } from "./hrFields";
import { normalizeDigits } from "./hrMoney";
import { prisma } from "./prisma";

export interface BankPlaintext {
  iban: string;
  card: string;
  number: string;
}

export interface MaskedBankAccountView {
  id: string;
  bank: string;
  masked: string;
  isDefault: boolean;
  unavailable: boolean;
}

export interface RevealedBankAccountView {
  id: string;
  bank: string;
  iban: string;
  card: string;
  number: string;
  details: string;
}

export interface BankKeyReadiness {
  configured: boolean;
  distinctFromJwt: boolean;
  verifiedAgainstRecords: boolean;
  ready: boolean;
}

export function getBankKey(): Buffer {
  const hex = (process.env.CARE_BANK_KEY || "").trim();
  const jwt = (process.env.JWT_SECRET || "").trim();
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) {
    throw new HrError(
      503,
      "کلید رمزگذاری حساب بانکی پیکربندی نشده یا نامعتبر است",
      "BANK_KEY_INVALID",
    );
  }
  if (jwt && hex.toLowerCase() === jwt.toLowerCase()) {
    throw new HrError(
      503,
      "کلید رمزگذاری بانکی باید مستقل از کلید نشست باشد",
      "BANK_KEY_CONFLICT",
    );
  }
  return Buffer.from(hex, "hex");
}

export function maskSensitiveValue(v: string): string {
  const keep = v.length > 6 ? 4 : v.length > 3 ? 2 : 0;
  return "••••" + (keep ? v.slice(-keep) : "");
}

export function parseAndValidateBankInput(f: FormData): BankPlaintext {
  const iban = normalizeDigits(field(f, "iban"))
    .replace(/[\s-]+/g, "")
    .toUpperCase();
  const card = normalizeDigits(field(f, "card")).replace(/[\s-]+/g, "");
  const number = normalizeDigits(field(f, "number")).replace(/\s+/g, "");

  check(
    /^IR\d{24}$/.test(iban) &&
      BigInt(iban.slice(4) + "1827" + iban.slice(2, 4)) % 97n === 1n,
    400,
    "شماره شبا نامعتبر است (باید با IR شروع شود و ۲۶ کاراکتر معتبر باشد)",
    "INVALID_IBAN",
  );
  check(
    /^\d{16}$/.test(card) &&
      !/^(\d)\1+$/.test(card) &&
      [...card].reduce((s, c, i) => {
        const n = +c * (i % 2 ? 1 : 2);
        return s + n - (n > 9 ? 9 : 0);
      }, 0) %
        10 ===
        0,
    400,
    "شماره کارت ۱۶ رقمی نامعتبر است",
    "INVALID_CARD",
  );
  check(
    /^(?=(?:.*\d){4,})[0-9-]{4,40}$/.test(number),
    400,
    "شماره حساب نامعتبر است",
    "INVALID_ACCOUNT_NUMBER",
  );

  return { iban, card, number };
}

/**
 * Compute a keyed, non-reversible HMAC-SHA256 fingerprint for duplicate detection
 * without storing plaintext bank numbers in database columns or indexes.
 */
export function bankFingerprint(personId: string, input: BankPlaintext): string {
  return createHmac("sha256", getBankKey())
    .update(`care-bank-fp-v1:${personId}:${input.iban}:${input.card}:${input.number}`)
    .digest("hex");
}

export function sealBankPayload(
  input: BankPlaintext,
  aad: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getBankKey(), iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(input)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function unsealBankPayload(a: BankAccount): BankPlaintext {
  const b = Buffer.from(a.sealed, "base64");
  if (b.length <= 28) {
    throw new HrError(500, "داده رمزگذاری‌شده حساب بانکی نامعتبر است", "BANK_DECRYPT_FAILED");
  }
  const decipher = createDecipheriv("aes-256-gcm", getBankKey(), b.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${a.personId}/${a.id}`));
  decipher.setAuthTag(b.subarray(12, 28));
  const raw = Buffer.concat([
    decipher.update(b.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(raw) as Partial<BankPlaintext>;
  if (!parsed.iban || !parsed.card || !parsed.number) {
    throw new HrError(500, "ساختار حساب بانکی رمزگشایی‌شده ناقص است", "BANK_DECRYPT_FAILED");
  }
  return {
    iban: String(parsed.iban),
    card: String(parsed.card),
    number: String(parsed.number),
  };
}

/**
 * Default ADMIN representation: returns ONLY masked values and bank metadata.
 * Gracefully degrades if CARE_BANK_KEY is missing or wrong without crashing HR.
 */
export function maskBankAccount(
  a: BankAccount,
  isDefault: boolean,
): MaskedBankAccountView {
  try {
    const plain = unsealBankPayload(a);
    const masked = [plain.iban, plain.card, plain.number]
      .map(maskSensitiveValue)
      .join(" / ");
    return {
      id: a.id,
      bank: a.bank,
      masked,
      isDefault,
      unavailable: false,
    };
  } catch {
    return {
      id: a.id,
      bank: a.bank,
      masked: "کلید رمزگشایی نامعتبر یا در دسترس نیست",
      isDefault,
      unavailable: true,
    };
  }
}

/**
 * Non-sensitive readiness probe: verifies CARE_BANK_KEY format, independence from
 * JWT_SECRET, and actual decryption against stored BankAccount records (if any).
 * Never logs or returns plaintext values or key bytes.
 */
export async function verifyBankKeyReadiness(db: Prisma.TransactionClient = prisma): Promise<BankKeyReadiness> {
  const hex = (process.env.CARE_BANK_KEY || "").trim();
  const jwt = (process.env.JWT_SECRET || "").trim();
  const configured = /^[a-fA-F0-9]{64}$/.test(hex);
  const distinctFromJwt = configured && (!jwt || hex.toLowerCase() !== jwt.toLowerCase());
  if (!configured || !distinctFromJwt) {
    return {
      configured,
      distinctFromJwt,
      verifiedAgainstRecords: false,
      ready: false,
    };
  }
  try {
    const rows = await db.bankAccount.findMany();
    for (const row of rows) {
      unsealBankPayload(row);
    }
    return {
      configured: true,
      distinctFromJwt: true,
      verifiedAgainstRecords: true,
      ready: true,
    };
  } catch {
    return {
      configured: true,
      distinctFromJwt: true,
      verifiedAgainstRecords: false,
      ready: false,
    };
  }
}
