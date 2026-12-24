"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity, CalendarClock, DatabaseBackup, Ellipsis, FileText, FolderHeart,
  HeartPulse, LayoutDashboard, LogOut, ChevronDown, ListChecks,
  Pill, Stethoscope, Timer, Users, UtensilsCrossed, X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import ThemeToggle from "@/components/ThemeToggle";
import LegacyPortalNav from "./LegacyPortalNav";
import { RoleContext } from "./PortalRole";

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
    { href: "/performance", label: "گزارش عملکرد", icon: ListChecks, adminOnly: true },
    { href: "/hr", label: "پرسنل و حقوق", icon: Users, adminOnly: true },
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

const subtitles:Record<string,string> = {
  "/dvt":"جلسات، تصاویر و تایمرها", "/schedules":"برنامه‌ها و زمان‌بندی", "/medications":"موجودی و نسخه‌ها",
  "/recipes":"رژیم و دستورهای غذایی", "/report":"گزارش بالینی بیمار", "/medical-documents":"آزمایش‌ها و تصویربرداری",
  "/performance":"فعالیت‌ها به تفکیک کاربر", "/hr":"پرونده پرسنل، درخواست‌ها و حقوق", "/users":"حساب‌ها و نقش‌ها", "/backups":"تهیه و دریافت نسخه پشتیبان",
  "/system-health":"وضعیت سرویس و ذخیره‌سازی",
};
const actionStyle = "min-h-11 min-w-11 rounded-xl inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600";


export default function AdminNav({ user, children }: { user: NavUser; children: ReactNode }) {
  if (user.role === "NURSE") {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <LegacyPortalNav />
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8"><RoleContext.Provider value={user.role}>{children}</RoleContext.Provider></main>
      </div>
    );
  }
  return <ResponsiveAdminNav user={user}>{children}</ResponsiveAdminNav>;
}

function ResponsiveAdminNav({ user, children }: { user: NavUser; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState<string | null>(null);
  const header = useRef<HTMLElement>(null);
  const [panel, setPanel] = useState<"more" | null>(null);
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
    setOpen(null);
    setPanel(null);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!header.current?.contains(event.target as Node)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        header.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
        setOpen(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  useEffect(() => {
    if (!panel) return;
    const media = window.matchMedia("(max-width: 767px)");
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

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  function navLink(item: NavItem, variant:"mobile"|"grid") {
    const Icon=item.icon;
    const active=isActive(item.href);
    return <Link key={item.href} href={item.href} aria-current={active?"page":undefined}
      aria-label={item.label} onClick={()=>setPanel(null)}
      className={`flex min-w-0 items-center justify-center gap-1 rounded-xl font-bold min-h-14 px-2 py-2 flex-col text-center ${variant==="mobile"?"text-[10px]":"text-xs"} ${active?"bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200":"text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
      <Icon className="w-5 h-5 shrink-0" aria-hidden />
      <span>{variant==="mobile"?item.mobileLabel||item.label:item.label}</span>
    </Link>;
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
    <div className="admin-shell min-h-screen bg-slate-50 dark:bg-slate-950">
      <header className="no-print sticky top-0 z-30 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-1 px-3 xl:px-7 py-2">
        <div className="md:hidden lg:block min-w-0">{brand()}</div>
        <div className="hidden md:block lg:hidden">{brand(true)}</div>
        <nav ref={header} aria-label="بخش‌های مدیریت" className="hidden md:flex items-center gap-1 xl:gap-2">
          {groups.map((group,index)=>{
            const active=group.items.some(i=>isActive(i.href));
            const shown=open===group.label;
            const style=`inline-flex items-center justify-center whitespace-nowrap gap-1 min-h-11 px-2 lg:px-3 xl:px-4 text-xs xl:text-sm font-bold rounded-full transition-colors ${shown||active ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300":"text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"}`;
            if (index===0) return <Link key={group.label} className={style} onClick={()=>setOpen(null)} href="/dashboard" aria-current={active?"page":undefined}>نمای کلی</Link>;
            return <div key={group.label} className="lg:relative">
              <button className={style} aria-expanded={shown} aria-controls={shown?"nav-"+index:undefined}
                onClick={()=>setOpen(shown?null:group.label)}>{group.label}<ChevronDown className={`size-4 ${shown?"rotate-180":""}`} /></button>
              {shown && <div id={"nav-"+index} className={`absolute top-full mt-2 w-[460px] p-2 rounded-3xl shadow-xl shadow-slate-900/10 border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-lg grid gap-1 max-h-[70dvh] overflow-auto left-1/2 -translate-x-1/2 ${group.items.length===1?"grid-cols-1":"grid-cols-2"} ${index===1?"lg:left-auto lg:right-0 lg:translate-x-0":index===3?"lg:left-0 lg:translate-x-0":""}`}>
                {group.items.map((item,i)=>{
                  const Icon=item.icon;
                  return <Link key={item.href} href={item.href} aria-current={isActive(item.href)?"page":undefined}
                    onClick={()=>setOpen(null)} className="flex gap-3 items-center rounded-2xl p-3 hover:bg-slate-50 dark:hover:bg-slate-800 aria-[current=page]:bg-emerald-50 dark:aria-[current=page]:bg-emerald-950">
                    <span className={`rounded-xl p-2.5 shrink-0 ${[
                      "bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200",
                      "bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200",
                      "bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-200",
                      "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200",
                    ][i%4]}`}><Icon className="size-5" /></span>
                    <span className="space-y-1"><strong className="block text-sm">{item.label}</strong><span className="block text-[11px] text-slate-500 dark:text-slate-400">{subtitles[item.href]}</span></span>
                  </Link>;
                })}
              </div>}
            </div>;
          })}
        </nav>
        <div className="flex items-center gap-2 shrink-0"><span className="hidden xl:block max-w-32 truncate text-xs font-bold">{user.fullName}</span>{accountActions()}</div>
      </header>
      <div className="min-w-0">
        <main className="admin-content min-w-0 w-full p-3 sm:p-5 xl:p-7"><RoleContext.Provider value={user.role}>{children}</RoleContext.Provider></main>
      </div>

      <nav aria-label="ناوبری اصلی مدیریت" className="no-print admin-bottom-nav md:hidden fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-0.5 px-1 pt-1 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-lg">
        {primaryItems.map(item => navLink(item, "mobile"))}
        <button type="button" aria-haspopup="dialog" aria-expanded={panel === "more"} onClick={() => setPanel("more")} className={`min-w-0 flex flex-col items-center justify-center gap-1 min-h-14 rounded-xl text-[10px] font-bold ${moreItems.some(item => isActive(item.href)) ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200" : "text-slate-600 dark:text-slate-300"}`}>
          <Ellipsis className="w-5 h-5" aria-hidden="true" />بیشتر
        </button>
      </nav>

      {panel && (
        <dialog ref={dialogRef} aria-label="بخش‌های بیشتر" onCancel={event => { event.preventDefault(); setPanel(null); }}
          onClick={event => { if (event.target === event.currentTarget) setPanel(null); }}
          className="no-print admin-nav-dialog fixed m-0 p-0 border-0 bg-transparent text-slate-900 dark:text-slate-100 max-w-none max-h-none inset-x-0 bottom-0 top-auto w-full">
          <div className="bg-white dark:bg-slate-900 shadow-xl flex flex-col rounded-t-3xl px-4 pt-3 pb-5 max-h-[80dvh] admin-more-panel">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="font-black text-sm">بخش‌های بیشتر</h2>
              <button type="button" autoFocus aria-label="بستن منو" onClick={() => setPanel(null)} className={actionStyle}><X className="w-5 h-5" /></button>
            </div>
            <nav aria-label="بخش‌های بیشتر مدیریت" className="overflow-y-auto grid grid-cols-2 min-[400px]:grid-cols-3 gap-2 pt-3">
              {moreItems.map(item => navLink(item, "grid"))}
            </nav>
          </div>
        </dialog>
      )}
    </div>
  );
}
