"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Stethoscope,
  LogOut,
  HeartPulse,
  Timer,
  Users,
  LayoutDashboard,
  ListChecks,
} from "lucide-react";
import ThemeToggle from "@/components/ThemeToggle";

export default function LegacyPortalNav() {
  const pathname = usePathname();

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const navItems = [
    { href: "/dashboard", label: "داشبورد", icon: LayoutDashboard },
    { href: "/performance", label: "گزارش عملکرد", icon: ListChecks },
    { href: "/dvt", label: "مراقبت DVT", icon: Timer },
    { href: "/hr", label: "پرسنل و حقوق", icon: Users },
    { href: "/nurse/timeline", label: "بازگشت به صفحه پرستار", icon: Stethoscope },
  ];

  const isNavItemActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav className="no-print overflow-x-clip bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-30 shadow-sm transition-colors">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-3 h-16">
          {/* Logo & Title */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 xl:flex-initial">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-emerald-600 flex items-center justify-center text-white shadow-md shadow-emerald-600/30 shrink-0">
              <HeartPulse className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] sm:text-sm font-black text-slate-900 dark:text-slate-100 leading-tight truncate">
                سامانه مراقبت در منزل
              </div>
              <div className="text-[10px] sm:text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                پرونده مراقبت (پرستاری و ثبت)
              </div>
            </div>
          </div>

          {/* Desktop Inline Nav Links (xl and above) */}
          <div className="hidden xl:flex items-center gap-1 overflow-x-auto scrollbar-none">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = isNavItemActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-1.5 min-h-11 px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition ${
                    isActive
                      ? "bg-slate-900 dark:bg-emerald-600 text-white shadow-sm"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive
                        ? "text-emerald-400 dark:text-white"
                        : "text-slate-500 dark:text-slate-400"
                    }`}
                  />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>

          {/* Quick actions */}
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <ThemeToggle />

            <button
              type="button"
              onClick={handleLogout}
              className="min-h-11 min-w-11 flex items-center justify-center rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition"
              title="خروج از حساب"
              aria-label="خروج از حساب"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Tablet & Mobile Horizontal Scrollable Pill Bar (< xl) with scroll-fade indicator */}
      {navItems.length > 0 && (
        <div className="xl:hidden relative border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70">
          <div className="flex items-center gap-1.5 px-3 sm:px-6 py-2 overflow-x-auto scrollbar-none">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = isNavItemActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition ${
                    isActive
                      ? "bg-slate-900 dark:bg-emerald-600 text-white shadow-sm"
                      : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white dark:hover:bg-slate-800 bg-white/80 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive
                        ? "text-emerald-400 dark:text-white"
                        : "text-slate-500 dark:text-slate-400"
                    }`}
                  />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <span className="w-4 shrink-0" aria-hidden="true" />
          </div>
          {/* Scroll-fade indicator on trailing edge (left side in RTL) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-slate-50 via-slate-50/80 to-transparent dark:from-slate-900 dark:via-slate-900/80"
          />
        </div>
      )}
    </nav>
  );
}
