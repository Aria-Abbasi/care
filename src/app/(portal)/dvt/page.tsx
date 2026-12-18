"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  FileText,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Play,
  Ruler,
  Timer,
  X,
} from "lucide-react";
import SharedTimers, {
  useSharedTimers,
  type TimerNotice,
} from "@/components/nurse/SharedTimers";
import DvtStartPhotoModal, {
  type DvtStartTarget,
} from "@/components/nurse/DvtStartPhotoModal";
import DvtOverviewSection from "@/components/dvt/DvtOverviewSection";
import DvtHistorySection from "@/components/dvt/DvtHistorySection";
import DvtGalleryCompare from "@/components/dvt/DvtGalleryCompare";
import DvtMeasurementsSection from "@/components/dvt/DvtMeasurementsSection";
import DvtReportsSection from "@/components/dvt/DvtReportsSection";
import { toPersianDigits } from "@/lib/jalali";

type DvtTabKey =
  | "overview"
  | "timers"
  | "history"
  | "gallery"
  | "measurements"
  | "reports";

const DVT_TABS: Array<{
  id: DvtTabKey;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: "overview", label: "نمای کلی", icon: LayoutDashboard },
  { id: "timers", label: "تایمرهای فعال", icon: Timer },
  { id: "history", label: "تاریخچه فعالیت‌ها", icon: History },
  { id: "gallery", label: "گالری و مقایسه تصاویر", icon: ImageIcon },
  { id: "measurements", label: "اندازه‌گیری‌ها", icon: Ruler },
  { id: "reports", label: "گزارش‌ها", icon: FileText },
];

export default function DvtPortalPage() {
  const [activeTab, setActiveTab] = useState<DvtTabKey>("overview");
  const [userRole, setUserRole] = useState<string>("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [notice, setNotice] = useState<TimerNotice | null>(null);
  const [startTarget, setStartTarget] = useState<DvtStartTarget | null>(null);

  const bumpRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const sharedTimers = useSharedTimers(bumpRefresh);

  useEffect(() => {
    // Support ?tab=... deep linking safely on client mount
    if (typeof window !== "undefined") {
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      if (
        tabParam === "overview" ||
        tabParam === "timers" ||
        tabParam === "history" ||
        tabParam === "gallery" ||
        tabParam === "measurements" ||
        tabParam === "reports"
      ) {
        setActiveTab(tabParam);
      }
    }

    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.user?.role) setUserRole(json.user.role);
      })
      .catch(() => {});
  }, []);

  function openNewDvtModal(lockedLegSide?: "right" | "left") {
    setStartTarget({
      taskTitle: lockedLegSide
        ? `مراقبت DVT ${lockedLegSide === "right" ? "پای راست" : "پای چپ"}`
        : "بالا بردن پاها (مراقبت DVT)",
      ...(lockedLegSide ? { lockedLegSide } : {}),
    });
  }

  function handleSelectTab(tab: DvtTabKey) {
    setActiveTab(tab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", tab);
      window.history.replaceState({}, "", url.toString());
    }
  }

  const activeCount = sharedTimers.timers.length;

  return (
    <div className="space-y-5">
      {/* Page Header (hidden when printing report) */}
      <div className="no-print bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="w-10 h-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shadow-md shadow-teal-600/25 shrink-0">
                <Activity className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-lg sm:text-2xl font-black text-slate-900 dark:text-slate-100 leading-tight">
                  مراقبت و پایش تخصصی DVT
                </h1>
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  مدیریت تایمرهای مشترک، آمار تفکیک‌شده پاها، گالری مقایسه تصاویر، اندازه‌گیری دور پا و گزارش پزشک
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {activeCount > 0 && (
              <button
                type="button"
                onClick={() => handleSelectTab("timers")}
                className="min-h-11 px-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-xs font-black inline-flex items-center gap-2 transition"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>{toPersianDigits(activeCount)} تایمر فعال</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => openNewDvtModal()}
              className="min-h-11 px-4 rounded-2xl bg-teal-600 hover:bg-teal-700 active:scale-[0.98] text-white text-xs font-black inline-flex items-center gap-1.5 shadow-md shadow-teal-600/25 transition"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>شروع تایمر DVT جدید</span>
            </button>
          </div>
        </div>

        {/* 6 Internal Navigation Tabs */}
        <div
          role="tablist"
          aria-label="بخش‌های مراقبت DVT"
          className="relative -mx-1 px-1"
        >
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
            {DVT_TABS.map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`shrink-0 min-h-11 px-3.5 py-2 rounded-2xl text-xs font-black whitespace-nowrap inline-flex items-center gap-1.5 transition ${
                    isSelected
                      ? "bg-slate-900 dark:bg-teal-600 text-white shadow-sm"
                      : "bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isSelected ? "text-teal-300 dark:text-white" : "text-slate-500 dark:text-slate-400"
                    }`}
                  />
                  <span>{tab.label}</span>
                  {tab.id === "timers" && activeCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                        isSelected
                          ? "bg-white/20 text-white"
                          : "bg-emerald-600 text-white"
                      }`}
                    >
                      {toPersianDigits(activeCount)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Timer Action Notice Banner */}
      {notice && (
        <div
          role="status"
          className={`no-print p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs font-bold ${
            notice.kind === "success"
              ? "bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200"
              : notice.kind === "warning"
                ? "bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200"
                : "bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200"
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="بستن اعلان"
            className="min-h-9 min-w-9 flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Active Tab Content */}
      {activeTab === "overview" && (
        <DvtOverviewSection
          refreshTick={refreshTick}
          onGoToTab={(tab) => handleSelectTab(tab)}
        />
      )}

      {activeTab === "timers" && (
        <div className="space-y-4">
          {/* Quick Start Card */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
                  شروع و کنترل تایمرهای مشترک DVT
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  تایمرهای فعال بین تمام دستگاه‌های پرستار، سرپرست و مشاهده‌گر به‌صورت زنده همگام‌سازی می‌شوند.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openNewDvtModal()}
                className="min-h-11 px-4 rounded-2xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-sm transition shrink-0"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>شروع تایمر DVT جدید</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => openNewDvtModal("right")}
                className="min-h-12 px-4 rounded-2xl bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/40 dark:hover:bg-teal-950/70 border border-teal-200 dark:border-teal-800 text-teal-900 dark:text-teal-200 text-xs font-black flex items-center justify-between transition"
              >
                <span>شروع سریع تایمر پای راست</span>
                <Play className="w-4 h-4 text-teal-600 dark:text-teal-400 fill-current" />
              </button>
              <button
                type="button"
                onClick={() => openNewDvtModal("left")}
                className="min-h-12 px-4 rounded-2xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800 text-indigo-900 dark:text-indigo-200 text-xs font-black flex items-center justify-between transition"
              >
                <span>شروع سریع تایمر پای چپ</span>
                <Play className="w-4 h-4 text-indigo-600 dark:text-indigo-400 fill-current" />
              </button>
            </div>
          </div>

          {/* Shared Active Timers */}
          {sharedTimers.timers.length > 0 || sharedTimers.offline ? (
            <SharedTimers {...sharedTimers} onNotify={setNotice} />
          ) : (
            <div className="bg-white dark:bg-slate-900 p-10 rounded-3xl border border-slate-200 dark:border-slate-800 text-center space-y-2">
              <Timer className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
              <p className="text-sm font-black text-slate-700 dark:text-slate-300">
                در حال حاضر هیچ تایمر فعالی در جریان نیست
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                برای شروع مراقبت جدید، دکمه «شروع تایمر DVT جدید» را لمس کنید.
              </p>
            </div>
          )}
        </div>
      )}

      {activeTab === "history" && (
        <DvtHistorySection
          userRole={userRole}
          refreshTick={refreshTick}
          onDataMutated={bumpRefresh}
        />
      )}

      {activeTab === "gallery" && (
        <DvtGalleryCompare
          userRole={userRole}
          refreshTick={refreshTick}
          onDataMutated={bumpRefresh}
        />
      )}

      {activeTab === "measurements" && (
        <DvtMeasurementsSection userRole={userRole} refreshTick={refreshTick} />
      )}

      {activeTab === "reports" && <DvtReportsSection refreshTick={refreshTick} />}

      {/* Shared DVT Start Photo Modal */}
      <DvtStartPhotoModal
        open={!!startTarget}
        target={startTarget}
        onClose={() => setStartTarget(null)}
        timers={sharedTimers.timers}
        onStarted={() => {
          void sharedTimers.refresh();
          bumpRefresh();
          setActiveTab("timers");
        }}
      />
    </div>
  );
}
