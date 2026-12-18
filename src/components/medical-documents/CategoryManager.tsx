"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  Building2,
  Check,
  Edit3,
  FileType2,
  Info,
  Plus,
  Power,
  Search,
  Stethoscope,
  X,
} from "lucide-react";
import { toPersianDigits } from "@/lib/jalali";
import {
  CenterRef,
  DoctorRef,
  MedicalDocumentReferences,
  RefItem,
  RefType,
} from "./types";

type CategoryKind = "type" | "bodyPart" | "doctor" | "center";

interface CategoryManagerProps {
  references: MedicalDocumentReferences;
  onUpdated: () => Promise<void>;
  onNotify: (msg: string, tone?: "success" | "error") => void;
}

const SUBTABS: Array<{
  kind: CategoryKind;
  label: string;
  singular: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { kind: "type", label: "انواع سند", singular: "نوع سند", icon: FileType2 },
  { kind: "bodyPart", label: "اندام‌ها و نواحی بدن", singular: "ناحیه بدن", icon: Activity },
  { kind: "doctor", label: "پزشکان", singular: "پزشک", icon: Stethoscope },
  { kind: "center", label: "مراکز درمانی", singular: "مرکز درمانی", icon: Building2 },
];

export default function CategoryManager({
  references,
  onUpdated,
  onNotify,
}: CategoryManagerProps) {
  const [activeKind, setActiveKind] = useState<CategoryKind>("type");
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(true);

  // Create form state
  const [newName, setNewName] = useState("");
  const [newExtra, setNewExtra] = useState(""); // specialty or city
  const [newRequiresBodyPart, setNewRequiresBodyPart] = useState(false);
  const [creating, setCreating] = useState(false);

  // Edit row state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editExtra, setEditExtra] = useState("");
  const [editRequiresBodyPart, setEditRequiresBodyPart] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  // Deactivate confirmation modal state
  const [confirmToggle, setConfirmToggle] = useState<{
    id: string;
    name: string;
    nextActive: boolean;
  } | null>(null);

  const currentMeta = SUBTABS.find((t) => t.kind === activeKind)!;

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list: Array<
      | (RefType & { kind: "type" })
      | (RefItem & { kind: "bodyPart" })
      | (DoctorRef & { kind: "doctor" })
      | (CenterRef & { kind: "center" })
    > =
      activeKind === "type"
        ? references.types.map((x) => ({ ...x, kind: "type" as const }))
        : activeKind === "bodyPart"
          ? references.bodyParts.map((x) => ({ ...x, kind: "bodyPart" as const }))
          : activeKind === "doctor"
            ? references.doctors.map((x) => ({ ...x, kind: "doctor" as const }))
            : references.centers.map((x) => ({ ...x, kind: "center" as const }));

    return list.filter((item) => {
      if (!showInactive && !item.isActive) return false;
      if (!q) return true;
      const extraText =
        item.kind === "doctor"
          ? item.specialty || ""
          : item.kind === "center"
            ? item.city || ""
            : "";
      return (
        item.name.toLowerCase().includes(q) || extraText.toLowerCase().includes(q)
      );
    });
  }, [activeKind, references, search, showInactive]);

  function resetCreateForm() {
    setNewName("");
    setNewExtra("");
    setNewRequiresBodyPart(false);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;

    setCreating(true);
    try {
      const payload: Record<string, unknown> = { kind: activeKind, name };
      if (activeKind === "type") payload.requiresBodyPart = newRequiresBodyPart;
      if (activeKind === "doctor" && newExtra.trim()) payload.specialty = newExtra.trim();
      if (activeKind === "center" && newExtra.trim()) payload.city = newExtra.trim();

      const res = await fetch("/api/medical-documents/references", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "ثبت مورد جدید با خطا مواجه شد.");
      }
      resetCreateForm();
      await onUpdated();
      onNotify(`${currentMeta.singular} جدید با موفقیت ثبت شد.`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در ثبت مورد جدید",
        "error"
      );
    } finally {
      setCreating(false);
    }
  }

  function startEdit(item: (typeof items)[number]) {
    setEditingId(item.id);
    setEditName(item.name);
    if (item.kind === "type") {
      setEditRequiresBodyPart(Boolean(item.requiresBodyPart));
      setEditExtra("");
    } else if (item.kind === "doctor") {
      setEditExtra(item.specialty || "");
    } else if (item.kind === "center") {
      setEditExtra(item.city || "");
    } else {
      setEditExtra("");
    }
  }

  async function handleSaveEdit(id: string) {
    const name = editName.trim();
    if (!name) return;

    setSavingId(id);
    try {
      const payload: Record<string, unknown> = {
        kind: activeKind,
        id,
        name,
      };
      if (activeKind === "type") payload.requiresBodyPart = editRequiresBodyPart;
      if (activeKind === "doctor") payload.specialty = editExtra.trim() || null;
      if (activeKind === "center") payload.city = editExtra.trim() || null;

      const res = await fetch("/api/medical-documents/references", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "ذخیره تغییرات با خطا مواجه شد.");
      }
      setEditingId(null);
      await onUpdated();
      onNotify("تغییرات با موفقیت ذخیره شد.", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در ذخیره تغییرات",
        "error"
      );
    } finally {
      setSavingId(null);
    }
  }

  async function executeToggleActive(id: string, nextActive: boolean) {
    setSavingId(id);
    try {
      const res = await fetch("/api/medical-documents/references", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: activeKind,
          id,
          isActive: nextActive,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "تغییر وضعیت با خطا مواجه شد.");
      }
      setConfirmToggle(null);
      await onUpdated();
      onNotify(
        nextActive ? "مورد انتخاب‌شده مجدداً فعال شد." : "مورد انتخاب‌شده غیرفعال شد.",
        "success"
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "خطا در تغییر وضعیت",
        "error"
      );
    } finally {
      setSavingId(null);
    }
  }

  const countByKind: Record<CategoryKind, number> = {
    type: references.types.length,
    bodyPart: references.bodyParts.length,
    doctor: references.doctors.length,
    center: references.centers.length,
  };

  return (
    <div className="space-y-5">
      {/* Info Banner */}
      <div className="flex items-start gap-3 rounded-2xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/80 dark:bg-sky-950/30 p-4 text-xs font-medium text-sky-900 dark:text-sky-200">
        <Info className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          در این بخش می‌توانید فهرست پایه انواع سند، اندام‌ها، پزشکان و مراکز درمانی را مدیریت کنید.
          غیرفعال کردن هر مورد تنها مانع انتخاب آن در اسناد جدید می‌شود و <strong>تمام اسناد ثبت‌شده پیشین بدون هیچ تغییری حفظ خواهند شد.</strong>
        </p>
      </div>

      {/* 4 Subtabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {SUBTABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeKind === tab.kind;
          return (
            <button
              key={tab.kind}
              type="button"
              onClick={() => {
                setActiveKind(tab.kind);
                setEditingId(null);
                setSearch("");
                resetCreateForm();
              }}
              className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border transition ${
                active
                  ? "bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600 shadow-sm"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-lg text-[11px] ${
                  active
                    ? "bg-white/20 text-white"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400"
                }`}
              >
                {toPersianDigits(countByKind[tab.kind])}
              </span>
            </button>
          );
        })}
      </div>

      {/* Add New Form Card */}
      <form
        onSubmit={handleCreate}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3"
      >
        <div className="text-xs font-black text-slate-800 dark:text-slate-100">
          افزودن {currentMeta.singular} جدید
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
          <div
            className={
              activeKind === "bodyPart" ? "sm:col-span-9" : "sm:col-span-5"
            }
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={
                activeKind === "type"
                  ? "مثلاً: سی‌تی اسکن، آزمایش خون، سونوگرافی..."
                  : activeKind === "bodyPart"
                    ? "مثلاً: زانوی راست، ریه، ستون فقرات..."
                    : activeKind === "doctor"
                      ? "نام و نام خانوادگی پزشک..."
                      : "نام بیمارستان، کلینیک یا آزمایشگاه..."
              }
              required
              className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {activeKind === "doctor" && (
            <div className="sm:col-span-4">
              <input
                type="text"
                value={newExtra}
                onChange={(e) => setNewExtra(e.target.value)}
                placeholder="تخصص (اختیاری، مثلاً: ارتوپدی)"
                className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {activeKind === "center" && (
            <div className="sm:col-span-4">
              <input
                type="text"
                value={newExtra}
                onChange={(e) => setNewExtra(e.target.value)}
                placeholder="شهر (اختیاری، مثلاً: تهران)"
                className="w-full min-h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {activeKind === "type" && (
            <div className="sm:col-span-4">
              <label className="min-h-11 flex items-center gap-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newRequiresBodyPart}
                  onChange={(e) => setNewRequiresBodyPart(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-600"
                />
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  مرتبط با اندام/ناحیه بدن
                </span>
              </label>
            </div>
          )}

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="w-full min-h-11 inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition shadow-sm"
            >
              <Plus className="w-4 h-4" />
              {creating ? "در حال ثبت..." : `افزودن ${currentMeta.singular}`}
            </button>
          </div>
        </div>
      </form>

      {/* Search & Filter Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`جستجو در ${currentMeta.label}...`}
            className="w-full min-h-11 pr-10 pl-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
        </div>
        <label className="min-h-11 inline-flex items-center gap-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
            className="w-4 h-4 accent-emerald-600"
          />
          نمایش موارد غیرفعال
        </label>
      </div>

      {/* Items List */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
        {items.length === 0 ? (
          <div className="p-8 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
            موردی برای نمایش یافت نشد.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((item) => {
              const isEditing = editingId === item.id;
              const isBusy = savingId === item.id;
              return (
                <div
                  key={item.id}
                  className={`p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                    !item.isActive
                      ? "bg-slate-50/70 dark:bg-slate-900/50 opacity-75"
                      : ""
                  }`}
                >
                  {isEditing ? (
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="sm:col-span-5 min-h-11 px-3 rounded-xl border border-emerald-500 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                      />
                      {item.kind === "doctor" && (
                        <input
                          type="text"
                          value={editExtra}
                          onChange={(e) => setEditExtra(e.target.value)}
                          placeholder="تخصص"
                          className="sm:col-span-4 min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      )}
                      {item.kind === "center" && (
                        <input
                          type="text"
                          value={editExtra}
                          onChange={(e) => setEditExtra(e.target.value)}
                          placeholder="شهر"
                          className="sm:col-span-4 min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      )}
                      {item.kind === "type" && (
                        <label className="sm:col-span-4 min-h-11 inline-flex items-center gap-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editRequiresBodyPart}
                            onChange={(e) => setEditRequiresBodyPart(e.target.checked)}
                            className="w-4 h-4 accent-emerald-600"
                          />
                          مرتبط با اندام
                        </label>
                      )}
                      <div className="sm:col-span-3 flex items-center gap-1.5 justify-end">
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(item.id)}
                          disabled={isBusy || !editName.trim()}
                          className="min-h-11 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Check className="w-4 h-4" />
                          ذخیره
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          aria-label="انصراف"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {item.name}
                        </span>
                        {item.kind === "doctor" && item.specialty && (
                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            {item.specialty}
                          </span>
                        )}
                        {item.kind === "center" && item.city && (
                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            {item.city}
                          </span>
                        )}
                        {item.kind === "type" && item.requiresBodyPart && (
                          <span className="px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-[11px] font-bold text-sky-700 dark:text-sky-300">
                            دارای اندام
                          </span>
                        )}
                        {!item.isActive && (
                          <span className="px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-[11px] font-bold text-rose-700 dark:text-rose-300">
                            غیرفعال
                          </span>
                        )}
                        {typeof item._count?.documents === "number" && (
                          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                            ({toPersianDigits(item._count.documents)} سند)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEdit(item)}
                          disabled={isBusy}
                          className="min-h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          ویرایش
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (item.isActive) {
                              setConfirmToggle({
                                id: item.id,
                                name: item.name,
                                nextActive: false,
                              });
                            } else {
                              executeToggleActive(item.id, true);
                            }
                          }}
                          disabled={isBusy}
                          className={`min-h-11 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition ${
                            item.isActive
                              ? "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50"
                              : "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          {item.isActive ? "غیرفعال‌سازی" : "فعال‌سازی"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Confirmation Modal for Deactivation */}
      {confirmToggle && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4">
            <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
              غیرفعال‌سازی «{confirmToggle.name}»
            </h3>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              آیا از غیرفعال کردن این مورد مطمئن هستید؟ این مورد دیگر در فرم ثبت اسناد جدید نمایش داده نخواهد شد، اما <strong>اسناد ثبت‌شده قبلی کاملاً دست‌نخورده و قابل مشاهده باقی می‌مانند</strong> و هر زمان می‌توانید دوباره آن را فعال کنید.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmToggle(null)}
                className="min-h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() =>
                  executeToggleActive(confirmToggle.id, confirmToggle.nextActive)
                }
                disabled={savingId === confirmToggle.id}
                className="min-h-11 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {savingId === confirmToggle.id ? "در حال انجام..." : "تأیید غیرفعال‌سازی"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
