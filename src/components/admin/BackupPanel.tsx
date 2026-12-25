"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";

const endpoint = "/api/admin/backups";
const statusLabels = {
  running: "در حال ساخت و بررسی",
  ready: "آماده دانلود",
  failed: "ناموفق",
  expired: "منقضی‌شده",
} as const;

type Backup = {
  id: string;
  kind: "full" | "database";
  status: keyof typeof statusLabels;
  progress: number;
  createdAt: string;
  expiresAt: string;
  downloadedAt: string | null;
  bytes: number;
  actor: string;
  error?: string | null;
  formatVersion?: number | null;
  appVersion?: string | null;
  selfContained?: boolean | null;
  includesBankRecovery?: boolean | null;
  verificationStatus?: string | null;
  verifiedAt?: string | null;
};

type Summary = {
  history: Backup[];
  reminderDays: number;
  lastDownload: string | null;
  disk: { total: number; free: number; required?: number };
  healthy: boolean;
  bankKeyReady?: boolean;
};

const card =
  "min-w-0 space-y-3.5 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-5";
const inputClass =
  "min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none dark:border-slate-600 dark:text-slate-100";
const actionBtn =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50";
const sub = "text-xs leading-6 text-slate-600 dark:text-slate-300";

function formatBytesFa(bytes: number) {
  const units = ["بایت", "کیلوبایت", "مگابایت", "گیگابایت", "ترابایت"];
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toLocaleString("fa-IR", { maximumFractionDigits: 2 })} ${units[unit]}`;
}

async function mutate(path: string, body: object, method = "POST") {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || "درخواست انجام نشد. دوباره تلاش کنید.");
  }
  return response;
}

// Stream the authenticated encrypted archive directly through the browser download manager.
// Invalid credentials return a same-origin JSON error in the hidden iframe.
function downloadArchive(row: Backup, password: string) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.name = "backup-" + crypto.randomUUID();
  const form = document.createElement("form");
  form.method = "POST";
  form.target = frame.name;
  form.action = endpoint + "/" + encodeURIComponent(row.id) + "/download";
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "password";
  field.value = password;
  form.append(field);
  document.body.append(frame, form);
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      resolve("درخواست دانلود ارسال شد. تکمیل دریافت فایل را در مرورگر بررسی کنید.");
      window.setTimeout(() => frame.remove(), 60000);
    }, 5000);
    frame.onload = () => {
      if (frame.contentWindow?.location.href === "about:blank") return;
      window.clearTimeout(timer);
      let message = "دانلود انجام نشد. دوباره تلاش کنید.";
      try {
        message = JSON.parse(frame.contentDocument?.body.innerText || "{}").error || message;
      } catch {}
      frame.remove();
      reject(new Error(message));
    };
    form.submit();
    form.remove();
  });
}

function SecretInput({
  label,
  name,
  autoComplete,
  minLength,
  maxLength,
  placeholder,
  value,
  onChange,
  required = true,
}: {
  label: string;
  name: string;
  autoComplete: string;
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  value?: string;
  onChange?: (val: string) => void;
  required?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{label}</span>
      <div className="relative flex items-center">
        <input
          className={inputClass + " pl-11"}
          dir="ltr"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          name={name}
          minLength={minLength}
          maxLength={maxLength}
          placeholder={placeholder}
          value={value}
          onChange={onChange ? (e) => onChange(e.target.value) : undefined}
          required={required}
          data-secret-input="1"
        />
        <button
          type="button"
          className="absolute left-1 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          aria-label={visible ? `پنهان کردن ${label}` : `نمایش ${label}`}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </label>
  );
}

function verificationBadge(row: Backup) {
  if (row.status === "running") {
    return {
      text: "در حال ساخت و بررسی مستقل",
      kind: "running" as const,
      tone: "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800",
    };
  }
  switch (row.verificationStatus) {
    case "full_verified":
      return {
        text: "صحت پشتیبان تأیید شده (بازیابی کامل و بانکی)",
        kind: "verified" as const,
        tone: "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800",
      };
    case "bank_verified":
      return {
        text: "صحت پشتیبان تأیید شده (پایگاه داده و بانکی)",
        kind: "verified" as const,
        tone: "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800",
      };
    case "archive_verified":
      return {
        text: "صحت آرشیو تأیید شده",
        kind: "verified" as const,
        tone: "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/60 dark:text-teal-200 dark:border-teal-800",
      };
    case "failed":
      return {
        text: "تأیید پشتیبان ناموفق",
        kind: "failed" as const,
        tone: "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800",
      };
    default:
      return {
        text: "وضعیت بازیابی بررسی نشده",
        kind: "unverified" as const,
        tone: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
      };
  }
}

function passphraseGuidance(passphrase: string): { valid: boolean; label: string; tone: string } {
  const trimmedLen = [...passphrase.trim()].length;
  if (!passphrase) {
    return {
      valid: false,
      label: "حداقل ۱۲ نویسه (پشتیبانی از عبارات طولانی و فارسی)",
      tone: "text-slate-500 dark:text-slate-400",
    };
  }
  if (/[\r\n\0]/.test(passphrase)) {
    return { valid: false, label: "کاراکترهای خط جدید در رمز مجاز نیستند.", tone: "text-rose-600 dark:text-rose-400" };
  }
  if (trimmedLen < 12) {
    return {
      valid: false,
      label: `کوتاه است (${toPersianDigits(trimmedLen)} از حداقل ۱۲ نویسه)`,
      tone: "text-rose-600 dark:text-rose-400",
    };
  }
  if (passphrase.length > 128) {
    return {
      valid: false,
      label: "حداکثر طول مجاز رمز ۱۲۸ نویسه است.",
      tone: "text-rose-600 dark:text-rose-400",
    };
  }
  const hasClasses =
    [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9\s]/].filter((re) => re.test(passphrase)).length +
    (/[آ-ی]/.test(passphrase) ? 1 : 0);
  if (trimmedLen >= 16 && hasClasses >= 2) {
    return { valid: true, label: "قدرت رمز: قوی", tone: "text-emerald-700 dark:text-emerald-400" };
  }
  return { valid: true, label: "قدرت رمز: قابل قبول (عبارت طولانی‌تر امن‌تر است)", tone: "text-amber-700 dark:text-amber-400" };
}

export default function BackupPanel() {
  const [data, setData] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<"full" | "database">("full");
  const [passphraseVal, setPassphraseVal] = useState("");
  const [confirmVal, setConfirmVal] = useState("");
  const [notice, setNotice] = useState({ message: "", error: false });
  const current = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    try {
      const result = await fetch(endpoint, { cache: "no-store", signal: request.signal });
      if (result.status === 401 || result.status === 403) {
        setData(null);
        setSelected("");
      }
      if (!result.ok) throw new Error();
      setData(await result.json());
      setLoadError(false);
    } catch {
      if (!request.signal.aborted) setLoadError(true);
    }
  }, []);

  const running = data?.history.some((item) => item.status === "running");

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, running ? 3000 : 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current.current?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh, running]);

  async function submit(event: FormEvent<HTMLFormElement>, purpose: "start" | "reminder" | "download", row?: Backup) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") || "");
    setBusy(purpose);
    setNotice({ error: false, message: "" });
    try {
      let message: string;
      if (purpose === "reminder") {
        await mutate(endpoint, { reminderDays: Number(fields.get("days")) }, "PATCH");
        message = "تنظیم یادآوری ذخیره شد.";
      } else if (row) {
        form.reset();
        message = await downloadArchive(row, password);
        setSelected("");
      } else {
        const passphrase = passphraseVal;
        const confirm = confirmVal;
        if (!passphrase || !confirm) throw new Error("وارد کردن رمز پشتیبان و تکرار آن الزامی است.");
        if (passphrase !== confirm) throw new Error("دو رمز پشتیبان با یکدیگر یکسان نیستند.");
        if ([...passphrase.trim()].length < 12) throw new Error("رمز پشتیبان باید حداقل ۱۲ نویسه باشد.");
        if (passphrase.length > 128) throw new Error("رمز پشتیبان نباید بیشتر از ۱۲۸ نویسه باشد.");
        if (/[\r\n\0]/.test(passphrase)) throw new Error("کاراکترهای خط جدید در رمز پشتیبان مجاز نیستند.");
        if (passphrase === password) throw new Error("رمز پشتیبان باید با رمز ورود مدیر متفاوت باشد.");

        // Immediately clear all secret fields from DOM and React state before awaiting network
        form.querySelectorAll<HTMLInputElement>('input[data-secret-input="1"]').forEach((field) => {
          field.value = "";
        });
        setPassphraseVal("");
        setConfirmVal("");

        await mutate(endpoint, { kind, password, passphrase });
        message =
          "ساخت و بررسی مستقل پشتیبان آغاز شد. پیشرفت آن در بخش سوابق نمایش داده می‌شود و پس از تأیید می‌توانید فایل را دانلود کنید.";
      }
      setNotice({ error: false, message });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setNotice({
          error: true,
          message:
            error instanceof Error && /[آ-ی]/.test(error.message)
              ? error.message
              : "عملیات کامل نشد. اتصال، رمزها و فضای ذخیره‌سازی سرور را بررسی کنید.",
        });
      }
    } finally {
      setBusy("");
      void refresh();
    }
  }

  const bankReady = data?.bankKeyReady !== false;
  const systemReady = Boolean(data?.healthy && bankReady);
  const strength = passphraseGuidance(passphraseVal);
  const confirmMismatch = Boolean(confirmVal && passphraseVal !== confirmVal);

  return (
    <div dir="rtl" className="no-print mx-auto max-w-5xl space-y-4 pb-20 text-[13px] sm:text-sm leading-6 md:pb-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h1 className="flex items-center gap-2 text-lg font-black sm:text-[21px]">
            <DatabaseBackup className="w-5 h-5 shrink-0 text-emerald-600" /> پشتیبان‌گیری و بازیابی اضطراری
          </h1>
          <p className={sub}>نسخه‌های رمزنگاری‌شدهٔ مستقل با قابلیت بازیابی کامل روی سرور جدید</p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} /> به‌روزرسانی
        </button>
      </header>

      {loadError && (
        <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
          دریافت وضعیت پشتیبان‌گیری ممکن نشد. صفحه را دوباره بررسی کنید.
        </p>
      )}
      {!data && !loadError && <p role="status">در حال دریافت وضعیت…</p>}

      {notice.message && (
        <div
          role={notice.error ? "alert" : "status"}
          className={`sticky top-16 z-20 flex items-start justify-between gap-3 rounded-2xl px-4 py-3 text-white shadow-lg lg:top-3 ${
            notice.error ? "bg-rose-800" : "bg-emerald-800"
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            className="shrink-0 px-2 font-bold"
            aria-label="بستن پیام"
            onClick={() => setNotice({ error: false, message: "" })}
          >
            ×
          </button>
        </div>
      )}

      {data && (
        <>
          <section className="grid gap-3 sm:grid-cols-3" aria-label="وضعیت پشتیبان‌گیری">
            <div className={card}>
              <h2 className={sub}>آخرین دانلود کامل</h2>
              <strong className="block text-sm font-bold">
                {data.lastDownload ? formatJalaliDateTime(data.lastDownload) : "هنوز ثبت نشده"}
              </strong>
            </div>
            <div className={card}>
              <h2 className={sub}>فضای آزاد سرور</h2>
              {data.disk.total > 0 ? (
                <>
                  <strong className="block text-sm font-bold">
                    {formatBytesFa(data.disk.free)} از {formatBytesFa(data.disk.total)}
                  </strong>
                  <meter
                    aria-label="فضای مصرف‌شده"
                    className="block w-full"
                    max={data.disk.total}
                    value={data.disk.total - data.disk.free}
                  />
                </>
              ) : (
                "نامشخص"
              )}
            </div>
            <div className={card}>
              <h2 className={sub}>آمادگی پشتیبان مستقل</h2>
              <div className="flex items-center gap-2">
                {systemReady ? (
                  <ShieldCheck size={18} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <ShieldAlert size={18} className="shrink-0 text-rose-600 dark:text-rose-400" />
                )}
                <strong
                  className={
                    systemReady
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-rose-600 dark:text-rose-400"
                  }
                >
                  {systemReady
                    ? "آماده (رمزنگاری مستقل فعال)"
                    : !bankReady
                      ? "کلید بانکی نامعتبر یا آماده نیست"
                      : "فضای دیسک ناکافی است"}
                </strong>
              </div>
            </div>
          </section>

          {!bankReady && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-xs leading-6 text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
            >
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-600 dark:text-rose-400" />
              <p>
                کلید رمزگذاری اطلاعات بانکی در سرور پیکربندی نشده یا با رکوردهای بانکی سازگار نیست. تا پیش از برطرف شدن
                این مورد، ساخت نسخهٔ پشتیبان جدید برای جلوگیری از ایجاد فایل ناقص غیرفعال است.
              </p>
            </div>
          )}

          <div className="grid items-start gap-4 md:grid-cols-[1.45fr_1fr]">
            <form className={card} onSubmit={(e) => submit(e, "start")}>
              <div className="space-y-1">
                <h2 className="flex items-center gap-2 text-base font-black">
                  <LockKeyhole size={18} className="shrink-0 text-emerald-600" /> ساخت پشتیبان کامل و رمزنگاری‌شده
                </h2>
                <p className="text-xs leading-6 text-slate-700 dark:text-slate-200">
                  <strong>پشتیبان کامل سامانه:</strong> شامل اطلاعات بیمار، فعالیت‌ها، تصاویر، اسناد پزشکی، اطلاعات
                  پرسنل، سوابق مالی و اطلاعات بانکی رمزنگاری‌شده. این فایل با داشتن رمز پشتیبان روی سرور جدید نیز قابل
                  بازیابی است.
                </p>
              </div>

              <fieldset className="space-y-2">
                <legend className="sr-only">نوع نسخه</legend>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-slate-200 p-3 hover:border-emerald-500/60 dark:border-slate-700">
                  <input
                    className="mt-1.5 shrink-0 accent-emerald-600"
                    type="radio"
                    name="kind"
                    value="full"
                    checked={kind === "full"}
                    onChange={() => setKind("full")}
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-bold text-slate-900 dark:text-slate-100">
                      پشتیبان کامل سامانه (پیشنهادی برای بازیابی روی سرور جدید)
                    </span>
                    <span className={sub}>
                      پایگاه داده، عکس‌های بالینی، اسناد پزشکی، سوابق منابع انسانی و بستهٔ محافظت‌شدهٔ بازیابی بانکی.
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-slate-200 p-3 hover:border-emerald-500/60 dark:border-slate-700">
                  <input
                    className="mt-1.5 shrink-0 accent-emerald-600"
                    type="radio"
                    name="kind"
                    value="database"
                    checked={kind === "database"}
                    onChange={() => setKind("database")}
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-bold text-slate-900 dark:text-slate-100">
                      فقط پایگاه داده (بدون تصاویر و پیوست‌ها)
                    </span>
                    <span className={sub}>
                      شامل داده‌های بالینی، مالی و بستهٔ محافظت‌شدهٔ بازیابی بانکی؛ بدون فایل‌های آپلودشده.
                    </span>
                  </span>
                </label>
              </fieldset>

              <div
                role="note"
                aria-label="هشدار امنیتی رمز پشتیبان"
                className="space-y-1.5 rounded-2xl border border-amber-300/80 bg-amber-50/90 p-3.5 text-xs leading-6 text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <p className="flex items-start gap-2 font-bold">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <span>رمز پشتیبان را در محل امن نگهداری کنید. در صورت فراموشی رمز، امکان بازیابی این فایل وجود ندارد.</span>
                </p>
                <p className="pr-6">
                  هر شخصی که به فایل پشتیبان و رمز آن دسترسی داشته باشد، می‌تواند اطلاعات ذخیره‌شده از جمله اطلاعات بانکی
                  را بازیابی کند.
                </p>
                <p className="pr-6 text-amber-900/80 dark:text-amber-200/80">
                  رمزهای ورود کاربران و کلید نشست سامانه در فایل ذخیره نمی‌شوند؛ پس از بازیابی، نشست‌های قبلی منقضی بوده
                  و مدیر باید رمز ورود تازه تنظیم کند.
                </p>
              </div>

              <SecretInput
                label="رمز ورود مدیر (تأیید هویت مجدد)"
                name="password"
                autoComplete="current-password"
              />

              <div className="grid gap-3 sm:grid-cols-2">
                <SecretInput
                  label="رمز فایل پشتیبان"
                  name="passphrase"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  value={passphraseVal}
                  onChange={setPassphraseVal}
                />
                <SecretInput
                  label="تکرار رمز فایل پشتیبان"
                  name="confirm"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  value={confirmVal}
                  onChange={setConfirmVal}
                />
              </div>

              <div className="space-y-1 text-xs">
                <p className={strength.tone}>{strength.label}</p>
                {confirmMismatch && (
                  <p role="alert" className="font-semibold text-rose-600 dark:text-rose-400">
                    دو رمز فایل پشتیبان یکسان نیستند.
                  </p>
                )}
                <p className={sub}>
                  یک رمز قوی بین ۱۲ تا ۱۲۸ نویسه و متفاوت از رمز ورود انتخاب کنید. تنها همین یک رمز برای بازیابی کامل روی
                  سرور جدید کافی است.
                </p>
              </div>

              <button
                type="submit"
                className={actionBtn + " w-full"}
                disabled={!!busy || running || loadError || !systemReady || confirmMismatch}
              >
                <LockKeyhole size={16} />
                {busy === "start"
                  ? "در حال ارسال درخواست…"
                  : running
                    ? "ساخت و بررسی پشتیبان در جریان است…"
                    : "ساخت نسخهٔ پشتیبان"}
              </button>
            </form>

            <form className={card} onSubmit={(e) => submit(e, "reminder")}>
              <h2 className="flex items-center gap-2 text-base font-black">
                <Bell size={18} className="shrink-0 text-emerald-600" /> یادآوری داشبورد
              </h2>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  تعداد روز از آخرین دانلود کامل
                </span>
                <input
                  key={data.reminderDays}
                  className={inputClass}
                  type="number"
                  name="days"
                  min={0}
                  max={90}
                  required
                  defaultValue={data.reminderDays}
                />
              </label>
              <p className={sub}>
                بین ۱ تا ۹۰ روز انتخاب کنید. عدد صفر یادآوری را خاموش می‌کند. ساخت و دانلود هر پشتیبان همواره به‌صورت
                دستی و تحت کنترل مدیر انجام می‌شود.
              </p>
              <button type="submit" disabled={!!busy || loadError} className={actionBtn}>
                {busy === "reminder" ? "در حال ذخیره…" : "ذخیره یادآوری"}
              </button>
            </form>
          </div>

          <section className={card} aria-label="سوابق پشتیبان‌گیری">
            <div className="space-y-1">
              <h2 className="text-base font-black">سوابق ساخت، بررسی و دانلود</h2>
              <p className={sub}>
                فایل آماده را پیش از انقضا دانلود کرده و در محل امن نگهداری کنید. تمامی تاریخ‌ها بر اساس تقویم جلالی و
                ساعت تهران هستند.
              </p>
            </div>
            {!data.history.length && <p className={sub}>هنوز نسخه‌ای ساخته نشده است.</p>}
            <ol className="divide-y divide-slate-200 dark:divide-slate-700">
              {data.history.map((row) => {
                const isSelfContained = row.formatVersion === 2 && row.selfContained === true;
                const hasBankRecovery = row.formatVersion === 2 && row.includesBankRecovery === true;
                const isLegacy =
                  row.status !== "running" &&
                  row.status !== "failed" &&
                  (row.formatVersion == null || row.formatVersion < 2);
                const ver = verificationBadge(row);

                return (
                  <li key={row.id} className="space-y-3 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <strong className="block text-sm font-bold text-slate-900 dark:text-slate-100">
                          {row.kind === "full" ? "نسخهٔ کامل" : "فقط پایگاه داده"} • {formatJalaliDateTime(row.createdAt)}
                        </strong>
                        <p className={sub}>
                          ایجادکننده: {row.actor}
                          {row.appVersion ? ` • نسخهٔ برنامه: ${toPersianDigits(row.appVersion)}` : ""}
                          {row.bytes > 0 ? ` • حجم: ${formatBytesFa(row.bytes)}` : ""}
                        </p>
                      </div>
                      <span className="rounded-full bg-slate-100 px-3 py-0.5 text-xs font-semibold leading-6 text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                        {statusLabels[row.status]}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                      {row.status !== "failed" && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          <LockKeyhole size={12} /> رمزنگاری‌شده
                        </span>
                      )}

                      {isSelfContained && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                          <ShieldCheck size={12} /> پشتیبان کامل و مستقل
                        </span>
                      )}

                      {hasBankRecovery && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                          <KeyRound size={12} /> اطلاعات بانکی قابل بازیابی
                        </span>
                      )}

                      {isLegacy && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                            پشتیبان قدیمی
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                            نیازمند کلید بانکی قبلی
                          </span>
                        </>
                      )}

                      <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 ${ver.tone}`}>
                        {ver.kind === "verified" && <CheckCircle2 size={12} />}
                        {ver.kind === "failed" && <ShieldAlert size={12} />}
                        {ver.kind === "unverified" && <AlertTriangle size={12} />}
                        {ver.kind === "running" && <RefreshCw size={12} />}
                        {ver.text}
                      </span>
                    </div>

                    <p className={sub}>
                      {row.status === "ready" && row.expiresAt ? `انقضای لینک دانلود: ${formatJalaliDateTime(row.expiresAt)}` : ""}
                      {row.downloadedAt
                        ? `${row.status === "ready" ? " • " : ""}آخرین دانلود: ${formatJalaliDateTime(row.downloadedAt)}`
                        : ""}
                      {row.verifiedAt ? ` • تأیید خودکار: ${formatJalaliDateTime(row.verifiedAt)}` : ""}
                    </p>

                    {row.status === "running" && <Progress label="ساخت و بررسی مستقل" percent={row.progress} />}

                    {row.status === "failed" && (
                      <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                        {row.error || "ساخت یا بررسی نسخه ناموفق بود."}
                      </p>
                    )}

                    {row.status === "ready" &&
                      (selected === row.id ? (
                        <form
                          className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-800/50"
                          onSubmit={(e) => submit(e, "download", row)}
                        >
                          <SecretInput
                            label="رمز ورود مدیر برای تأیید دانلود"
                            name="password"
                            autoComplete="current-password"
                          />
                          <div className="flex flex-wrap items-center gap-3">
                            <button type="submit" className={actionBtn} disabled={!!busy || loadError}>
                              <Download size={16} /> تأیید و دانلود فایل
                            </button>
                            <button
                              type="button"
                              className="min-h-11 rounded-xl px-3 text-xs font-bold text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
                              disabled={!!busy}
                              onClick={() => setSelected("")}
                            >
                              انصراف
                            </button>
                          </div>
                          {busy === "download" && <p role="status">در حال ارسال درخواست دانلود…</p>}
                        </form>
                      ) : (
                        <button
                          type="button"
                          disabled={!!busy || loadError}
                          className={actionBtn}
                          onClick={() => setSelected(row.id)}
                        >
                          <Download size={16} /> دانلود فایل پشتیبان
                        </button>
                      ))}
                  </li>
                );
              })}
            </ol>
          </section>
        </>
      )}
    </div>
  );
}

function Progress({ label, percent }: { label: string; percent: number }) {
  return (
    <div className="flex items-center gap-3 text-xs">
      <progress className="min-w-0 flex-1 accent-emerald-600" aria-label={label} value={percent} max={100} />
      <span className="shrink-0 font-semibold">
        {label} {toPersianDigits(percent)}٪
      </span>
    </div>
  );
}
