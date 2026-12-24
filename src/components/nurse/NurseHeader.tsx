"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, LogOut, ShieldCheck, Timer } from "lucide-react";
import ThemeToggle from "@/components/ThemeToggle";
import { formatJalaliTime, tehranMoment, toPersianDigits } from "@/lib/jalali";

interface NurseHeaderProps {
  user?: {
    id: string;
    username: string;
    fullName: string;
    role: string;
  } | null;
}

export default function NurseHeader({ user }: NurseHeaderProps) {
  const router = useRouter();
  const [timeStr, setTimeStr] = useState("");
  const [dateStr, setDateStr] = useState("");

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTimeStr(formatJalaliTime(now));
      setDateStr(toPersianDigits(tehranMoment(now).locale("fa").format("jD jMMMM")));
    };
    updateTime();
    const interval = setInterval(updateTime, 10000);
    return () => clearInterval(interval);
  }, []);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  function handleOpenQuickActions() {
    window.dispatchEvent(new CustomEvent("open-quick-action-menu"));
  }

  return (
    <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800 shadow-xs px-2.5 sm:px-4 py-2 transition-colors overflow-x-clip">
      <div className="max-w-3xl mx-auto flex items-center justify-between gap-1.5 sm:gap-2.5">
        {/* Right side: + Quick Action Button & Title */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={handleOpenQuickActions}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-90 text-white flex items-center justify-center shadow-md shadow-emerald-600/30 transition-all flex-shrink-0 cursor-pointer"
            title="انتخاب فعالیت پرتکرار (ثبت سریع)"
            aria-label="فعالیت پرتکرار"
          >
            <Plus className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2.5]" />
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h1 className="text-[13px] sm:text-base font-black text-slate-900 dark:text-slate-100 leading-tight truncate">
                لیست فعالیت‌ها
              </h1>
              <span className="hidden sm:inline-block px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800/60 truncate">
                {user?.fullName}
              </span>
            </div>
            <div className="flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap overflow-hidden">
              <span className="shrink-0">
                <span className="hidden sm:inline">ساعت </span>
                {timeStr}
              </span>
              <span className="shrink-0">•</span>
              <span className="truncate">{dateStr}</span>
            </div>
          </div>
        </div>

        {/* Left side (Header Actions): Clean, compact and uncrowded */}
        <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
          {user?.role !== "VIEWER" && (
            <Link href="/hr" className="text-xs font-bold px-2">پرسنل</Link>
          )}
          <Link
            href="/dvt"
            className="inline-flex items-center gap-1 sm:gap-1.5 min-h-10 sm:min-h-11 px-2 sm:px-3 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:hover:bg-teal-900/70 dark:text-teal-200 border border-teal-200 dark:border-teal-800/70 text-[11px] sm:text-xs font-black transition whitespace-nowrap"
            title="مراقبت DVT"
            aria-label="مراقبت DVT"
          >
            <Timer className="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <span className="hidden sm:inline">مراقبت DVT</span>
            <span className="sm:hidden">DVT</span>
          </Link>

          <ThemeToggle />

          {(user?.role === "ADMIN" || user?.role === "VIEWER") && (
            <button
              type="button"
              onClick={() => router.push("/dashboard")}
              className="min-h-10 min-w-10 sm:min-h-11 sm:min-w-11 flex items-center justify-center rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300 border border-transparent dark:border-slate-700 transition"
              title="بازگشت به داشبورد"
              aria-label="بازگشت به داشبورد"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            </button>
          )}

          <button
            type="button"
            onClick={handleLogout}
            className="min-h-10 min-w-10 sm:min-h-11 sm:min-w-11 flex items-center justify-center rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/40 dark:hover:bg-rose-900/60 dark:text-rose-300 border border-transparent dark:border-rose-900/40 transition"
            title="خروج از حساب"
            aria-label="خروج از حساب"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
