"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Bell, DatabaseBackup, Download, LockKeyhole, RefreshCw } from "lucide-react";
import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";

const endpoint = "/api/admin/backups";
const labels = { running: "در حال ساخت", ready: "آماده", failed: "ناموفق", expired: "منقضی" };
type Backup = {
  id: string;
  kind: "full" | "database";
  status: keyof typeof labels;
  progress: number;
  createdAt: string;
  expiresAt: string;
  downloadedAt: string | null;
  bytes: number;
  actor: string;
  error?: string;
};
type Summary = {
  history: Backup[];
  reminderDays: number;
  lastDownload: string | null;
  disk: { total: number; free: number };
  healthy: boolean;
};
type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

const card = "min-w-0 space-y-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6";
const input = "min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base dark:border-slate-600";
const action = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50";
const sub = "text-xs leading-6 text-slate-600 dark:text-slate-300";

function size(bytes: number) {
  const units = ["بایت", "کیلوبایت", "مگابایت", "گیگابایت", "ترابایت"];
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toLocaleString("fa-IR", { maximumFractionDigits: 2 })} ${units[unit]}`;
}

async function mutate(path: string, body: object, method = "POST") {
  const response = await fetch(path, {
    method, cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || "درخواست انجام نشد. دوباره تلاش کنید.");
  }
  return response;
}

async function download(row: Backup, password: string, report: (n: number) => void) {
  const name = `care-${row.kind}-${row.createdAt.slice(0, 19).replaceAll(":", "-")}.carebak`;
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  const file = picker ? await picker.call(window, { suggestedName: name }) : null;
  const response = await mutate(endpoint + "/" + encodeURIComponent(row.id) + "/download", { password });
  if (!response.body) throw new Error("پاسخ دانلود خالی است.");
  const total = Number(response.headers.get("Content-Length")) || row.bytes;
  let received = 0;
  const stream = typeof TransformStream === "undefined" ? response.body : response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (total) report(Math.min(99, Math.floor(received / total * 100)));
      controller.enqueue(chunk);
    },
    flush() {
      if (!received || (total && received !== total)) throw new Error("فایل کامل دریافت نشد. دانلود را تکرار کنید.");
    },
  }));
  if (file) {
    await stream.pipeTo(await file.createWritable());
  } else {
    const blob = await new Response(stream).blob();
    if (!blob.size || (total && blob.size !== total)) throw new Error("دریافت فایل کامل نشد.");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  return file ? "فایل ذخیره شد." : "فایل دریافت شد. ذخیره شدن آن را در دانلودهای مرورگر بررسی کنید.";
}

function Password() {
  return <label className="block space-y-1">
    <span>رمز ورود مدیر</span>
    <input className={input} dir="ltr" type="password" autoComplete="current-password" name="password" required />
  </label>;
}

export default function BackupPanel() {
  const [data, setData] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState("");
  const [percent, setPercent] = useState(0);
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
  const running = data?.history.some(item => item.status === "running");
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, running ? 3000 : 60000);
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
        setPercent(0);
        form.reset();
        message = await download(row, password, setPercent);
        setSelected("");
      } else {
        const passphrase = String(fields.get("passphrase"));
        if (passphrase !== fields.get("confirm")) throw new Error("دو رمز فایل یکسان نیستند.");
        if (passphrase === password) throw new Error("رمز فایل باید با رمز ورود فرق داشته باشد.");
        const kind = fields.get("kind");
        form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(field => { field.value = ""; });
        await mutate(endpoint, { kind, password, passphrase });
        message = "ساخت نسخه آغاز شد. در سوابق، پیشرفت آن را ببینید و پس از آماده شدن فایل را دانلود کنید.";
      }
      setNotice({ error: false, message });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setNotice({ error: true, message: error instanceof Error && /[آ-ی]/.test(error.message)
          ? error.message : "عملیات کامل نشد. اتصال و فضای ذخیره‌سازی دستگاه را بررسی کنید." });
      }
    } finally {
      setBusy("");
      void refresh();
    }
  }

  return (
    <div dir="rtl" className="no-print mx-auto max-w-5xl space-y-5 text-sm leading-7">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-xl font-black sm:text-2xl">
          <DatabaseBackup className="text-emerald-600" /> پشتیبان‌گیری دستی
        </h1>
        <button className="flex min-h-11 items-center gap-2 px-2 text-xs font-bold" onClick={() => void refresh()}>
          <RefreshCw size={16} /> به‌روزرسانی
        </button>
      </header>
      {loadError && <p role="alert">دریافت وضعیت ممکن نشد. صفحه را به‌روز کنید.</p>}
      {!data && !loadError && <p role="status">در حال دریافت وضعیت…</p>}
      {notice.message && <div role={notice.error ? "alert" : "status"}
        className={`sticky top-32 z-20 rounded-xl px-4 py-2 text-white shadow-lg xl:top-20 ${notice.error ? "bg-rose-800" : "bg-emerald-800"}`}>
        <button className="float-left px-2" aria-label="بستن پیام" onClick={() => setNotice({ error: false, message: "" })}>×</button>
        {notice.message}
      </div>}
      {data && <>
        <section className="grid gap-3 sm:grid-cols-3" aria-label="وضعیت پشتیبان‌گیری">
          <div className={card}><h2 className={sub}>آخرین دانلود کامل</h2>
            <strong>{data.lastDownload ? formatJalaliDateTime(data.lastDownload) : "هنوز ثبت نشده"}</strong>
          </div>
          <div className={card}><h2 className={sub}>فضای آزاد سرور</h2>
            {data.disk.total > 0 ? <>
              <strong>{size(data.disk.free)} از {size(data.disk.total)}</strong>
              <meter aria-label="فضای مصرف‌شده" className="block w-full" max={data.disk.total} value={data.disk.total - data.disk.free} />
            </> : "نامشخص"}
          </div>
          <div className={card}><h2 className={sub}>سلامت سامانهٔ پشتیبان‌گیری</h2>
            <strong className={data.healthy ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
              {data.healthy ? "سالم" : "نیاز به بررسی"}
            </strong>
          </div>
        </section>
        <div className="grid items-start gap-4 md:grid-cols-[1.4fr_1fr]">
          <form className={card} onSubmit={e => submit(e, "start")}>
            <h2 className="flex items-center gap-2 text-base font-black"><LockKeyhole size={18} /> ساخت نسخهٔ رمزگذاری‌شده</h2>
            <fieldset className="space-y-2">
              <legend className="sr-only">نوع نسخه</legend>
              <label className="flex items-start gap-2"><input className="mt-2" type="radio" name="kind" value="full" defaultChecked /> کامل، شامل پایگاه داده، عکس‌ها و پیوست‌ها</label>
              <label className="flex items-start gap-2"><input className="mt-2" type="radio" name="kind" value="database" /> فقط پایگاه داده، بدون فایل‌ها</label>
            </fieldset>
            <p className={sub}>رمزهای ورود در فایل ذخیره نمی‌شوند. پس از بازیابی، مدیر سامانه باید برای کاربران رمز تازه تعیین کند.</p>
            <Password />
            <div className="grid gap-3 sm:grid-cols-2">
              <label>رمز جدید فایل<input name="passphrase" className={input} type="password" autoComplete="new-password" dir="ltr" minLength={12} maxLength={128} required /></label>
              <label>تکرار رمز فایل<input name="confirm" className={input} type="password" autoComplete="new-password" dir="ltr" minLength={12} maxLength={128} required /></label>
            </div>
            <p className={sub}>رمز فایل را با ۱۲ تا ۱۲۸ نویسه و متفاوت از رمز ورود انتخاب کنید. آن را جدا از فایل نگه دارید. بدون این رمز بازیابی محتوا ممکن نیست.</p>
            <button className={action + " w-full"} disabled={!!busy || running || loadError}>
              {busy === "start" ? "ارسال درخواست…" : running ? "ساخت نسخه در جریان است" : "ساخت نسخهٔ پشتیبان"}
            </button>
          </form>
          <form className={card} onSubmit={e => submit(e, "reminder")}>
            <h2 className="flex items-center gap-2 text-base font-black"><Bell size={18} /> یادآوری داشبورد</h2>
            <label className="block">تعداد روز از آخرین دانلود کامل
              <input key={data.reminderDays} className={input} type="number" name="days" min={0} max={90} required defaultValue={data.reminderDays} />
            </label>
            <p className={sub}>بین ۱ تا ۹۰ روز انتخاب کنید. عدد صفر یادآوری را خاموش می‌کند. ساخت و دانلود نسخه را هر بار خودتان انجام می‌دهید.</p>
            <button disabled={!!busy || loadError} className={action}>{busy === "reminder" ? "ذخیره…" : "ذخیره یادآوری"}</button>
          </form>
        </div>
        <section className={card}>
          <h2 className="text-base font-black">سوابق ساخت و دانلود</h2>
          <p className={sub}>فایل را پیش از انقضا دانلود کنید و در محل امن نگه دارید. تاریخ‌ها بر اساس ساعت تهران هستند.</p>
          {!data.history.length && <p>هنوز نسخه‌ای ساخته نشده است.</p>}
          <ol className="divide-y divide-slate-200 dark:divide-slate-700">
            {data.history.map(row => (
              <li key={row.id} className="space-y-2 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>{row.kind === "full" ? "نسخهٔ کامل" : "پایگاه داده"} • {formatJalaliDateTime(row.createdAt)}</strong>
                  <span className="rounded-full bg-slate-100 px-3 text-xs leading-7 dark:bg-slate-800">{labels[row.status]}</span>
                </div>
                <p className={sub}>درخواست‌کننده {row.actor} {row.bytes > 0 && " • " + size(row.bytes)}
                  {row.expiresAt && row.status === "ready" && " • انقضا " + formatJalaliDateTime(row.expiresAt)}
                  {row.downloadedAt && " • دانلود " + formatJalaliDateTime(row.downloadedAt)}
                </p>
                {row.status === "running" && <Progress label="ساخت" percent={row.progress} />}
                {row.status === "failed" && <p className="text-rose-600 dark:text-rose-400">{row.error || "ساخت نسخه ناموفق بود."}</p>}
                {row.status === "ready" && (selected === row.id ?
                  <form className="space-y-3" onSubmit={e => submit(e, "download", row)}>
                    <Password />
                    <div className="flex gap-4">
                      <button className={action} disabled={!!busy || loadError}><Download size={16} /> تأیید و دانلود</button>
                      <button type="button" disabled={!!busy} onClick={() => setSelected("")}>انصراف</button>
                    </div>
                    {busy === "download" && <Progress label="دانلود" percent={percent} />}
                  </form>
                  : <button disabled={!!busy || loadError} className={action} onClick={() => setSelected(row.id)}><Download size={16} /> دانلود</button>
                )}
              </li>
            ))}
          </ol>
        </section>
      </>}
    </div>
  );
}

function Progress({ label, percent }: { label: string; percent: number }) {
  return <div className="flex items-center gap-3 text-xs">
    <progress className="min-w-0 flex-1 accent-emerald-600" aria-label={label} value={percent} max={100} />
    <span>{label} {toPersianDigits(percent)}٪</span>
  </div>;
}
