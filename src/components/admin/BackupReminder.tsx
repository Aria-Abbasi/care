"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { DatabaseBackup } from "lucide-react";
import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";

export default function BackupReminder() {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let current: AbortController | undefined;
    async function refresh() {
      if (document.hidden) return;
      current?.abort();
      const request = new AbortController();
      current = request;
      try {
        const response = await fetch("/api/admin/backups?summary=1", { cache: "no-store", signal: request.signal });
        if (!response.ok) throw new Error();
        const { reminderDays, lastDownload } = await response.json();
        const due = reminderDays > 0 && (!lastDownload || Date.now() - Date.parse(lastDownload) >= reminderDays * 86400000);
        setNotice(!due ? "" : lastDownload
          ? `آخرین دانلود کامل در ${formatJalaliDateTime(lastDownload)} بود. موعد یادآوری ${toPersianDigits(reminderDays)} روزه رسیده است.`
          : "هنوز دانلود نسخهٔ کامل ثبت نشده است.");
      } catch {
        if (!request.signal.aborted) setNotice("وضعیت آخرین دانلود در دسترس نیست.");
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 3600000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  if (!notice) return null;
  return (
    <aside className="no-print flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      <DatabaseBackup className="size-5" aria-hidden />
      <div className="min-w-44 flex-1 text-xs leading-6">
        <strong>یادآوری پشتیبان‌گیری</strong>
        <p>{notice}</p>
      </div>
      <Link href="/backups" className="inline-flex min-h-11 items-center rounded-xl bg-amber-900 px-4 text-xs font-bold text-white">مدیریت نسخه‌ها</Link>
    </aside>
  );
}
