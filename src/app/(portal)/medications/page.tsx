"use client";
import { usePortalRole } from "@/components/admin/PortalRole";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Pill, Plus, Search, AlertCircle, Check, X,
  Clock, Package, User, PlusCircle, MinusCircle, Edit3,
  Calendar, FileText, Ban, RotateCcw, Info, Sparkles, Stethoscope,
  CalendarClock, CheckCircle2, History, AlertTriangle, ShieldCheck, Utensils,
  ArrowLeft, ArrowUpDown, ShoppingCart
} from "lucide-react";
import { formatMedName } from "@/lib/medicationCode";
import {
  toPersianDigits, toEnglishDigits, formatJalaliDate, formatJalaliDateTime,
  formatJalaliFromNow, getJalaliToday
} from "@/lib/jalali";
import {
  formatBlockSummary,
  readMealTimingRules,
} from "@/lib/scheduleForm";
import JalaliDatePicker from "@/components/JalaliDatePicker";

interface MealSlotItem {
  id: string;
  name: string;
  labelFa: string;
  defaultTime: string;
  order: number;
  isActive: boolean;
}

const MEAL_RELATION_LABELS: Record<string, string> = {
  FASTING: "ناشتا (صبح زود)",
  BEFORE_MEAL: "قبل از غذا",
  WITH_MEAL: "همراه غذا",
  AFTER_MEAL: "بعد از غذا",
  BEDTIME: "قبل از خواب",
};

interface ScheduleItem {
  id: string;
  groupId?: string | null;
  title?: string;
  targetTime: string;
  category?: string;
  itemType?: string;
  intervalUnit: string;
  intervalValue: number;
  startDate?: string | null;
  endDate?: string | null;
  mealRelation?: string | null;
  requiresNote?: boolean;
  daysOfWeek?: string | null;
  rulesJson?: string | null;
  isActive?: boolean;
}

/** Trim whitespace and stray wrapping quotes from imported prescription notes. */
function cleanNoteText(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

interface PrescriptionItem {
  id: string;
  doctorName?: string | null;
  prescribedAt: string;
  notes?: string | null;
  isActive: boolean;
  endedAt?: string | null;
  endedReason?: string | null;
  createdBy?: string | null;
  schedules?: ScheduleItem[];
}

interface Medication {
  id: string;
  nameFa: string;
  nameEn?: string | null;
  dosage?: string | null;
  unit?: string | null;
  boxNumber?: string | null;
  instructions?: string | null;
  doctorName?: string | null;
  doctorOrderNotes?: string | null;
  stockCount: number;
  lowStockThreshold: number;
  timeConstraints?: string | null;
  isActive: boolean;
  discontinuedAt?: string | null;
  discontinuedReason?: string | null;
  discontinuedBy?: string | null;
  replacedById?: string | null;
  createdAt: string;
  schedules?: ScheduleItem[];
  prescriptions?: PrescriptionItem[];
  archivedPrescriptions?: PrescriptionItem[];
}

interface MedicationHistoryItem {
  id: string;
  medicationId?: string | null;
  medicationName: string;
  actionType: "CREATED" | "SCHEDULE_CHANGED" | "STOPPED" | "REACTIVATED" | "RESTOCKED" | "RESTOCK_CANCELLED" | "STOCK_ADJUSTED";
  description: string;
  reason?: string | null;
  doctorName?: string | null;
  performedBy?: string | null;
  detailsJson?: string | null;
  createdAt: string;
}

export default function AdminMedicationsPage() {
  const [medications, setMedications] = useState<Medication[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [history, setHistory] = useState<MedicationHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const userRole = usePortalRole();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"active" | "low_stock" | "discontinued" | "history" | "all">("all");
  const [historyActionFilter, setHistoryActionFilter] = useState<
    "ALL" | "CREATED" | "SCHEDULE_CHANGED" | "STOPPED" | "REACTIVATED" | "RESTOCKED" | "RESTOCK_CANCELLED" | "STOCK_ADJUSTED"
  >("ALL");
  const [historyMedFilter, setHistoryMedFilter] = useState<string>("ALL");
  const [historySortOrder, setHistorySortOrder] = useState<"desc" | "asc">("desc");
  const [detailsSortOrder, setDetailsSortOrder] = useState<"desc" | "asc">("desc");
  const [detailsHistoryFilter, setDetailsHistoryFilter] = useState<
    "ALL" | "CREATED" | "SCHEDULE_CHANGED" | "STOPPED" | "REACTIVATED" | "RESTOCKED" | "RESTOCK_CANCELLED" | "STOCK_ADJUSTED"
  >("ALL");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMed, setEditingMed] = useState<Medication | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Stop Medication Modal State
  const [isStopModalOpen, setIsStopModalOpen] = useState(false);
  const [stoppingMed, setStoppingMed] = useState<Medication | null>(null);
  const [stopReason, setStopReason] = useState("");
  const [stopDoctorName, setStopDoctorName] = useState("");
  const [stopNotes, setStopNotes] = useState("");
  const [stopDate, setStopDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [stopSubmitting, setStopSubmitting] = useState(false);

  // Reactivate Medication Modal State (P2)
  const [isReactivateModalOpen, setIsReactivateModalOpen] = useState(false);
  const [reactivatingMed, setReactivatingMed] = useState<Medication | null>(null);
  const [reactivateReason, setReactivateReason] = useState("");
  const [reactivateNotes, setReactivateNotes] = useState("");
  const [reactivateDate, setReactivateDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [reactivateSubmitting, setReactivateSubmitting] = useState(false);

  // Restock / Purchase & Inventory Adjustment Modal State
  const [isRestockModalOpen, setIsRestockModalOpen] = useState(false);
  const [restockMed, setRestockMed] = useState<Medication | null>(null);
  const [restockMode, setRestockMode] = useState<"RESTOCKED" | "STOCK_ADJUSTED">("RESTOCKED");
  const [restockAmount, setRestockAmount] = useState<string>("");
  const [restockDate, setRestockDate] = useState<string>("");
  const [restockDoctor, setRestockDoctor] = useState<string>("");
  const [restockPharmacy, setRestockPharmacy] = useState<string>("");
  const [restockNotes, setRestockNotes] = useState<string>("");
  const [restockSubmitting, setRestockSubmitting] = useState(false);

  function openRestockModal(med: Medication) {
    setRestockMed(med);
    setRestockMode(med.isActive ? "RESTOCKED" : "STOCK_ADJUSTED");
    setRestockAmount("");
    setRestockDate(getJalaliToday());
    setRestockDoctor("");
    setRestockPharmacy("");
    setRestockNotes("");
    setIsRestockModalOpen(true);
  }

  async function handleRestockSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!restockMed) return;
    const amount = parseInt(restockAmount, 10);
    if (isNaN(amount) || amount === 0) {
      alert("لطفاً تعداد صحیح و غیرصفر وارد کنید");
      return;
    }
    if (restockMode === "RESTOCKED" && amount <= 0) {
      alert("برای ثبت خرید، تعداد باید عدد صحیح مثبت باشد");
      return;
    }

    try {
      setRestockSubmitting(true);
      const res = await fetch("/api/admin/medications", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: restockMed.id,
          stockDelta: amount,
          actionType: restockMode,
          restockDetails: {
            date: restockDate || getJalaliToday(),
            doctorName: restockDoctor.trim(),
            pharmacy: restockPharmacy.trim(),
            notes: restockNotes.trim(),
            amount,
          },
        }),
      });

      if (res.ok) {
        const result = await res.json().catch(() => ({}));
        const nextStock =
          typeof result?.medication?.stockCount === "number"
            ? result.medication.stockCount
            : restockMed.stockCount + amount;
        setMedications((prev) =>
          prev.map((m) =>
            m.id === restockMed.id ? { ...m, stockCount: nextStock } : m
          )
        );
        if (restockMode === "STOCK_ADJUSTED") {
          showToast(
            `اصلاح موجودی «${restockMed.nameFa}» ثبت شد (${amount > 0 ? "+" : ""}${toPersianDigits(amount)} عدد)`
          );
        } else {
          showToast(`موجودی «${restockMed.nameFa}» با موفقیت ${toPersianDigits(amount)} عدد افزایش یافت`);
        }
        setIsRestockModalOpen(false);
        setRestockMed(null);
        fetchMeds();
      } else {
        const data = await res.json();
        alert(data.error || "خطا در ثبت تغییر موجودی");
      }
    } catch (err) {
      console.error("Restock error:", err);
      alert("خطا در ارتباط با سرور");
    } finally {
      setRestockSubmitting(false);
    }
  }

  // Form 1: Register New Medication (ثبت داروی جدید)
  const [formNameFa, setFormNameFa] = useState("");
  const [formBoxNumber, setFormBoxNumber] = useState("");
  const [formLowStockThreshold, setFormLowStockThreshold] = useState("15");
  const [formDrugInteractions, setFormDrugInteractions] = useState(""); // تداخل دارویی
  const [formSpecificNotes, setFormSpecificNotes] = useState(""); // توضیحات اختصاصی دارو

  // Read-only Medication Details Modal («اطلاعات بیشتر»)
  const [detailsMed, setDetailsMed] = useState<Medication | null>(null);

  // Meal reference slots state
  const [mealSlots, setMealSlots] = useState<MealSlotItem[]>([]);

  function showToast(msg: string) {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  }

  const fetchMealSlots = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/meal-slots");
      if (res.ok) {
        const data = await res.json();
        setMealSlots(data.slots || []);
      }
    } catch (err) {
      console.error("Failed to load meal slots:", err);
    }
  }, []);

  async function loadMoreHistory() {
    if (!historyCursor || loadingHistory) return;
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/admin/medications?historyCursor=${encodeURIComponent(historyCursor)}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setHistory(items => items.at(-1)?.id === historyCursor ? [...items, ...data.history] : items);
      setHistoryCursor(cursor => cursor === historyCursor ? data.historyCursor : cursor);
    } catch {
      alert("دریافت ادامه تاریخچه ناموفق بود.");
    } finally {
      setLoadingHistory(false);
    }
  }

  const moreHistory = historyCursor && (
    <button type="button" className="text-sm p-3 text-care-700 dark:text-emerald-300" disabled={loadingHistory} onClick={loadMoreHistory}>
      {loadingHistory ? "در حال دریافت…" : "نمایش سوابق قدیمی‌تر (فیلترها روی سوابق دریافت‌شده اعمال می‌شوند)"}
    </button>
  );

  const fetchMeds = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/medications");
      if (res.ok) {
        const data = await res.json();
        setMedications(data.medications || []);
        setHistory(data.history || []);
        setHistoryCursor(data.historyCursor ?? null);
      }
    } catch (err) {
      console.error("Failed to load medications:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("care-meals");
    channel.onmessage = () => { void fetchMealSlots(); void fetchMeds(); };
    return () => channel.close();
  }, [fetchMealSlots, fetchMeds]);

  useEffect(() => {

    fetchMeds();
    fetchMealSlots();
  }, [fetchMeds, fetchMealSlots]);

  // Modal a11y: Escape to close + body scroll lock (presentation only)
  const anyModalOpen =
    isModalOpen ||
    isStopModalOpen ||
    isRestockModalOpen ||
    Boolean(detailsMed) ||
    isReactivateModalOpen;

  useEffect(() => {
    if (!anyModalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (isRestockModalOpen) {
        setIsRestockModalOpen(false);
        setRestockMed(null);
      } else if (detailsMed) {
        setDetailsMed(null);
      } else if (isReactivateModalOpen) {
        setIsReactivateModalOpen(false);
        setReactivatingMed(null);
      } else if (isStopModalOpen) {
        setIsStopModalOpen(false);
      } else if (isModalOpen) {
        setIsModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [
    anyModalOpen,
    isRestockModalOpen,
    detailsMed,
    isReactivateModalOpen,
    isStopModalOpen,
    isModalOpen,
  ]);

  function openCreateModal() {
    setEditingMed(null);
    setFormNameFa("");
    setFormBoxNumber("");
    setFormLowStockThreshold("15");
    setFormDrugInteractions("");
    setFormSpecificNotes("");
    setIsModalOpen(true);
  }

  function openEditModal(med: Medication) {
    setEditingMed(med);
    setFormNameFa(med.nameFa);
    setFormBoxNumber(med.boxNumber || "");
    setFormLowStockThreshold((med.lowStockThreshold ?? 15).toString());
    setFormDrugInteractions(med.timeConstraints || "");
    setFormSpecificNotes(med.doctorOrderNotes || "");
    setIsModalOpen(true);
  }

  function openStopModal(med: Medication) {
    setStoppingMed(med);
    setStopReason("");
    // Leave empty so the admin explicitly enters the doctor ordering the stop
    // rather than accidentally recording the prescribing doctor.
    setStopDoctorName("");
    setStopNotes("");
    setStopDate(new Date().toISOString().split("T")[0]);
    setIsStopModalOpen(true);
  }

  async function handleConfirmStop() {
    if (!stoppingMed) return;
    if (!stopReason.trim()) {
      alert("لطفاً علت توقف مصرف دارو را بنویسید یا یکی از گزینه‌ها را انتخاب کنید.");
      return;
    }
    if (!stopDoctorName.trim()) {
      alert("لطفاً نام پزشک دستوردهنده توقف دارو را وارد کنید.");
      return;
    }
    setStopSubmitting(true);
    try {
      const res = await fetch("/api/admin/medications/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: stoppingMed.id,
          reason: stopReason.trim(),
          doctorName: stopDoctorName.trim() || null,
          notes: stopNotes.trim() || null,
          date: stopDate,
        }),
      });

      if (res.ok) {
        showToast(`مصرف داروی ${stoppingMed.nameFa} با موفقیت متوقف شد.`);
        setIsStopModalOpen(false);
        setStoppingMed(null);
        fetchMeds();
      } else {
        const data = await res.json();
        alert(data.error || "خطا در توقف مصرف دارو");
      }
    } catch (err) {
      console.error("Stop error:", err);
      alert("خطای غیرمنتظره در توقف دارو");
    } finally {
      setStopSubmitting(false);
    }
  }

  function openReactivateModal(med: Medication) {
    setReactivatingMed(med);
    setReactivateReason("");
    setReactivateNotes("");
    setReactivateDate(new Date().toISOString().split("T")[0]);
    setIsReactivateModalOpen(true);
  }

  async function handleConfirmReactivate() {
    if (!reactivatingMed) return;
    setReactivateSubmitting(true);
    try {
      const res = await fetch("/api/admin/medications/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: reactivatingMed.id,
          reason: reactivateReason.trim() || null,
          notes: reactivateNotes.trim() || null,
          date: reactivateDate,
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.ok) {
        showToast(`داروی ${reactivatingMed.nameFa} فعال شد. برای مصرف، نسخه جدید ثبت کنید.`);
        setIsReactivateModalOpen(false);
        setReactivatingMed(null);
        fetchMeds();
        if (data?.warning) {
          // The API successfully reactivated the medication but found an active
          // replacement; keep the clinical warning visible after the toast.
          setTimeout(() => alert(data.warning), 150);
        }
      } else {
        alert(data?.error || "خطا در فعال‌سازی مجدد دارو");
      }
    } catch (err) {
      console.error("Reactivate error:", err);
      alert("خطای غیرمنتظره در فعال‌سازی مجدد دارو");
    } finally {
      setReactivateSubmitting(false);
    }
  }

  // Save Form 1: ثبت داروی جدید (یا ویرایش مشخصات ثابت)
  async function handleSaveMed() {
    if (!formNameFa.trim()) {
      alert("لطفاً نام دارو را وارد کنید.");
      return;
    }

    const threshold = Number(formLowStockThreshold);
    if (!formLowStockThreshold.trim() || !Number.isInteger(threshold) || threshold < 0 || threshold > 2147483647) {
      alert("آستانه باید عدد صحیح صفر یا بیشتر باشد.");
      return;
    }
    setSubmitting(true);
    try {
      if (editingMed) {
        const payload: any = {
          id: editingMed.id,
          nameFa: formNameFa.trim(),
          lowStockThreshold: threshold,
          timeConstraints: formDrugInteractions.trim() || null,
          doctorOrderNotes: formSpecificNotes.trim() || null,
        };

        const res = await fetch("/api/admin/medications", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          showToast("مشخصات دارو با موفقیت به‌روزرسانی شد.");
          setIsModalOpen(false);
          fetchMeds();
        } else {
          const d = await res.json();
          alert(d.error || "خطا در ویرایش دارو");
        }
      } else {
        const payload: any = {
          nameFa: formNameFa.trim(),
          lowStockThreshold: threshold,
          timeConstraints: formDrugInteractions.trim() || null,
          doctorOrderNotes: formSpecificNotes.trim() || null,
        };

        const res = await fetch("/api/admin/medications", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          showToast("داروی جدید با موفقیت به سیستم معرفی شد.");
          setIsModalOpen(false);
          fetchMeds();
        } else {
          const d = await res.json();
          alert(d.error || "خطا در ثبت دارو");
        }
      }
    } catch (err) {
      console.error("Save medication error:", err);
      showToast("خطا در ذخیره دارو");
    } finally {
      setSubmitting(false);
    }
  }

  // Unique doctor names seen across prescriptions/meds/history for quick-pick in Stop modal
  const knownDoctors = Array.from(
    new Set(
      [
        ...medications.flatMap((m) => [
          m.doctorName || "",
          m.discontinuedBy || "",
          ...(m.prescriptions || []).map((p) => p.doctorName || ""),
        ]),
        ...history.map((h) => h.doctorName || ""),
      ]
        .map((d) => d.trim())
        .filter((d) => Boolean(d) && d !== "سرپرست پرونده" && d !== "پزشک معالج")
    )
  ).slice(0, 8);

  // Filter based on active tabs & search
  const filteredMeds = medications
    .filter((m) => {
      if (activeTab === "active" && !m.isActive) return false;
      if (activeTab === "low_stock" && !(m.isActive && m.stockCount <= m.lowStockThreshold)) return false;
      if (activeTab === "discontinued" && m.isActive) return false;

      if (!searchQuery.trim()) return true;
      const qRaw = searchQuery.toLowerCase().trim();
      const qFa = toPersianDigits(qRaw);
      const qEn = toEnglishDigits(qRaw);

      const boxFa = m.boxNumber ? toPersianDigits(m.boxNumber) : "";
      const boxEn = m.boxNumber ? toEnglishDigits(m.boxNumber) : "";
      const activeRxNotes = m.prescriptions?.find((p) => p.isActive)?.notes || "";

      return (
        m.nameFa.toLowerCase().includes(qRaw) ||
        Boolean(m.nameEn && m.nameEn.toLowerCase().includes(qRaw)) ||
        Boolean(m.dosage && m.dosage.toLowerCase().includes(qRaw)) ||
        Boolean(m.boxNumber && (m.boxNumber.includes(qRaw) || boxFa.includes(qFa) || boxEn.includes(qEn))) ||
        Boolean(m.doctorName && m.doctorName.toLowerCase().includes(qRaw)) ||
        Boolean(m.instructions && m.instructions.toLowerCase().includes(qRaw)) ||
        Boolean(activeRxNotes && activeRxNotes.toLowerCase().includes(qRaw)) ||
        Boolean(m.discontinuedReason && m.discontinuedReason.toLowerCase().includes(qRaw))
      );
    })
    .sort((a, b) => {
      if (activeTab === "low_stock") {
        return a.stockCount - b.stockCount;
      }
      return 0;
    });

  const filteredHistory = history
    .filter((h) => {
      if (historyActionFilter !== "ALL" && h.actionType !== historyActionFilter) return false;
      if (historyMedFilter !== "ALL" && h.medicationId !== historyMedFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        h.medicationName.toLowerCase().includes(q) ||
        h.description.toLowerCase().includes(q) ||
        (h.doctorName && h.doctorName.toLowerCase().includes(q)) ||
        (h.performedBy && h.performedBy.toLowerCase().includes(q)) ||
        (h.reason && h.reason.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => {
      const ta = new Date(a.createdAt).getTime();
      const tb = new Date(b.createdAt).getTime();
      return historySortOrder === "desc" ? tb - ta : ta - tb;
    });

  const lowStockCount = medications.filter((m) => m.isActive && m.stockCount <= m.lowStockThreshold).length;
  const activeCount = medications.filter((m) => m.isActive).length;
  const discontinuedCount = medications.filter((m) => !m.isActive).length;
  const historyCount = history.length;

  // Active meds eligible to be discontinued in create modal
  const eligibleActiveMeds = medications.filter((m) => m.isActive && (!editingMed || m.id !== editingMed.id));

  // Replacement medication referenced by the stopped medication being reactivated
  const reactivatingReplacement = reactivatingMed?.replacedById
    ? medications.find((m) => m.id === reactivatingMed.replacedById) || null
    : null;

  return (
    <div className="min-w-0 w-full space-y-4">
      {/* Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] sm:max-w-md px-5 py-3 rounded-2xl bg-emerald-900/90 backdrop-blur-md text-white font-bold text-sm shadow-2xl flex items-start sm:items-center gap-2 border border-emerald-500/40 animate-bounce"
        >
          <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          <span className="min-w-0 break-words">{toastMessage}</span>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div>
          <h1 className="text-lg sm:text-[21px] font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <div className="p-2 rounded-xl bg-care-50 dark:bg-emerald-950/40 text-care-700 dark:text-emerald-400">
              <Pill className="w-5 h-5" />
            </div>
            <span>لیست داروها و تاریخچه</span>
          </h1>
          <p className="text-xs sm:text-[13px] font-medium text-slate-500 dark:text-slate-400 mt-1">
            کد یکتا، ثبت نسخه و زمان‌بندی (فعالیت دارو)، شارژ موجودی و گزارش تفصیلی تغییرات
          </p>
        </div>

        {userRole === "ADMIN" ? (
          <button
            onClick={openCreateModal}
            className="px-5 py-2.5 rounded-2xl bg-care-600 hover:bg-care-700 text-white font-black text-xs shadow-lg shadow-care-600/30 flex items-center gap-2 transition active:scale-95 self-start sm:self-center"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>ثبت داروی جدید</span>
          </button>
        ) : (
          <div className="bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/80 rounded-2xl p-2.5 px-3.5 text-xs font-bold text-sky-800 dark:text-sky-300 flex items-center gap-2">
            <Info className="w-4 h-4 flex-shrink-0 text-sky-600 dark:text-sky-400" />
            <span>{userRole === "VIEWER" ? "حالت مشاهده‌کننده: دسترسی صرفاً خواندنی به پرونده دارویی" : "حالت مشاهده پرستار: بررسی پروتکل دارویی بیمار"}</span>
          </div>
        )}
      </div>

      {/* Low Stock Warning Banner (clickable to jump straight to low-stock list) */}
      {lowStockCount > 0 && (
        <div className="p-4 rounded-3xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
            <span className="text-xs font-black">
              هشدار کسری: {toPersianDigits(lowStockCount)} قلم داروی فعال به حداقل موجودی رسیده‌اند و در لیست خرید قرار دارند.
            </span>
          </div>
          {activeTab !== "low_stock" && (
            <button
              type="button"
              onClick={() => setActiveTab("low_stock")}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black flex items-center gap-1.5 transition active:scale-95 shadow-xs"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>مشاهده لیست کمبود موجودی</span>
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Navigation Tabs & Search */}
      <div className="flex flex-col sm:flex-row items-center gap-3">
        {/* Tabs */}
        <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-2xl border border-slate-200 dark:border-slate-800 w-full sm:w-auto min-w-0 max-w-full overflow-x-auto">
          <button
            onClick={() => setActiveTab("active")}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 whitespace-nowrap ${
              activeTab === "active"
                ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>داروهای فعال</span>
            <span className="px-1.5 py-0.2 rounded-md bg-white/20 text-[10px] font-mono">
              {toPersianDigits(activeCount)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("low_stock")}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 whitespace-nowrap ${
              activeTab === "low_stock"
                ? "bg-amber-600 text-white shadow-xs"
                : lowStockCount > 0
                ? "text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/50"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            <span>کمبود موجودی</span>
            <span
              className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono font-black ${
                activeTab === "low_stock"
                  ? "bg-white/20 text-white"
                  : lowStockCount > 0
                  ? "bg-amber-500 text-white"
                  : "bg-slate-100 dark:bg-slate-800 text-slate-500"
              }`}
            >
              {toPersianDigits(lowStockCount)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("discontinued")}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 whitespace-nowrap ${
              activeTab === "discontinued"
                ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <Ban className="w-3.5 h-3.5" />
            <span>سوابق توقف</span>
            <span className="px-1.5 py-0.2 rounded-md bg-white/20 text-[10px] font-mono">
              {toPersianDigits(discontinuedCount)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("history")}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 whitespace-nowrap ${
              activeTab === "history"
                ? "bg-care-700 dark:bg-emerald-800 text-white shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>گزارش تفصیلی تغییرات</span>
            <span className="px-1.5 py-0.2 rounded-md bg-white/20 text-[10px] font-mono">
              {toPersianDigits(historyCount)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("all")}
            className={`shrink-0 px-3 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
              activeTab === "all"
                ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            همه ({toPersianDigits(medications.length)})
          </button>
        </div>

        {/* Search Input */}
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeTab === "history"
                ? "جستجو در متن گزارش، نام دارو، پزشک یا علت..."
                : "جستجوی نام دارو، کد دارو (مثلاً ۱ یا ۸)، نام پزشک یا علت توقف..."
            }
            className="w-full pl-4 pr-10 py-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-care-500 shadow-xs"
          />
        </div>
      </div>

      {/* VIEW 1: Detailed History Narrative Feed */}
      {activeTab === "history" ? (
        <div className="space-y-3">
          {/* History Filter & Sort Toolbar */}
          <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                {([
                  { id: "ALL", label: "همه رویدادها" },
                  { id: "SCHEDULE_CHANGED", label: "نسخه و زمان‌بندی" },
                  { id: "STOPPED", label: "توقف مصرف" },
                  { id: "REACTIVATED", label: "فعال‌سازی مجدد" },
                  { id: "RESTOCKED", label: "خرید و شارژ" },
                  { id: "STOCK_ADJUSTED", label: "اصلاح موجودی" },
                  { id: "RESTOCK_CANCELLED", label: "خرید لغوشده" },
                  { id: "CREATED", label: "افزودن دارو" },
                ] as const).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHistoryActionFilter(f.id)}
                    className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition border ${
                      historyActionFilter === f.id
                        ? "bg-care-700 text-white border-care-700 shadow-xs"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={historyMedFilter}
                  onChange={(e) => setHistoryMedFilter(e.target.value)}
                  aria-label="فیلتر بر اساس دارو"
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-200 outline-none focus:border-care-500"
                >
                  <option value="ALL">همه داروها</option>
                  {medications.map((m) => (
                    <option key={m.id} value={m.id}>
                      {formatMedName(m)}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setHistorySortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-care-600 dark:text-emerald-400" />
                  <span>{historySortOrder === "desc" ? "جدیدترین اول" : "قدیمی‌ترین اول"}</span>
                </button>
              </div>
            </div>
          </div>

          {moreHistory}
          {filteredHistory.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <History className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="font-bold text-sm text-slate-700 dark:text-slate-300">
                هیچ گزارشی در تاریخچه تغییرات داروها یافت نشد.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistory.map((item) => {
                let badgeColor = "bg-slate-100 text-slate-800 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700";
                let badgeLabel = "تغییر وضعیت";
                let IconComponent = Clock;

                if (item.actionType === "CREATED") {
                  badgeColor = "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800";
                  badgeLabel = "افزودن دارو";
                  IconComponent = PlusCircle;
                } else if (item.actionType === "SCHEDULE_CHANGED") {
                  badgeColor = "bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800";
                  badgeLabel = "تغییر زمان‌بندی";
                  IconComponent = CalendarClock;
                } else if (item.actionType === "STOPPED") {
                  badgeColor = "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800";
                  badgeLabel = "توقف مصرف";
                  IconComponent = Ban;
                } else if (item.actionType === "REACTIVATED") {
                  badgeColor = "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800";
                  badgeLabel = "فعال‌سازی مجدد";
                  IconComponent = RotateCcw;
                } else if (item.actionType === "STOCK_ADJUSTED") {
                  badgeColor = "bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800";
                  badgeLabel = "اصلاح موجودی";
                  IconComponent = Package;
                } else if (item.actionType === "RESTOCK_CANCELLED") {
                  badgeLabel = "خرید لغوشده";
                  IconComponent = RotateCcw;
                } else if (item.actionType === "RESTOCKED") {
                  badgeColor = "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800";
                  badgeLabel = "خرید و شارژ موجودی";
                  IconComponent = Package;
                }

                return (
                  <div
                    key={item.id}
                    className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-2.5 transition hover:border-slate-300 dark:hover:border-slate-700"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className={`px-2.5 py-1 rounded-xl text-xs font-black border flex items-center gap-1.5 ${badgeColor}`}>
                          <IconComponent className="w-3.5 h-3.5" />
                          <span>{badgeLabel}</span>
                        </span>
                        <span className="font-bold text-xs text-slate-500 dark:text-slate-400">
                          {item.medicationName}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        <span>{formatJalaliDateTime(item.createdAt)}</span>
                        <span className="text-slate-300 dark:text-slate-700">|</span>
                        <span>{formatJalaliFromNow(item.createdAt)}</span>
                      </div>
                    </div>

                    {/* Exact Persian Narrative */}
                    <p className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-relaxed bg-slate-50/70 dark:bg-slate-800/50 p-3 rounded-2xl border border-slate-100 dark:border-slate-800">
                      {item.description}
                    </p>

                    {/* Extra metadata chips */}
                    <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap pt-0.5">
                      {item.doctorName && (
                        <div className="flex items-center gap-1">
                          <User className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>پزشک: {item.doctorName}</span>
                        </div>
                      )}
                      {item.performedBy && (
                        <div className="flex items-center gap-1">
                          <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          <span>ثبت‌کننده: {item.performedBy}</span>
                        </div>
                      )}
                      {item.reason && item.actionType === "STOPPED" && (
                        <div className="flex items-center gap-1 text-rose-700 dark:text-rose-400">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>علت توقف: {item.reason}</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* VIEW 2: Medication Cards Grid */
        <div className="space-y-4">
          {activeTab === "low_stock" && (
            <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-950 dark:text-amber-200">
                <ShoppingCart className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  لیست داروهای فعال با موجودی برابر یا کمتر از آستانه هشدار (مرتب‌شده از کمترین موجودی). این داروها به‌صورت خودکار به‌عنوان تسک بدون زمان خرید در کارتابل پرستار نیز نمایش داده می‌شوند.
                </span>
              </div>
            </div>
          )}
          {filteredMeds.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <Pill className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="font-bold text-sm text-slate-700 dark:text-slate-300">
                {activeTab === "low_stock"
                  ? "همه داروهای فعال موجودی کافی دارند و کمبودی ثبت نشده است."
                  : "هیچ دارویی در این دسته یافت نشد."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredMeds.map((med) => {
                const isLowStock = med.isActive && med.stockCount <= med.lowStockThreshold;
                const isDiscontinued = !med.isActive;
                const activePrescription = med.prescriptions?.[0] || null;
                const activeSchedules = (med.schedules || []).filter((sc) => sc.isActive !== false);
                const compactTimes = activeSchedules
                  .map((sc) => {
                    const mealRules = readMealTimingRules(sc.rulesJson);
                    return mealRules?.label
                      ? toPersianDigits(mealRules.label)
                      : toPersianDigits(sc.targetTime);
                  })
                  .slice(0, 4);

                return (
                  <div
                    key={med.id}
                    className={`p-5 rounded-3xl bg-white dark:bg-slate-900 border-2 transition shadow-xs flex flex-col justify-between ${
                      isDiscontinued
                        ? "border-rose-200 dark:border-rose-950/60 bg-rose-50/20 dark:bg-rose-950/10 opacity-75"
                        : isLowStock
                        ? "border-amber-300 dark:border-amber-800 bg-amber-50/20 dark:bg-amber-950/20"
                        : "border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                    }`}
                  >
                    <div>
                      {/* Card Top: Code + Name + Action buttons */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          {med.boxNumber && (
                            <span className="px-2.5 py-1 rounded-xl bg-slate-900 dark:bg-slate-800 text-white font-black text-xs font-mono shadow-xs">
                              کد {toPersianDigits(med.boxNumber)}
                            </span>
                          )}
                          <h2 className="text-sm font-black text-slate-900 dark:text-slate-100">
                            {med.nameFa}
                            {med.dosage ? (
                              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 mr-1.5">
                                {med.dosage}
                              </span>
                            ) : null}
                          </h2>
                          {isDiscontinued && (
                            <span className="px-2 py-0.5 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 text-xs font-black">
                              متوقف‌شده
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          <button
                            type="button"
                            onClick={() => setDetailsMed(med)}
                            className="min-h-10 px-2.5 py-1 rounded-xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 text-indigo-800 dark:text-indigo-300 text-[11px] font-bold flex items-center gap-1 transition active:scale-95"
                            title="مشاهده وضعیت نسخه فعال و تاریخچه نسخه‌های دارو"
                          >
                            <Info className="w-3.5 h-3.5" />
                            <span>اطلاعات بیشتر</span>
                          </button>

                          {userRole === "ADMIN" && (
                            <>
                              {!med.isActive && (
                                <button
                                  onClick={() => openReactivateModal(med)}
                                  aria-label={`فعال‌سازی مجدد ${med.nameFa}`}
                                  className="min-h-10 min-w-10 px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300 text-xs font-bold flex items-center justify-center gap-1 transition active:scale-95"
                                  title="فعال‌سازی مجدد این دارو"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>فعال‌سازی مجدد</span>
                                </button>
                              )}
                              {med.isActive && (
                                <button
                                  onClick={() => openStopModal(med)}
                                  aria-label={`توقف مصرف ${med.nameFa}`}
                                  className="min-h-10 min-w-10 px-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center justify-center gap-1 transition active:scale-95"
                                  title="توقف مصرف این دارو"
                                >
                                  <Ban className="w-3.5 h-3.5" />
                                  <span>توقف</span>
                                </button>
                              )}
                              <button
                                onClick={() => openEditModal(med)}
                                aria-label={`ویرایش مشخصات ${med.nameFa}`}
                                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition"
                                title="ویرایش مشخصات ثابت دارو"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Fixed specific notes (توضیحات اختصاصی دارو) */}
                      {med.doctorOrderNotes && (
                        <div className="mt-2.5 p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
                          <span className="font-black block text-[11px] mb-0.5 text-slate-900 dark:text-slate-100">توضیحات اختصاصی دارو:</span>
                          <p className="leading-relaxed">{med.doctorOrderNotes}</p>
                        </div>
                      )}

                      {/* Active prescription instructions / usage notes (توضیحات نسخه / نحوه مصرف) */}
                      {(() => {
                        const rxNotes = cleanNoteText(activePrescription?.notes || med.instructions);
                        if (!rxNotes) return null;
                        return (
                          <div className="mt-2.5 p-2.5 rounded-2xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-900/50 text-xs text-sky-950 dark:text-sky-100">
                            <span className="font-black flex items-center gap-1 text-[11px] mb-0.5 text-sky-900 dark:text-sky-300">
                              <FileText className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span>توضیحات نسخه / نحوه مصرف:</span>
                            </span>
                            <p className="font-semibold leading-relaxed whitespace-pre-line">{rxNotes}</p>
                          </div>
                        );
                      })()}

                      {/* Discontinuation Record details */}
                      {isDiscontinued && (
                        <div className="mt-3 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-950 dark:text-rose-200 space-y-1">
                          <div className="flex items-center gap-1 font-black text-rose-800 dark:text-rose-400 text-[11px]">
                            <Ban className="w-3.5 h-3.5" />
                            <span>علت توقف مصرف:</span>
                          </div>
                          <p className="font-semibold leading-relaxed">
                            {med.discontinuedReason || "طبق دستور پزشک متوقف شد."}
                          </p>
                          <div className="pt-1 text-xs text-rose-700 dark:text-rose-400 flex items-center justify-between flex-wrap gap-1">
                            <span>دستوردهنده: {med.discontinuedBy || "پزشک معالج"}</span>
                            {med.discontinuedAt && (
                              <span>تاریخ قطع: {formatJalaliDate(med.discontinuedAt)}</span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Compact Metadata: Time Constraints + One-line Active Prescription Summary */}
                      <div className="mt-2.5 space-y-1.5">
                        {med.timeConstraints && (
                          <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs font-bold">
                            <Clock className="w-3 h-3 text-amber-600 dark:text-amber-400 flex-shrink-0" />
                            <span>تداخل دارویی: {med.timeConstraints}</span>
                          </div>
                        )}

                        {activePrescription || activeSchedules.length > 0 ? (
                          <div className="flex items-center gap-1.5 flex-wrap px-2.5 py-1.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/40 text-xs text-emerald-900 dark:text-emerald-200">
                            <CalendarClock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                            <span className="font-black">
                              {activePrescription && !activePrescription.isActive ? "نسخه غیرفعال" : "نسخه فعال: "+toPersianDigits(activeSchedules.length)+" نوبت"}
                            </span>
                            {compactTimes.length > 0 && (
                              <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 truncate">
                                — {compactTimes.join("، ")}
                                {activeSchedules.length > 4 ? " ..." : ""}
                              </span>
                            )}
                            {activePrescription?.doctorName && (
                              <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">
                                • {activePrescription.doctorName}
                              </span>
                            )}
                          </div>
                        ) : !isDiscontinued ? (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[11px] font-bold">
                            <CalendarClock className="w-3.5 h-3.5" />
                            <span>بدون نسخه فعال</span>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {/* Card Footer: Stock Inventory Controls */}
                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <Package className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                        <span className="text-xs font-bold text-slate-600 dark:text-slate-400">موجودی در منزل:</span>
                        <span
                          className={`font-mono text-sm font-black ${
                            isLowStock ? "text-amber-700 dark:text-amber-400 font-bold" : "text-slate-900 dark:text-slate-100"
                          }`}
                        >
                          {toPersianDigits(med.stockCount)} {med.unit || "عدد"}
                        </span>
                        <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500">
                          (آستانه: {toPersianDigits(med.lowStockThreshold)})
                        </span>
                        {isLowStock && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 text-xs font-bold">
                            رو به اتمام
                          </span>
                        )}
                      </div>

                      {/* Add Stock Button for ADMIN (replaces manual +/- buttons) */}
                      {userRole === "ADMIN" && (
                        <button
                          type="button"
                          onClick={() => openRestockModal(med)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 font-bold text-xs flex items-center gap-1.5 transition active:scale-95 shadow-2xs"
                          title="ثبت خرید و افزایش موجودی در منزل"
                        >
                          <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 stroke-[3]" />
                          <span>افزودن موجودی</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Restock / Medicine Purchase Modal */}
      {isRestockModalOpen && restockMed && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
          onClick={() => {
            setIsRestockModalOpen(false);
            setRestockMed(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="restock-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 w-full max-w-md max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-emerald-50/70 dark:bg-emerald-950/40 flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300">
                  <Package className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="restock-modal-title" className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100">
                    {restockMode === "STOCK_ADJUSTED" ? "اصلاح موجودی دارو" : "افزودن موجودی (فرم خرید دارو)"}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {formatMedName(restockMed)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsRestockModalOpen(false);
                  setRestockMed(null);
                }}
                aria-label="بستن پنجره مدیریت موجودی"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-2 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleRestockSubmit} className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* Action Mode Switch: RESTOCKED vs STOCK_ADJUSTED */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!restockMed.isActive}
                  onClick={() => setRestockMode("RESTOCKED")}
                  className={`px-3 py-2 rounded-xl text-xs font-black border transition ${
                    restockMode === "RESTOCKED"
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  خرید و شارژ
                </button>
                <button
                  type="button"
                  onClick={() => setRestockMode("STOCK_ADJUSTED")}
                  className={`px-3 py-2 rounded-xl text-xs font-black border transition ${
                    restockMode === "STOCK_ADJUSTED"
                      ? "bg-orange-600 text-white border-orange-600"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  اصلاح موجودی
                </button>
              </div>
              {!restockMed.isActive && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  این دارو متوقف است؛ ثبت خرید جدید تا زمان فعال‌سازی مجدد مجاز نیست و فقط اصلاح موجودی توسط مدیر مجاز است.
                </div>
              )}

              {/* Current Stock Banner */}
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-bold">
                <span className="text-slate-600 dark:text-slate-400">موجودی فعلی در منزل:</span>
                <span className="font-mono font-black text-slate-900 dark:text-slate-100 text-sm">
                  {toPersianDigits(restockMed.stockCount)} عدد
                </span>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  {restockMode === "STOCK_ADJUSTED"
                    ? "مقدار تغییر موجودی (مثبت یا منفی):"
                    : "تعداد خریداری‌شده (افزایش به موجودی):"}{" "}
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min={restockMode === "RESTOCKED" ? "1" : undefined}
                    step="1"
                    required
                    value={restockAmount}
                    onChange={(e) => setRestockAmount(e.target.value)}
                    placeholder={restockMode === "STOCK_ADJUSTED" ? "مثلاً -5 یا +3..." : "تعداد به عدد..."}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    autoFocus
                  />
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    عدد
                  </span>
                </div>
                {restockMode === "RESTOCKED" && (
                  <div className="flex items-center gap-1.5 mt-2">
                    <span className="text-[11px] text-slate-400">انتخاب سریع:</span>
                    {[10, 20, 30, 60, 100].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setRestockAmount(String(num))}
                        className="min-h-8 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950 text-slate-700 dark:text-slate-300 text-xs font-mono font-bold transition active:scale-95"
                      >
                        +{toPersianDigits(num)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  تاریخ خرید دارو:
                </label>
                <input
                  type="text"
                  value={restockDate}
                  onChange={(e) => setRestockDate(e.target.value)}
                  placeholder="۱۴۰۳/۰۸/۰۷"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  پزشک تجویزکننده نسخه (اختیاری):
                </label>
                <input
                  type="text"
                  value={restockDoctor}
                  onChange={(e) => setRestockDoctor(e.target.value)}
                  placeholder="نام پزشک تجویزکننده..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  نام داروخانه / فروشنده (اختیاری):
                </label>
                <input
                  type="text"
                  value={restockPharmacy}
                  onChange={(e) => setRestockPharmacy(e.target.value)}
                  placeholder="نام داروخانه یا مرکز تهیه..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  توضیحات و یادداشت خرید (اختیاری):
                </label>
                <input
                  type="text"
                  value={restockNotes}
                  onChange={(e) => setRestockNotes(e.target.value)}
                  placeholder="توضیحات و جزئیات خرید..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Actions Footer */}
              <div className="sticky bottom-0 z-10 bg-white dark:bg-slate-900 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setIsRestockModalOpen(false);
                    setRestockMed(null);
                  }}
                  className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={restockSubmitting}
                  className={`px-5 py-2.5 rounded-xl text-white font-bold text-xs shadow-md transition active:scale-95 disabled:opacity-50 flex items-center gap-1.5 ${
                    restockMode === "STOCK_ADJUSTED"
                      ? "bg-orange-600 hover:bg-orange-700 shadow-orange-600/30"
                      : "bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/30"
                  }`}
                >
                  <Package className="w-4 h-4" />
                  <span>
                    {restockSubmitting
                      ? "در حال ثبت..."
                      : restockMode === "STOCK_ADJUSTED"
                      ? "ثبت اصلاح موجودی"
                      : "ثبت خرید و افزایش موجودی"}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reactivate Medication Modal (P2) */}
      {isReactivateModalOpen && reactivatingMed && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
          onClick={() => {
            setIsReactivateModalOpen(false);
            setReactivatingMed(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reactivate-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 w-full max-w-md max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-amber-200 dark:border-amber-900/60 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-amber-100 dark:border-amber-900/50 flex items-center justify-between gap-2 bg-amber-50/70 dark:bg-amber-950/50 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900 text-amber-700 dark:text-amber-200">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h2 id="reactivate-modal-title" className="text-base font-black text-amber-950 dark:text-amber-100">
                    فعال‌سازی مجدد {reactivatingMed.nameFa}
                  </h2>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    فعال‌سازی برای مدیریت موجودی و ثبت خرید
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setIsReactivateModalOpen(false);
                  setReactivatingMed(null);
                }}
                aria-label="بستن"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-start gap-2">
                <Info className="w-4 h-4 flex-shrink-0 text-slate-500 dark:text-slate-400 mt-0.5" />
                <span>فقط دارو فعال می‌شود. نسخه‌ها و زمان‌بندی‌های قبلی غیرفعال می‌مانند.</span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  علت فعال‌سازی مجدد (اختیاری):
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[
                    "به دستور پزشک معالج",
                    "بهبود وضعیت بالینی بیمار",
                    "بازگشت به رژیم دارویی قبلی",
                    "اصلاح اشتباه در توقف دارو",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setReactivateReason(preset)}
                      className={`text-[11px] px-2.5 py-1 rounded-xl font-bold border transition ${
                        reactivateReason === preset
                          ? "bg-amber-600 text-white border-amber-600 shadow-xs"
                          : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={reactivateReason}
                  onChange={(e) => setReactivateReason(e.target.value)}
                  placeholder="علت فعال‌سازی مجدد را بنویسید یا از بالا انتخاب کنید..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-amber-500"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  تاریخ فعال‌سازی مجدد:
                </label>
                <JalaliDatePicker
                  value={reactivateDate}
                  onChange={setReactivateDate}
                  ariaLabel="تاریخ فعال‌سازی مجدد"
                  placeholder="انتخاب تاریخ"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  توضیحات تکمیلی (اختیاری):
                </label>
                <textarea
                  rows={2}
                  value={reactivateNotes}
                  onChange={(e) => setReactivateNotes(e.target.value)}
                  placeholder="توضیحات تکمیلی یا نکات بالینی..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none placeholder:text-slate-400"
                />
              </div>

              {reactivatingReplacement?.isActive && (
                <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-[11px] font-bold text-rose-950 dark:text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                  <span>
                    هشدار: داروی جایگزین «{reactivatingReplacement.nameFa}» همچنان فعال است. مصرف همزمان این دو دارو باید توسط پزشک بازبینی شود.
                  </span>
                </div>
              )}

              <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-[11px] font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <RotateCcw className="w-4 h-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                <span>برای شروع مجدد مصرف، نسخه و زمان‌بندی جدید ثبت کنید.</span>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsReactivateModalOpen(false);
                  setReactivatingMed(null);
                }}
                className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={reactivateSubmitting}
                onClick={handleConfirmReactivate}
                className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs shadow-lg shadow-amber-600/30 transition active:scale-95 disabled:opacity-50 flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{reactivateSubmitting ? "در حال ثبت..." : "تأیید و فعال‌سازی مجدد"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stop Medication Modal */}
      {isStopModalOpen && stoppingMed && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
          onClick={() => setIsStopModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="stop-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 w-full max-w-lg max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-rose-200 dark:border-rose-900/60 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-rose-100 dark:border-rose-900/50 flex items-center justify-between gap-2 bg-rose-50/70 dark:bg-rose-950/50 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-rose-100 dark:bg-rose-900 text-rose-700 dark:text-rose-200">
                  <Ban className="w-5 h-5" />
                </div>
                <div>
                  <h2 id="stop-modal-title" className="text-base font-black text-rose-950 dark:text-rose-100">
                    توقف مصرف {stoppingMed.nameFa}
                  </h2>
                  <p className="text-[11px] text-rose-700 dark:text-rose-300">
                    ثبت علت بالینی و غیرفعال‌سازی زمان‌بندی در کارتابل پرستار
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsStopModalOpen(false)}
                aria-label="بستن"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* Presets */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  علت توقف مصرف دارو: *
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[
                    "به دستور پزشک معالج",
                    "بهبود علائم و اتمام دوره درمان",
                    "بروز حساسیت یا عوارض جانبی",
                    "جایگزینی با داروی جدید",
                    "تغییر در رژیم دارویی بیمار",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setStopReason(preset)}
                      className={`text-[11px] px-2.5 py-1 rounded-xl font-bold border transition ${
                        stopReason === preset
                          ? "bg-rose-600 text-white border-rose-600 shadow-xs"
                          : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  value={stopReason}
                  onChange={(e) => setStopReason(e.target.value)}
                  placeholder="علت توقف را بنویسید یا از بالا انتخاب کنید..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    پزشک دستوردهنده توقف: <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={stopDoctorName}
                    onChange={(e) => setStopDoctorName(e.target.value)}
                    placeholder="نام پزشکی که دستور توقف داده..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-rose-500"
                  />
                  {(() => {
                    const prescribingDoc =
                      stoppingMed.prescriptions?.find((p) => p.isActive)?.doctorName ||
                      stoppingMed.doctorName;
                    return prescribingDoc ? (
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-1">
                        پزشک تجویزکننده فعلی: <span className="font-black text-slate-700 dark:text-slate-200">{prescribingDoc}</span> (هر دو در تاریخچه ثبت می‌شوند)
                      </p>
                    ) : null;
                  })()}
                  {knownDoctors.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {knownDoctors.map((doc) => (
                        <button
                          key={doc}
                          type="button"
                          onClick={() => setStopDoctorName(doc)}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition ${
                            stopDoctorName.trim() === doc
                              ? "bg-rose-600 text-white border-rose-600"
                              : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700"
                          }`}
                        >
                          {doc}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    تاریخ اعمال توقف:
                  </label>
                  <JalaliDatePicker
                    value={stopDate}
                    onChange={setStopDate}
                    ariaLabel="تاریخ اعمال توقف"
                    placeholder="انتخاب تاریخ"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  توضیحات تکمیلی (اختیاری):
                </label>
                <textarea
                  rows={2}
                  value={stopNotes}
                  onChange={(e) => setStopNotes(e.target.value)}
                  placeholder="توضیحات تکمیلی یا علت تغییر نسخه..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none placeholder:text-slate-400"
                />
              </div>

              <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-[11px] font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                <span>با تأیید، زمان‌بندی‌های فعال این دارو در کارتابل پرستار لغو شده و واقعه در گزارش ثبت می‌گردد.</span>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <button
                type="button"
                onClick={() => setIsStopModalOpen(false)}
                className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={stopSubmitting}
                onClick={handleConfirmStop}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs shadow-lg shadow-rose-600/30 transition active:scale-95 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Ban className="w-4 h-4" />
                <span>{stopSubmitting ? "در حال ثبت..." : "تأیید و توقف مصرف"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Form 1: Modal معرفی / ثبت داروی جدید */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="med-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 w-full max-w-lg max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-care-100 dark:bg-emerald-950/60 text-care-800 dark:text-emerald-300">
                  <Pill className="w-5 h-5" />
                </div>
                <div>
                  <h2 id="med-modal-title" className="text-base font-black text-slate-900 dark:text-slate-100">
                    {editingMed ? "ویرایش مشخصات دارو" : "ثبت داروی جدید"}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    معرفی مشخصات دارو در سیستم (پروتکل مصرف در فرم ثبت فعالیت دارو تعیین می‌شود)
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                aria-label="بستن"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  نام کامل دارو و دوز: <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formNameFa}
                  onChange={(e) => setFormNameFa(e.target.value)}
                  placeholder="مثلاً متفورمین ۵۰۰ یا آپیکسابان ۲.۵"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-emerald-500 outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  آستانه هشدار کسری موجودی:
                </label>
                <input
                  type="number"
                  min={0} step={1}
                  value={formLowStockThreshold}
                  onChange={(e) => setFormLowStockThreshold(e.target.value)}
                  placeholder="15"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-emerald-500 outline-none"
                />
                <p className="text-xs text-slate-400 mt-1">حداقل موجودی مجاز در منزل جهت نمایش هشدار کمبود موجودی</p>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  تداخل دارویی (اختیاری):
                </label>
                <input
                  type="text"
                  value={formDrugInteractions}
                  onChange={(e) => setFormDrugInteractions(e.target.value)}
                  placeholder="مثلاً عدم مصرف همزمان با آنتی‌اسید یا کلسیم..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  توضیحات اختصاصی دارو:
                </label>
                <textarea
                  rows={2}
                  value={formSpecificNotes}
                  onChange={(e) => setFormSpecificNotes(e.target.value)}
                  placeholder="توضیحات کلی و ثابت درباره این دارو..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none"
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSaveMed}
                className="px-5 py-2.5 rounded-xl bg-care-600 hover:bg-care-700 text-white font-black text-xs shadow-lg shadow-care-600/30 transition active:scale-95 disabled:opacity-50"
              >
                {submitting ? "در حال ثبت..." : editingMed ? "ذخیره تغییرات" : "ثبت دارو"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Read-only Modal: جزئیات نسخه فعال و تاریخچه نسخه‌های دارو (اطلاعات بیشتر) */}
      {detailsMed && (() => {
        const activeRx = detailsMed.prescriptions?.[0] || null;
        const pastRxList = [...(detailsMed.archivedPrescriptions || [])]
          .sort((a, b) => {
            const ta = new Date(a.prescribedAt).getTime();
            const tb = new Date(b.prescribedAt).getTime();
            return detailsSortOrder === "desc" ? tb - ta : ta - tb;
          });
        const medHistoryList = history
          .filter((h) => h.medicationId === detailsMed.id)
          .filter((h) => detailsHistoryFilter === "ALL" || h.actionType === detailsHistoryFilter)
          .sort((a, b) => {
            const ta = new Date(a.createdAt).getTime();
            const tb = new Date(b.createdAt).getTime();
            return detailsSortOrder === "desc" ? tb - ta : ta - tb;
          });
        const currentSchedules =
          activeRx?.schedules && activeRx.schedules.length > 0
            ? activeRx.schedules
            : detailsMed.schedules || [];
        const slotsForSummary = mealSlots;

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
            onClick={() => setDetailsMed(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="details-modal-title"
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-slate-900 w-full max-w-2xl max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            >
              {/* Modal Header */}
              <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-indigo-50/70 dark:bg-indigo-950/40 flex-shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-300">
                    <Info className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 id="details-modal-title" className="text-base font-black text-slate-900 dark:text-slate-100">
                      جزئیات نسخه و فعالیت دارو
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {formatMedName(detailsMed, { withDosage: true })}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailsMed(null)}
                  aria-label="بستن"
                  className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1 min-h-0">
                {/* Section 1: Active / Latest Prescription */}
                <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/50 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-emerald-200/60 dark:border-emerald-900/40">
                    <h3 className="text-xs font-black text-emerald-950 dark:text-emerald-200 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>۱. وضعیت نسخه جاری</span>
                    </h3>
                    {activeRx?.isActive ? (
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-black">
                        فعال
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-[10px] font-bold">
                        {activeRx ? "غیرفعال" : "بدون نسخه جاری"}
                      </span>
                    )}
                  </div>

                  {activeRx || currentSchedules.length > 0 ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-emerald-100 dark:border-emerald-900/40">
                          <span className="text-[10px] font-bold text-slate-400 block">پزشک تجویزکننده</span>
                          <span className="font-black text-slate-900 dark:text-slate-100">
                            {activeRx?.doctorName || detailsMed.doctorName || "ثبت‌نشده"}
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-emerald-100 dark:border-emerald-900/40">
                          <span className="text-[10px] font-bold text-slate-400 block">تاریخ تجویز نسخه</span>
                          <span className="font-black text-slate-900 dark:text-slate-100">
                            {activeRx?.prescribedAt ? formatJalaliDate(activeRx.prescribedAt) : "ثبت‌نشده"}
                          </span>
                        </div>
                      </div>

                      {cleanNoteText(activeRx?.notes || detailsMed.instructions) && (
                        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-emerald-100 dark:border-emerald-900/40 text-xs">
                          <span className="text-[10px] font-bold text-slate-400 block mb-0.5">توضیحات نسخه / دستور مصرف</span>
                          <p className="font-semibold text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-line">
                            {cleanNoteText(activeRx?.notes || detailsMed.instructions)}
                          </p>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <span className="text-[11px] font-black text-emerald-900 dark:text-emerald-300 block">
                          نوبت‌های زمان‌بندی‌شده ({toPersianDigits(currentSchedules.length)} نوبت):
                        </span>
                        {currentSchedules.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-800/60 p-3 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                            هیچ نوبت فعالی برای این نسخه تعریف نشده است.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {currentSchedules.map((sc) => {
                              const mealTimed = Boolean(readMealTimingRules(sc.rulesJson));
                              const mealRelLabel =
                                !mealTimed && sc.mealRelation && MEAL_RELATION_LABELS[sc.mealRelation]
                                  ? MEAL_RELATION_LABELS[sc.mealRelation]
                                  : null;
                              return (
                                <div
                                  key={sc.id}
                                  className="p-2.5 rounded-xl bg-white dark:bg-slate-800/90 border border-emerald-200/80 dark:border-emerald-900/50 text-xs flex flex-col gap-1"
                                >
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
                                      <CalendarClock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                      <span>{formatBlockSummary({ ...sc, mealSlots: slotsForSummary })}</span>
                                    </div>
                                    <div className="flex items-center gap-1 flex-wrap">
                                      {mealTimed && (
                                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-[10px] font-black">
                                          <Utensils className="w-2.5 h-2.5" />
                                          وعده‌محور • ساعت {toPersianDigits(sc.targetTime)}
                                        </span>
                                      )}
                                      {mealRelLabel && (
                                        <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 text-[10px] font-bold">
                                          {mealRelLabel}
                                        </span>
                                      )}
                                      {sc.requiresNote && (
                                        <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/50 text-sky-900 dark:text-sky-200 text-[10px] font-bold">
                                          نیاز به یادداشت پرستار
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-5 text-xs text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-800/40 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                      هنوز نسخه یا زمان‌بندی فعالی برای این دارو ثبت نشده است.
                    </div>
                  )}
                </div>

                {/* Section 2: Previous Prescriptions History */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-700 flex-wrap">
                    <h3 className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <History className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                      <span>۲. تاریخچه نسخه‌های قبلی ({toPersianDigits(pastRxList.length)})</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => setDetailsSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 transition"
                    >
                      <ArrowUpDown className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                      <span>{detailsSortOrder === "desc" ? "جدیدترین اول" : "قدیمی‌ترین اول"}</span>
                    </button>
                  </div>

                  {pastRxList.length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500 text-center py-3">
                      نسخه قبلی برای این دارو ثبت نشده است.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {pastRxList.map((rx) => (
                        <div
                          key={rx.id}
                          className="p-3 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700/80 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-black text-slate-800 dark:text-slate-200">
                              {rx.doctorName ? `پزشک تجویزکننده: ${rx.doctorName}` : "پزشک ثبت‌نشده"}
                            </span>
                            <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                              <span>شروع: {formatJalaliDate(rx.prescribedAt)}</span>
                              {rx.endedAt && <span>• پایان: {formatJalaliDate(rx.endedAt)}</span>}
                            </div>
                          </div>

                          {rx.endedReason && (
                            <div className="text-[11px] font-bold text-rose-700 dark:text-rose-400">
                              علت پایان / توقف: {rx.endedReason}
                            </div>
                          )}

                          {rx.notes && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                              {cleanNoteText(rx.notes)}
                            </p>
                          )}

                          {rx.schedules && rx.schedules.length > 0 && (
                            <div className="pt-1 flex flex-wrap gap-1.5">
                              {rx.schedules.map((sc) => (
                                <span
                                  key={sc.id}
                                  className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold"
                                >
                                  {formatBlockSummary({ ...sc, mealSlots: slotsForSummary })}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Section 3: Per-Medication Activity & Change History (sorted + filterable) */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-700 flex-wrap">
                    <h3 className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <CalendarClock className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />
                      <span>۳. تاریخچه فعالیت‌ها و تغییرات دارو ({toPersianDigits(medHistoryList.length)})</span>
                    </h3>
                    <div className="flex items-center gap-1 flex-wrap">
                      {([
                        { id: "ALL", label: "همه" },
                        { id: "SCHEDULE_CHANGED", label: "نسخه" },
                        { id: "STOPPED", label: "توقف" },
                        { id: "REACTIVATED", label: "فعال‌سازی" },
                        { id: "RESTOCKED", label: "شارژ" },
                        { id: "STOCK_ADJUSTED", label: "اصلاح موجودی" },
                        { id: "RESTOCK_CANCELLED", label: "خرید لغوشده" },
                      ] as const).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setDetailsHistoryFilter(f.id)}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition ${
                            detailsHistoryFilter === f.id
                              ? "bg-indigo-600 text-white border-indigo-600"
                              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {moreHistory}
                  {medHistoryList.length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500 text-center py-3">
                      رویدادی با این فیلتر برای این دارو ثبت نشده است.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {medHistoryList.map((item) => (
                        <div
                          key={item.id}
                          className="p-2.5 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700/80 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                                item.actionType === "STOPPED"
                                  ? "bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300"
                                  : item.actionType === "RESTOCKED"
                                  ? "bg-teal-100 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300"
                                  : item.actionType === "STOCK_ADJUSTED"
                                  ? "bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300"
                                  : item.actionType === "REACTIVATED"
                                  ? "bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300"
                                  : "bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300"
                              }`}
                            >
                              {item.actionType === "STOPPED"
                                ? "توقف مصرف"
                                : item.actionType === "RESTOCKED"
                                ? "خرید و شارژ"
                                : item.actionType === "STOCK_ADJUSTED"
                                ? "اصلاح موجودی"
                                : item.actionType === "RESTOCK_CANCELLED"
                                ? "خرید لغوشده"
                                : item.actionType === "REACTIVATED"
                                ? "فعال‌سازی مجدد"
                                : item.actionType === "CREATED"
                                ? "ثبت دارو"
                                : "تغییر نسخه / زمان‌بندی"}
                            </span>
                            <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                              {formatJalaliDateTime(item.createdAt)}
                            </span>
                          </div>
                          <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 leading-relaxed">
                            {item.description}
                          </p>
                          {(item.doctorName || item.performedBy) && (
                            <div className="flex items-center gap-3 text-[10px] text-slate-500 dark:text-slate-400 flex-wrap">
                              {item.doctorName && <span>پزشک: {item.doctorName}</span>}
                              {item.performedBy && <span>ثبت‌کننده: {item.performedBy}</span>}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setDetailsMed(null)}
                  className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                >
                  بستن
                </button>

                {userRole === "ADMIN" && activeRx && (
                  <button type="button" className="p-2 text-xs font-bold text-rose-700 dark:text-rose-300"
                    onClick={async () => {
                      if (!confirm("نسخه جاری و نوبت‌های آن از فهرست حذف شوند؟ سوابق حفظ می‌شوند.")) return;
                      try {
                        const response = await fetch("/api/admin/medications/activity?id="+encodeURIComponent(activeRx.id), {method:"DELETE"});
                        if (!response.ok) throw new Error();
                        setDetailsMed(null);
                        await fetchMeds();
                      } catch { showToast("حذف نسخه انجام نشد. فهرست را به‌روز کنید."); }
                    }}>حذف نسخه جاری</button>
                )}
                {userRole === "ADMIN" && detailsMed.isActive && (
                  <Link
                    href={`/schedules?action=med-activity&medicationId=${detailsMed.id}`}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-lg shadow-indigo-600/20 flex items-center gap-1.5 transition active:scale-95"
                  >
                    <span>مدیریت / ثبت نسخه در لیست فعالیت‌ها</span>
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </Link>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

