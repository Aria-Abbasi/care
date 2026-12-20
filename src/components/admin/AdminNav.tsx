"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity, CalendarClock, DatabaseBackup, Ellipsis, FileText, FolderHeart,
  HeartPulse, LayoutDashboard, LogOut, Menu, PanelRightClose, PanelRightOpen,
  Pill, Stethoscope, Timer, Users, UtensilsCrossed, X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import ThemeToggle from "@/components/ThemeToggle";
import LegacyPortalNav from "./LegacyPortalNav";

interface NavUser {
  id: string;
  fullName: string;
  role: string;
}

const navigation = [
  { label: "نمای کلی", items: [
    { href: "/dashboard", label: "گزارش‌ها", icon: LayoutDashboard, mobileOrder: 0 },
  ] },
  { label: "مراقبت بالینی", items: [
    { href: "/dvt", label: "مراقبت DVT", icon: Timer, mobileOrder: 1, mobileLabel: "DVT" },
    { href: "/schedules", label: "فعالیت‌ها", icon: CalendarClock, mobileOrder: 3 },
    { href: "/medications", label: "داروها", icon: Pill, mobileOrder: 2 },
    { href: "/recipes", label: "وعده‌ها و غذا", icon: UtensilsCrossed },
  ] },
  { label: "پرونده بیمار", items: [
    { href: "/report", label: "پرونده پزشکی", icon: FileText },
    { href: "/medical-documents", label: "اسناد پزشکی", icon: FolderHeart, adminOnly: true },
  ] },
  { label: "مدیریت سامانه", items: [
    { href: "/users", label: "کاربران", icon: Users, adminOnly: true },
    { href: "/backups", label: "پشتیبان‌گیری", icon: DatabaseBackup, adminOnly: true },
    { href: "/system-health", label: "سلامت سامانه", icon: Activity, adminOnly: true },
  ] },
] satisfies { label: string; items: NavItem[] }[];

interface NavItem {
  href: string;
  label: string;
  icon: typeof Timer;
  mobileOrder?: number;
  mobileLabel?: string;
  adminOnly?: boolean;
}

const COLLAPSE_KEY = "care_admin_sidebar_collapsed";
const actionStyle = "min-h-11 min-w-11 rounded-xl inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600";

export default function AdminNav({ user, children }: { user: NavUser; children: ReactNode }) {
  if (user.role === "NURSE") {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <LegacyPortalNav />
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    );
  }
  return <ResponsiveAdminNav user={user}>{children}</ResponsiveAdminNav>;
}

function ResponsiveAdminNav({ user, children }: { user: NavUser; children: ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [panel, setPanel] = useState<"drawer" | "more" | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const groups = navigation.map(group => ({
    ...group,
    items: (group.items as NavItem[]).filter(item => !item.adminOnly || user.role === "ADMIN"),
  })).filter(group => group.items.length > 0);
  const items = groups.flatMap(group => group.items);
  const primaryItems = items.filter(item => item.mobileOrder != null).sort((a, b) => a.mobileOrder! - b.mobileOrder!);
  const moreItems = items.filter(item => item.mobileOrder == null);
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  useEffect(() => {
    try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "true"); } catch {}
  }, []);

  useEffect(() => {
    setPanel(null);
  }, [pathname]);

  useEffect(() => {
    if (!panel) return;
    const media = window.matchMedia(panel === "drawer" ? "(min-width: 768px) and (max-width: 1023px)" : "(max-width: 767px)");
    const onChange = () => { if (!media.matches) setPanel(null); };
    media.addEventListener("change", onChange);
    onChange();
    return () => media.removeEventListener("change", onChange);
  }, [panel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!panel || !dialog) return;
    dialog.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [panel]);

  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSE_KEY, String(next)); } catch {}
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  function navLink(item: NavItem, variant: "expanded" | "collapsed" | "mobile" | "grid") {
    const Icon = item.icon;
    const active = isActive(item.href);
    const stacked = variant === "mobile" || variant === "grid";
    const label = variant === "mobile" ? item.mobileLabel || item.label : item.label;
    return (
      <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined}
        aria-label={item.label} onClick={() => setPanel(null)}
        title={variant === "collapsed" ? item.label : undefined}
        className={`relative group flex min-w-0 items-center justify-center gap-2 rounded-xl text-xs font-bold min-h-11 px-2.5 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600
          ${stacked ? "flex-col gap-1 min-h-14 text-center" : variant === "collapsed" ? "min-w-11" : "justify-start"}
          ${active ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
        <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
        {variant !== "collapsed" && <span className={variant === "mobile" ? "text-[10px] leading-tight" : "leading-relaxed"}>{label}</span>}
        {active && !stacked && <span className="absolute right-0 top-2 bottom-2 w-1 bg-emerald-600 rounded-l-full" aria-hidden="true" />}
        {variant === "collapsed" && (
          <span aria-hidden="true" className="pointer-events-none fixed right-[72px] mt-0 z-50 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 shadow-lg">{item.label}</span>
        )}
      </Link>
    );
  }

  function groupedLinks(compact: boolean) {
    return groups.map(group => (
      <div key={group.label} className="space-y-1">
        {compact ? <div className="border-t border-slate-200 dark:border-slate-800 mx-2" /> :
          <p className="text-[11px] font-bold px-3 text-slate-500 dark:text-slate-400">{group.label}</p>}
        {group.items.map(item => navLink(item, compact ? "collapsed" : "expanded"))}
      </div>
    ));
  }

  function brand(compact = false) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="w-10 h-10 rounded-2xl flex items-center justify-center bg-emerald-600 text-white shrink-0"><HeartPulse className="w-6 h-6" aria-hidden="true" /></span>
        {!compact && <div className="min-w-0">
          <p className="font-black text-sm leading-tight truncate">سامانه مراقبت</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">{user.role === "ADMIN" ? "مدیریت و سرپرستی" : "مشاهده و مدیریت تایمرها"}</p>
        </div>}
      </div>
    );
  }

  function accountActions(compact = false) {
    return (
      <div className={`flex items-center gap-1 ${compact ? "flex-col" : "justify-between"}`}>
        <ThemeToggle />
        <Link href="/nurse/timeline" title="نمای پای تخت بیمار" aria-label="نمای پای تخت بیمار" className={actionStyle}><Stethoscope className="w-5 h-5" aria-hidden="true" /></Link>
        <button type="button" title="خروج از حساب" aria-label="خروج از حساب" onClick={logout} className={actionStyle + " text-rose-600 dark:text-rose-400"}><LogOut className="w-5 h-5" aria-hidden="true" /></button>
      </div>
    );
  }

  return (
    <div className="admin-shell min-h-screen flex bg-slate-50 dark:bg-slate-950">
      <aside aria-label="ناوبری مدیریت" className={`no-print hidden lg:flex sticky top-0 z-30 h-[100dvh] shrink-0 flex-col border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ${collapsed ? "w-[72px] p-2" : "w-[230px] p-3"}`}>
        <div className={`flex items-center gap-1.5 py-2 ${collapsed ? "flex-col" : "justify-between"}`}>
          {brand(collapsed)}
          <button type="button" onClick={toggleSidebar} title={collapsed ? "باز کردن نوار کناری" : "جمع کردن نوار کناری"} aria-label={collapsed ? "باز کردن نوار کناری" : "جمع کردن نوار کناری"} aria-expanded={!collapsed} className={actionStyle}>
            {collapsed ? <PanelRightOpen className="w-5 h-5" /> : <PanelRightClose className="w-5 h-5" />}
          </button>
        </div>
        <nav aria-label="بخش‌های مدیریت" className={`space-y-4 flex-1 min-h-0 py-4 ${collapsed ? "admin-collapsed-links" : "overflow-y-auto"}`}>{groupedLinks(collapsed)}</nav>
        <div className="border-t border-slate-200 dark:border-slate-800 pt-2">
          {!collapsed && <p className="text-xs font-bold truncate px-2 mb-1">{user.fullName}</p>}
          {accountActions(collapsed)}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="no-print lg:hidden sticky top-0 z-30 flex items-center justify-between gap-2 px-3 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <button type="button" aria-label="باز کردن منو" aria-haspopup="dialog" aria-expanded={panel === "drawer"} onClick={() => setPanel("drawer")} className={actionStyle + " hidden md:inline-flex"}><Menu className="w-6 h-6" /></button>
            {brand()}
          </div>
          {accountActions()}
        </header>

        <main className="admin-content min-w-0 w-full p-3 sm:p-5 xl:p-7">{children}</main>
      </div>

      <nav aria-label="ناوبری اصلی مدیریت" className="no-print admin-bottom-nav md:hidden fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-0.5 px-1 pt-1 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-lg">
        {primaryItems.map(item => navLink(item, "mobile"))}
        <button type="button" aria-haspopup="dialog" aria-expanded={panel === "more"} onClick={() => setPanel("more")} className={`min-w-0 flex flex-col items-center justify-center gap-1 min-h-14 rounded-xl text-[10px] font-bold ${moreItems.some(item => isActive(item.href)) ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200" : "text-slate-600 dark:text-slate-300"}`}>
          <Ellipsis className="w-5 h-5" aria-hidden="true" />بیشتر
        </button>
      </nav>

      {panel && (
        <dialog ref={dialogRef} aria-label={panel === "drawer" ? "منوی مدیریت" : "بخش‌های بیشتر"} onCancel={event => { event.preventDefault(); setPanel(null); }}
          onClick={event => { if (event.target === event.currentTarget) setPanel(null); }}
          className={`no-print admin-nav-dialog fixed m-0 p-0 border-0 bg-transparent text-slate-900 dark:text-slate-100 max-w-none max-h-none ${panel === "drawer" ? "inset-y-0 right-0 left-auto w-[min(340px,90vw)] h-[100dvh]" : "inset-x-0 bottom-0 top-auto w-full"}`}>
          <div className={`bg-white dark:bg-slate-900 shadow-xl border-slate-200 dark:border-slate-700 flex flex-col ${panel === "drawer" ? "h-full border-l p-4" : "rounded-t-3xl border-t px-4 pt-3 pb-5 max-h-[80dvh] admin-more-panel"}`}>
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="font-black text-sm">{panel === "drawer" ? "منوی مدیریت" : "بخش‌های بیشتر"}</h2>
              <button type="button" autoFocus aria-label="بستن منو" onClick={() => setPanel(null)} className={actionStyle}><X className="w-5 h-5" /></button>
            </div>
            <nav aria-label="بخش‌های بیشتر مدیریت" className={panel === "drawer" ? "min-h-0 flex-1 overflow-y-auto py-4 space-y-4" : "overflow-y-auto grid grid-cols-2 min-[400px]:grid-cols-3 gap-2 pt-3"}>
              {panel === "drawer" ? groupedLinks(false) : moreItems.map(item => navLink(item, "grid"))}
            </nav>
          </div>
        </dialog>
      )}
    </div>
  );
}
