"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  FilePlus2,
  FolderCog,
  FolderHeart,
  ListFilter,
  Plus,
  Presentation,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { toPersianDigits } from "@/lib/jalali";
import CategoryManager from "@/components/medical-documents/CategoryManager";
import DoctorPresentationMode from "@/components/medical-documents/DoctorPresentationMode";
import MedicalDocumentDetail from "@/components/medical-documents/MedicalDocumentDetail";
import MedicalDocumentForm from "@/components/medical-documents/MedicalDocumentForm";
import MedicalDocumentList from "@/components/medical-documents/MedicalDocumentList";
import MedicalDocumentReports from "@/components/medical-documents/MedicalDocumentReports";
import {
  DocumentStats,
  MedicalDocItem,
  MedicalDocumentReferences,
  PortalUser,
} from "@/components/medical-documents/types";

type ActiveTab = "list" | "create" | "reports" | "categories" | "trash";

const EMPTY_REFERENCES: MedicalDocumentReferences = {
  types: [],
  bodyParts: [],
  doctors: [],
  centers: [],
  limits: { maxPdfMb: 50, maxImageMb: 20 },
};

export default function MedicalDocumentsPage() {
  const router = useRouter();

  const [user, setUser] = useState<PortalUser | null>(null);
  const [references, setReferences] =
    useState<MedicalDocumentReferences>(EMPTY_REFERENCES);
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("list");
  const [editingDocument, setEditingDocument] = useState<MedicalDocItem | null>(
    null
  );
  const [formKey, setFormKey] = useState(0);
  const [formDirty, setFormDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const [activeDetailId, setActiveDetailId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [presentationIds, setPresentationIds] = useState<string[] | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [trashCount, setTrashCount] = useState(0);

  const [toast, setToast] = useState<{
    message: string;
    tone: "success" | "error";
  } | null>(null);

  const notify = useCallback(
    (message: string, tone: "success" | "error" = "success") => {
      setToast({ message, tone });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadReferences = useCallback(async () => {
    const res = await fetch("/api/medical-documents/references");
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "خطا در دریافت اطلاعات پایه اسناد پزشکی");
    }
    const data = await res.json();
    setReferences({
      types: Array.isArray(data.types) ? data.types : [],
      bodyParts: Array.isArray(data.bodyParts) ? data.bodyParts : [],
      doctors: Array.isArray(data.doctors) ? data.doctors : [],
      centers: Array.isArray(data.centers) ? data.centers : [],
      limits: {
        maxPdfMb: data.limits?.maxPdfMb ?? 50,
        maxImageMb: data.limits?.maxImageMb ?? 20,
      },
    });
  }, []);

  const bootstrap = useCallback(async () => {
    setBootLoading(true);
    setBootError(null);
    try {
      const meRes = await fetch("/api/auth/me");
      if (!meRes.ok) {
        router.replace("/login");
        return;
      }
      const meData = await meRes.json();
      const meUser = meData?.user as PortalUser | undefined;
      if (!meUser) {
        router.replace("/login");
        return;
      }

      // Defense-in-depth RBAC for administrator-only medical documents
      if (meUser.role !== "ADMIN") {
        router.replace(meUser.role === "NURSE" ? "/nurse/timeline" : "/dashboard");
        return;
      }

      setUser(meUser);
      await loadReferences();
    } catch (err) {
      setBootError(
        err instanceof Error ? err.message : "خطا در بارگذاری ماژول اسناد پزشکی"
      );
    } finally {
      setBootLoading(false);
    }
  }, [router, loadReferences]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Browser-level unsaved-changes guard
  useEffect(() => {
    if (!(activeTab === "create" && formDirty)) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [activeTab, formDirty]);

  const isAdmin = user?.role === "ADMIN";

  function guardedRun(action: () => void) {
    if (activeTab === "create" && formDirty) {
      setPendingAction(() => action);
      return;
    }
    action();
  }

  function switchTab(next: ActiveTab) {
    if (!isAdmin && (next === "create" || next === "categories" || next === "trash")) {
      return;
    }
    if (next === activeTab && !(next === "create" && editingDocument)) return;
    guardedRun(() => {
      if (next === "create") {
        setEditingDocument(null);
        setFormKey((k) => k + 1);
      }
      setFormDirty(false);
      setActiveTab(next);
    });
  }

  async function openEditForDocument(doc: MedicalDocItem) {
    if (!isAdmin) return;
    guardedRun(async () => {
      let fullDoc = doc;
      try {
        const res = await fetch(
          `/api/medical-documents/${encodeURIComponent(doc.id)}`
        );
        if (res.ok) {
          const data = await res.json();
          if (data.document) fullDoc = data.document;
        }
      } catch {
        // fallback to provided doc
      }
      setActiveDetailId(null);
      setEditingDocument(fullDoc);
      setFormDirty(false);
      setFormKey((k) => k + 1);
      setActiveTab("create");
    });
  }

  function handleToggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function handleSelectMany(ids: string[]) {
    setSelectedIds((prev) => Array.from(new Set([...prev, ...ids])));
  }

  const handleStatsUpdated = useCallback((st: DocumentStats) => {
    const tCount =
      typeof st.trashCount === "number"
        ? st.trashCount
        : typeof st.trash === "number"
          ? st.trash
          : undefined;
    if (typeof tCount === "number") {
      setTrashCount(tCount);
    }
  }, []);

  // Block rendering if loading or redirecting NURSE
  if (bootLoading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-20 rounded-2xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-12 rounded-2xl bg-slate-200 dark:bg-slate-800" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-44 rounded-2xl bg-slate-200 dark:bg-slate-800" />
          <div className="h-44 rounded-2xl bg-slate-200 dark:bg-slate-800" />
          <div className="h-44 rounded-2xl bg-slate-200 dark:bg-slate-800" />
        </div>
      </div>
    );
  }

  if (!user || user.role !== "ADMIN") {
    return null;
  }

  if (bootError) {
    return (
      <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-8 text-center space-y-3">
        <AlertTriangle className="w-9 h-9 text-rose-500 mx-auto" />
        <p className="text-sm font-black text-rose-700 dark:text-rose-300">
          {bootError}
        </p>
        <button
          type="button"
          onClick={bootstrap}
          className="min-h-11 inline-flex items-center gap-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
        >
          <RefreshCw className="w-4 h-4" />
          تلاش مجدد
        </button>
      </div>
    );
  }

  const allTabs: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    adminOnly?: boolean;
    badge?: number;
  }> = [
    { id: "list", label: "فهرست اسناد", icon: ListFilter },
    {
      id: "create",
      label: editingDocument ? "ویرایش سند" : "ثبت سند جدید",
      icon: FilePlus2,
      adminOnly: true,
    },
    { id: "reports", label: "گزارش‌ها", icon: BarChart3 },
    {
      id: "categories",
      label: "مدیریت دسته‌بندی‌ها",
      icon: FolderCog,
      adminOnly: true,
    },
    {
      id: "trash",
      label: "زباله‌دان",
      icon: Trash2,
      adminOnly: true,
      badge: trashCount > 0 ? trashCount : undefined,
    },
  ];
  const tabs = allTabs.filter((t) => !t.adminOnly || isAdmin);

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <header className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/25 shrink-0">
            <FolderHeart className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-slate-100 truncate">
              بایگانی و مدیریت اسناد پزشکی
            </h1>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
              نگهداری متمرکز آزمایش‌ها، تصویربرداری‌ها، گزارش‌های PDF، ترجمه‌ها و حالت نمایش برای پزشک
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setPresentationIds(selectedIds)}
              className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 text-xs font-black hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition"
            >
              <Presentation className="w-4 h-4" />
              ارائه به پزشک ({toPersianDigits(selectedIds.length)})
            </button>
          )}

          {isAdmin && activeTab !== "create" && (
            <button
              type="button"
              onClick={() => switchTab("create")}
              className="min-h-11 inline-flex items-center gap-1.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition shadow-md shadow-emerald-600/25"
            >
              <Plus className="w-4 h-4" />
              ثبت سند جدید
            </button>
          )}
        </div>
      </header>

      {/* Internal Section Tabs */}
      <div
        role="tablist"
        aria-label="بخش‌های اسناد پزشکی"
        className="no-print flex items-center gap-1.5 overflow-x-auto pb-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => switchTab(tab.id)}
              className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-bold whitespace-nowrap shrink-0 transition ${
                active
                  ? "bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600 shadow-sm"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
              {typeof tab.badge === "number" && (
                <span
                  className={`px-1.5 py-0.5 rounded-lg text-[10px] font-black ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {toPersianDigits(tab.badge)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div>
        {activeTab === "list" && (
          <MedicalDocumentList
            references={references}
            isAdmin={isAdmin}
            refreshKey={refreshKey}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onSelectMany={handleSelectMany}
            onClearSelection={() => setSelectedIds([])}
            onOpenDetail={(id) => setActiveDetailId(id)}
            onEditDocument={openEditForDocument}
            onOpenPresentation={(ids) => setPresentationIds(ids)}
            onStatsUpdated={handleStatsUpdated}
            onMutated={() => setRefreshKey((k) => k + 1)}
            onNotify={notify}
          />
        )}

        {activeTab === "create" && isAdmin && (
          <MedicalDocumentForm
            key={`${formKey}-${editingDocument?.id ?? "new"}`}
            references={references}
            initialDocument={editingDocument}
            onDirtyChange={setFormDirty}
            onReferencesUpdated={loadReferences}
            onNotify={notify}
            onCancel={() =>
              guardedRun(() => {
                setEditingDocument(null);
                setFormDirty(false);
                setActiveTab("list");
              })
            }
            onSaved={(savedDoc, mode) => {
              setEditingDocument(null);
              setFormDirty(false);
              setRefreshKey((k) => k + 1);
              setActiveTab("list");
              setActiveDetailId(savedDoc.id);
              notify(
                mode === "edit"
                  ? `تغییرات سند ${toPersianDigits(savedDoc.registrationNumber)} ذخیره شد.`
                  : `سند جدید با شماره ثبت ${toPersianDigits(savedDoc.registrationNumber)} ثبت شد.`,
                "success"
              );
            }}
          />
        )}

        {activeTab === "reports" && (
          <MedicalDocumentReports
            references={references}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onSelectMany={handleSelectMany}
            onClearSelection={() => setSelectedIds([])}
            onOpenDetail={(id) => setActiveDetailId(id)}
            onOpenPresentation={(ids) => setPresentationIds(ids)}
          />
        )}

        {activeTab === "categories" && isAdmin && (
          <CategoryManager
            references={references}
            onUpdated={loadReferences}
            onNotify={notify}
          />
        )}

        {activeTab === "trash" && isAdmin && (
          <MedicalDocumentList
            references={references}
            isAdmin={isAdmin}
            trashMode
            refreshKey={refreshKey}
            selectedIds={[]}
            onToggleSelect={() => {}}
            onSelectMany={() => {}}
            onClearSelection={() => {}}
            onOpenDetail={(id) => setActiveDetailId(id)}
            onEditDocument={openEditForDocument}
            onOpenPresentation={() => {}}
            onStatsUpdated={handleStatsUpdated}
            onMutated={() => setRefreshKey((k) => k + 1)}
            onNotify={notify}
          />
        )}
      </div>

      {/* Document Detail Modal */}
      {activeDetailId && (
        <MedicalDocumentDetail
          documentId={activeDetailId}
          isAdmin={isAdmin}
          onClose={() => setActiveDetailId(null)}
          onEdit={(doc) => openEditForDocument(doc)}
          onOpenPresentation={(ids) => setPresentationIds(ids)}
          onMutated={() => setRefreshKey((k) => k + 1)}
          onNotify={notify}
        />
      )}

      {/* Fullscreen Doctor Presentation Mode */}
      {presentationIds && presentationIds.length > 0 && (
        <DoctorPresentationMode
          documentIds={presentationIds}
          onClose={() => setPresentationIds(null)}
        />
      )}

      {/* Unsaved-Changes Confirmation Dialog */}
      {pendingAction && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-black">تغییرات ذخیره نشده‌اند</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              در فرم ثبت/ویرایش سند پزشکی تغییراتی انجام داده‌اید که هنوز ذخیره نشده‌اند. آیا مطمئن هستید که می‌خواهید بدون ذخیره از این صفحه خارج شوید؟
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="min-h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                ادامه ویرایش
              </button>
              <button
                type="button"
                onClick={() => {
                  const act = pendingAction;
                  setPendingAction(null);
                  setFormDirty(false);
                  act();
                }}
                className="min-h-11 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                خروج بدون ذخیره
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`no-print fixed top-[calc(5rem+env(safe-area-inset-top))] md:top-auto md:bottom-5 left-5 max-md:right-5 z-[90] max-w-sm rounded-2xl border px-4 py-3 shadow-xl flex items-center gap-2.5 text-xs font-bold ${
            toast.tone === "success"
              ? "bg-emerald-900 text-emerald-50 border-emerald-700"
              : "bg-rose-900 text-rose-50 border-rose-700"
          }`}
        >
          {toast.tone === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0" />
          )}
          <span className="leading-relaxed">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 opacity-75 hover:opacity-100"
            aria-label="بستن پیام"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
