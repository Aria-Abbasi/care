"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  CalendarClock, Plus, Search, Check, X, Clock, Pill, Utensils,
  Shield, AlertCircle, Trash2, Edit3, Power, RefreshCw, Sparkles,
  ChevronDown, Calendar, Info, CheckCircle2, XCircle, FileText, Tag, ClipboardPlus,
  Droplets, Activity, Heart, Stethoscope, Timer, Smile, Camera, AlertTriangle, Lock
} from "lucide-react";
import {
  toPersianDigits, isScheduleActiveOnDay, formatJalaliTime, formatJalaliDate
} from "@/lib/jalali";
import { formatMedName } from "@/lib/medicationCode";
import {
  createTimingBlock,
  changeActivityMode,
  activitySummary,
  findMealSlot,
  type ScheduleTimingMode,
  findDuplicateTimingSignature,
  formatBlockSummary,
  formatOffScheduleBadge,
  normalizeClockTime,
  tehranDateInput,
  timingBlockFromSchedule,
  timingBlockToPayload,
  type ScheduleTimingBlock,
} from "@/lib/scheduleForm";
import TimingBlock from "@/components/admin/TimingBlock";
import JalaliDatePicker from "@/components/JalaliDatePicker";
import {
  ADHOC_CATEGORIES,
  ADHOC_VITAL_TYPES,
  formatDvtLegSide,
  getAdhocCategory,
  getAdhocCategoryLabel,
  getAdhocVitalType,
  normalizeAdhocCategory,
  type AdhocCategoryId,
  type AdhocSuggestionItem,
  type DvtLegSideOption,
} from "@/lib/adhoc-meta";

interface MealSlotItem {
  dependencies?: { id: string; title: string; isActive: boolean; targetTime: string }[];
  id: string;
  name: string;
  labelFa: string;
  defaultTime: string;
  order: number;
  isActive: boolean;
}

interface MedicationOption {
  id: string;
  nameFa: string;
  boxNumber?: string | null;
  dosage?: string | null;
  instructions?: string | null;
  timeConstraints?: string | null;
  isActive: boolean;
  schedules?: Array<{
    id: string;
    targetTime: string;
    isActive: boolean;
  }>;
  prescriptions?: Array<{
    id: string;
    doctorName?: string | null;
    prescribedAt: string;
    notes?: string | null;
    isActive: boolean;
  }>;
}

interface RecipeOption {
  id: string;
  title: string;
  type: "diet" | "smoothie";
}

interface OffScheduleLogItem {
  id: string;
  completedAt: string;
  occurrenceTime: string;
  offScheduleMinutes: number | null;
  nurseName: string;
  notes: string | null;
}

interface ScheduleItem {
  id: string;
  groupId?: string | null;
  title: string;
  targetTime: string;
  category: string;
  itemType: string;
  mealRelation?: string | null;
  startDate?: string | null;
  intervalUnit: string;
  intervalValue: number;
  endDate?: string | null;
  requiresNote: boolean;
  vitalType?: string | null;
  legSide?: DvtLegSideOption | null;
  daysOfWeek?: string | null;
  rulesJson?: string | null;
  isActive: boolean;
  status: "ACTIVE" | "INACTIVE" | "EXPIRED";
  recurrenceText: string;
  medication?: {
    id: string;
    nameFa?: string | null;
    nameEn?: string | null;
    boxNumber?: string | null;
    dosage?: string | null;
    stockCount?: number;
    isActive?: boolean;
  } | null;
  prescription?: {
    id: string;
    doctorName?: string | null;
    prescribedAt: string;
    notes?: string | null;
    isActive: boolean;
    endedReason?: string | null;
  } | null;
  completedTodayCount: number;
  isCompletedToday: boolean;
  offScheduleLogsToday?: OffScheduleLogItem[];
  hasOffScheduleToday?: boolean;
  createdAt: string;
}

type ScheduleFormBlock = ScheduleTimingBlock & {
  mealRelation?: string;
  requiresNote?: boolean;
};

interface ScheduleGroup {
  key: string;
  groupId: string | null;
  rows: ScheduleItem[];
  primary: ScheduleItem;
}

/**
 * One compact summary line for a stored block, built at render time from that
 * row’s own timing fields (meal text for meal-relative blocks, the explicit
 * time list for fixed ones). The persisted `recurrenceText` is left untouched
 * and keeps powering the search filter only.
 */
function scheduleBlockSummary(row: ScheduleItem, mealSlots: MealSlotItem[]): string {
  return formatBlockSummary({
    targetTime: row.targetTime,
    startDate: row.startDate,
    endDate: row.endDate,
    intervalUnit: row.intervalUnit,
    intervalValue: row.intervalValue,
    daysOfWeek: row.daysOfWeek,
    rulesJson: row.rulesJson,
    mealSlots,
  });
}

export default function AdminSchedulesPage() {
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [medications, setMedications] = useState<MedicationOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "ACTIVE" | "OVERDUE" | "OFF_SCHEDULE" | "EXPIRED" | "INACTIVE">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Recurring activities (Adhoc suggestions) management state
  const [mainTab, setMainTab] = useState<"schedules" | "adhoc">("schedules");
  const [adhocCategoryFilter, setAdhocCategoryFilter] = useState<string>("all");
  const [adhocSearch, setAdhocSearch] = useState<string>("");
  const [adhocSuggestions, setAdhocSuggestions] = useState<AdhocSuggestionItem[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [recipes, setRecipes] = useState<RecipeOption[]>([]);

  // Recurring activity create/edit modal state (no scheduling fields on purpose)
  const [isAdhocModalOpen, setIsAdhocModalOpen] = useState(false);
  const [editingSuggestion, setEditingSuggestion] = useState<AdhocSuggestionItem | null>(null);
  const [adhocFormCategory, setAdhocFormCategory] = useState<AdhocCategoryId>("routine");
  const [adhocFormVitalType, setAdhocFormVitalType] = useState<string>("");
  const [adhocFormLegSide, setAdhocFormLegSide] = useState<DvtLegSideOption>("both");
  const [adhocFormMedicationId, setAdhocFormMedicationId] = useState<string>("");
  const [adhocFormMealRelation, setAdhocFormMealRelation] = useState<string>("");
  const [adhocFormTitle, setAdhocFormTitle] = useState<string>("");
  const [adhocFormDefaultNotes, setAdhocFormDefaultNotes] = useState<string>("");
  const [adhocFormRequiresNote, setAdhocFormRequiresNote] = useState<boolean>(false);
  const [adhocSaving, setAdhocSaving] = useState<boolean>(false);

  // Meal reference slots state
  const [mealSlots, setMealSlots] = useState<MealSlotItem[]>([]);
  const [isMealSlotsModalOpen, setIsMealSlotsModalOpen] = useState(false);
  const [editingMealSlots, setEditingMealSlots] = useState<MealSlotItem[]>([]);
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; choice: string } | null>(null);
  const activeMeals = mealSlots.filter((slot) => slot.isActive);
  const [savingMealSlots, setSavingMealSlots] = useState(false);

  // Form states
  const [formCategory, setFormCategory] = useState<"medication" | "meal" | "vital" | "dvt_care" | "routine">("routine");
  const [formVitalType, setFormVitalType] = useState<string | null>(null);
  const [formLegSide, setFormLegSide] = useState<DvtLegSideOption>("both");
  const [formMedicationId, setFormMedicationId] = useState<string>("");
  const [formTitle, setFormTitle] = useState("");
  const [formBlocks, setFormBlocks] = useState<ScheduleFormBlock[]>([createTimingBlock()]);
  const [formMealRelation, setFormMealRelation] = useState("NONE");
  const [formRequiresNote, setFormRequiresNote] = useState<boolean>(false);
  const [userRole, setUserRole] = useState<string>("ADMIN");

  // Medication prescription fields (unified with medication activity)
  const [formRxDoctorName, setFormRxDoctorName] = useState("");
  const [formRxPrescribedAt, setFormRxPrescribedAt] = useState(() => tehranDateInput());
  const [formRxNotes, setFormRxNotes] = useState("");
  const [formRxReplacePrevious, setFormRxReplacePrevious] = useState(false);
  const [deepLinkHandled, setDeepLinkHandled] = useState(false);

  // Medication replacement states
  const [formDiscontinuePrevious, setFormDiscontinuePrevious] = useState<boolean>(false);
  const [formSelectedDiscontinueIds, setFormSelectedDiscontinueIds] = useState<string[]>([]);
  const [formDiscontinueReason, setFormDiscontinueReason] = useState<string>("");

  // Notification Toast
  function showToast(msg: string) {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  }

  // Surface the API's real Persian error text instead of a generic message.
  async function readServerError(res: Response, fallback: string): Promise<string> {
    try {
      const data = await res.json();
      return data?.error || data?.message || fallback;
    } catch {
      return fallback;
    }
  }

  const mixedModes = formBlocks.some((block) => block.timingMode !== formBlocks[0].timingMode);
  function selectMode(mode: ScheduleTimingMode) {
    if (mixedModes || formBlocks.some((b) => b.id) || formBlocks.length > 1) {
      const message = mode === "FIXED"
        ? "ارتباط با وعده‌ها قطع می‌شود و ساعت فعلی هر نوبت ثابت می‌ماند. ادامه می‌دهید؟"
        : "ساعت نوبت‌ها بر اساس وعده‌ها محاسبه می‌شود و تکرار به روزانه در روزهای انتخابی تغییر می‌کند. پیش از ذخیره همه نوبت‌ها را بررسی کنید. ادامه می‌دهید؟";
      if (!window.confirm(message)) return;
    }
    setFormBlocks(changeActivityMode(formBlocks, mode, activeMeals));
  }

  function updateFormBlock(index: number, patch: Partial<ScheduleFormBlock>) {
    setFormBlocks((prev) => prev.map((block, i) => (i === index ? { ...block, ...patch } : block)));
  }

  function addFormBlock() {
    setFormBlocks((prev) => {
      const last = prev[prev.length - 1];
      const defaults = ["08:00", "12:00", "14:00", "18:00", "20:00", "23:00"];
      const used = new Set(prev.map((block) => normalizeClockTime(block.targetTime)));
      const nextTime = defaults.find((time) => !used.has(time)) || "08:00";
      const base: ScheduleFormBlock = createTimingBlock({
        targetTime: nextTime,
        startDate: last?.startDate,
      });
      if (!last) return [...prev, { ...base, mealRelation: "NONE", requiresNote: false }];
      const next = last.timingMode === "MEAL_RELATIVE"
        ? changeActivityMode([base], last.timingMode, [
            activeMeals.find((meal) => !prev.some((b) => b.mealSlot === meal.name)) || activeMeals[0]
          ].filter(Boolean))[0]
        : base;
      return [
        ...prev,
        {
          ...next,
          endDate: last.endDate,
          repeatMode: last.repeatMode,
          intervalUnit: last.intervalUnit,
          intervalValue: last.intervalValue,
          selectedDays: [...last.selectedDays],
          mealRelation: "NONE",
          requiresNote: false,
        },
      ];
    });
  }

  function removeFormBlock(index: number) {
    setFormBlocks((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  }

  // Fetch Schedules
  const fetchSchedules = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/schedules");
      if (res.ok) {
        const data = await res.json();
        setSchedules(data.schedules || []);
      }
    } catch (err) {
      console.error("Failed to fetch schedules:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetch Medications for dropdown
  const fetchMedications = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/medications");
      if (res.ok) {
        const data = await res.json();
        setMedications(data.medications || []);
      }
    } catch (err) {
      console.error("Failed to load medications:", err);
    }
  }, []);

  // Fetch Ad-hoc Suggestions
  const fetchAdhocSuggestions = useCallback(async () => {
    try {
      setLoadingSuggestions(true);
      const res = await fetch("/api/admin/adhoc-suggestions");
      if (res.ok) {
        const data = await res.json();
        setAdhocSuggestions(data.suggestions || []);
      }
    } catch (err) {
      console.error("Failed to load adhoc suggestions:", err);
    } finally {
      setLoadingSuggestions(false);
    }
  }, []);

  // Fetch recipes (diets & smoothies) for recurring meal activities
  const fetchRecipes = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/recipes");
      if (res.ok) {
        const data = await res.json();
        const items: RecipeOption[] = [];
        if (Array.isArray(data.smoothies)) {
          data.smoothies.forEach((item: any) =>
            items.push({ id: item.id, title: item.title, type: "smoothie" })
          );
        }
        if (Array.isArray(data.diets)) {
          data.diets.forEach((item: any) =>
            items.push({ id: item.id, title: item.title, type: "diet" })
          );
        }
        setRecipes(items);
      }
    } catch (err) {
      console.error("Failed to load recipes:", err);
    }
  }, []);

  // Fetch Meal Reference Slots
  const fetchMealSlots = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/meal-slots");
      if (res.ok) {
        const data = await res.json();
        setMealSlots(data.slots || []);
        setEditingMealSlots(data.slots || []);
        return true;
      }
    } catch (err) {
      console.error("Failed to load meal slots:", err);
    }
    return false;
  }, []);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user?.role) setUserRole(data.user.role);
      })
      .catch(() => {});

    fetchSchedules();
    fetchMedications();
    fetchAdhocSuggestions();
    fetchRecipes();
    fetchMealSlots();
  }, [fetchSchedules, fetchMedications, fetchAdhocSuggestions, fetchRecipes, fetchMealSlots]);

  // Close any open dialog with Escape (a11y)
  useEffect(() => {
    if (!isModalOpen && !isAdhocModalOpen && !isMealSlotsModalOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsModalOpen(false);
        setIsAdhocModalOpen(false);
        setIsMealSlotsModalOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen, isAdhocModalOpen, isMealSlotsModalOpen]);

  function notifyMealChange() {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("care-meals");
    channel.postMessage("changed");
    channel.close();
  }

  // Save Meal Slots
  const changedSlots = editingMealSlots.filter((slot) => {
    const saved = mealSlots.find((row) => row.id === slot.id);
    return !saved || saved.labelFa !== slot.labelFa || saved.defaultTime !== slot.defaultTime || saved.isActive !== slot.isActive;
  });

  async function removeMeal(slot: MealSlotItem, choice: string) {
    if (savingMealSlots || changedSlots.length || (slot.dependencies?.length && !choice)) return;
    const query = new URLSearchParams({ id: slot.id });
    if (choice === "detach") query.set("detach", "true");
    else if (choice) query.set("replacementId", choice);
    setSavingMealSlots(true);
    try {
      const res = await fetch("/api/admin/meal-slots?" + query.toString(), { method: "DELETE" });
      if (!res.ok) {
        showToast(await readServerError(res, "حذف وعده انجام نشد"));
        return;
      }
      notifyMealChange();
      showToast("وعده حذف شد");
      setPendingRemoval(null);
      setMealSlots(prev => prev.filter(row => row.id !== slot.id));
      setIsMealSlotsModalOpen(false);
      await Promise.all([fetchMealSlots(), fetchSchedules()]);
    } catch {
      showToast("اتصال قطع شد. پیش از تلاش دوباره فهرست وعده‌ها را بررسی کنید.");
    } finally {
      setSavingMealSlots(false);
    }
  }

  async function handleSaveMealSlots() {
    for (const slot of editingMealSlots) {
      if (!slot.labelFa?.trim() || !slot.defaultTime?.trim()) {
        showToast("لطفاً عنوان و ساعت تمام وعده‌ها را مشخص کنید");
        return;
      }
    }

    const affected = changedSlots.reduce((count, slot) => count + (slot.dependencies?.length || 0), 0);
    if (affected && !window.confirm(`زمان‌بندی ${toPersianDigits(affected)} نوبت وابسته به‌روز می‌شود. تغییرات ذخیره شود؟`)) return;
    try {
      setSavingMealSlots(true);
      const res = await fetch("/api/admin/meal-slots", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slots: changedSlots.map(({ dependencies, ...slot }) => slot) }),
      });
      if (res.ok) {
        notifyMealChange();
        showToast("ساعات مرجع وعده‌ها با موفقیت ذخیره شد");
        setIsMealSlotsModalOpen(false);
        await Promise.all([fetchMealSlots(), fetchSchedules()]);
      } else {
        showToast(await readServerError(res, "خطا در ذخیره ساعات وعده‌ها"));
      }
    } catch {
      showToast("خطا در برقراری ارتباط با سرور");
    } finally {
      setSavingMealSlots(false);
    }
  }

  // Open recurring activity create modal
  function openCreateSuggestionModal() {
    setEditingSuggestion(null);
    setAdhocFormCategory("routine");
    setAdhocFormVitalType("");
    setAdhocFormLegSide("both");
    setAdhocFormMedicationId("");
    setAdhocFormMealRelation("");
    setAdhocFormTitle("");
    setAdhocFormDefaultNotes("");
    setAdhocFormRequiresNote(false);
    setIsAdhocModalOpen(true);
  }

  // Open recurring activity edit modal with the same form as create
  function openEditSuggestionModal(sug: AdhocSuggestionItem) {
    setEditingSuggestion(sug);
    const normalized = normalizeAdhocCategory(sug.category);
    // Legacy rows (e.g. Persian categories) may not have a specialized detail yet;
    // open them as routine instead of forcing a vital/medication selection just to edit.
    const effectiveCategory =
      normalized === "vital" && !sug.vitalType
        ? "routine"
        : normalized === "medication" && !sug.medicationId
        ? "routine"
        : normalized;
    setAdhocFormCategory(effectiveCategory);
    setAdhocFormVitalType(sug.vitalType || "");
    setAdhocFormLegSide(sug.legSide === "right" || sug.legSide === "left" || sug.legSide === "both" ? sug.legSide : "both");
    setAdhocFormMedicationId(sug.medicationId || "");
    setAdhocFormMealRelation(sug.mealRelation || "");
    setAdhocFormTitle(sug.title || "");
    setAdhocFormDefaultNotes(sug.defaultNotes || "");
    setAdhocFormRequiresNote(Boolean(sug.requiresNote));
    setIsAdhocModalOpen(true);
  }

  function handleSuggestionCategoryChange(category: AdhocCategoryId) {
    setAdhocFormCategory(category);
    if (category !== "vital") setAdhocFormVitalType("");
    if (category !== "medication") setAdhocFormMedicationId("");
    if (category !== "meal") setAdhocFormMealRelation("");
  }

  function handleSuggestionVitalSelect(vitalId: string) {
    setAdhocFormVitalType(vitalId);
    const vital = getAdhocVitalType(vitalId);
    if (vital) setAdhocFormTitle(vital.defaultTitle);
  }

  function handleSuggestionMedicationSelect(medicationId: string) {
    setAdhocFormMedicationId(medicationId);
    const med = medications.find((item) => item.id === medicationId);
    if (med) {
      const codePrefix = med.boxNumber ? `[کد ${toPersianDigits(med.boxNumber)}] ` : "";
      setAdhocFormTitle(
        `مصرف داروی ${codePrefix}${med.nameFa}${med.dosage ? ` (${med.dosage})` : ""}`
      );
    }
  }

  async function handleSaveSuggestion(e: React.FormEvent) {
    e.preventDefault();
    const title = adhocFormTitle.trim();
    if (!title) {
      showToast("عنوان فعالیت پرتکرار الزامی است");
      return;
    }
    if (adhocFormCategory === "vital" && !adhocFormVitalType) {
      showToast("لطفاً پارامتر بالینی این فعالیت پرتکرار را انتخاب کنید");
      return;
    }
    if (adhocFormCategory === "medication" && !adhocFormMedicationId) {
      showToast("لطفاً داروی این فعالیت پرتکرار را انتخاب کنید");
      return;
    }

    const payload = {
      title,
      category: adhocFormCategory,
      vitalType: adhocFormCategory === "vital" ? adhocFormVitalType : null,
      legSide: adhocFormCategory === "vital" && adhocFormVitalType === "dvt_care" ? adhocFormLegSide : null,
      medicationId: adhocFormCategory === "medication" ? adhocFormMedicationId : null,
      mealRelation: adhocFormCategory === "meal" ? adhocFormMealRelation || null : null,
      requiresNote: adhocFormRequiresNote,
      defaultNotes: adhocFormDefaultNotes.trim() || null,
    };

    setAdhocSaving(true);
    try {
      const res = await fetch("/api/admin/adhoc-suggestions", {
        method: editingSuggestion ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingSuggestion ? { ...payload, id: editingSuggestion.id } : payload
        ),
      });

      if (res.ok) {
        showToast(editingSuggestion ? "فعالیت پرتکرار ویرایش شد" : "فعالیت پرتکرار اضافه شد");
        setIsAdhocModalOpen(false);
        setEditingSuggestion(null);
        fetchAdhocSuggestions();
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "خطا در ذخیره فعالیت پرتکرار");
      }
    } catch {
      showToast("خطا در ارتباط با سرور");
    } finally {
      setAdhocSaving(false);
    }
  }

  async function handleToggleSuggestionActive(sug: AdhocSuggestionItem) {
    try {
      const res = await fetch("/api/admin/adhoc-suggestions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: sug.id, isActive: !sug.isActive }),
      });
      if (res.ok) {
        showToast(sug.isActive ? "فعالیت پرتکرار غیرفعال شد" : "فعالیت پرتکرار فعال شد");
        fetchAdhocSuggestions();
      } else {
        showToast("خطا در تغییر وضعیت فعالیت پرتکرار");
      }
    } catch {
      showToast("خطا در ارتباط با سرور");
    }
  }

  // Delete recurring activity
  async function handleDeleteSuggestion(sug: AdhocSuggestionItem) {
    if (!confirm(`آیا از حذف فعالیت پرتکرار «${sug.title}» اطمینان دارید؟`)) return;
    try {
      const res = await fetch(`/api/admin/adhoc-suggestions?id=${sug.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        showToast("فعالیت پرتکرار حذف شد");
        fetchAdhocSuggestions();
      } else {
        showToast("خطا در حذف فعالیت پرتکرار");
      }
    } catch {
      showToast("خطا در ارتباط با سرور");
    }
  }

  // Open Create Modal
  function openCreateModal() {
    setEditingSchedule(null);
    setFormCategory("routine");
    setFormVitalType(null);
    setFormLegSide("both");
    setFormMedicationId("");
    setFormTitle("");
    setFormBlocks([
      { ...createTimingBlock({ targetTime: "08:00" }), mealRelation: "NONE", requiresNote: false },
    ]);
    setFormMealRelation("NONE");
    setFormRequiresNote(false);
    setFormRxDoctorName("");
    setFormRxPrescribedAt(tehranDateInput());
    setFormRxNotes("");
    setFormRxReplacePrevious(false);
    setFormDiscontinuePrevious(false);
    setFormSelectedDiscontinueIds([]);
    setFormDiscontinueReason("");
    setIsModalOpen(true);
  }

  // Open Edit Modal
  function openEditModal(s: ScheduleItem) {
    setEditingSchedule(s);
    const cat = (s.category === "dvt_care" ? "vital" : s.category as any) || "routine";
    setFormCategory(cat);
    setFormVitalType(s.vitalType || (s.category === "dvt_care" ? "dvt_care" : null));
    setFormLegSide(s.legSide === "right" || s.legSide === "left" || s.legSide === "both" ? s.legSide : "both");
    setFormMedicationId(s.medication?.id || "");
    const lockedMedTitle =
      cat === "medication" && s.medication?.nameFa
        ? formatMedName(
            {
              nameFa: s.medication.nameFa,
              boxNumber: s.medication.boxNumber,
              dosage: s.medication.dosage,
            },
            { withDosage: true }
          )
        : s.title;
    setFormTitle(lockedMedTitle);
    // Load every row of the group (or all active rows of this medication if ungrouped active med).
    const groupRows = s.groupId
      ? schedules.filter((row) => row.groupId === s.groupId)
      : cat === "medication" && s.isActive && s.medication?.id
      ? schedules.filter((row) => row.isActive && row.medication?.id === s.medication?.id)
      : [s];
    const sortedGroupRows = [...groupRows].sort((a, b) =>
      normalizeClockTime(a.targetTime).localeCompare(normalizeClockTime(b.targetTime))
    );
    // Every row of the group becomes one full timing block, carrying its own
    // timing mode (read from that row's own rulesJson), meal fields, start/end
    // date, interval and weekdays. Blocks are never collapsed because one of
    // them is meal-relative.
    setFormBlocks(
      sortedGroupRows.map((row) => ({
        ...timingBlockFromSchedule(row),
        mealRelation: row.mealRelation || "NONE",
        requiresNote: Boolean(row.requiresNote),
      }))
    );
    setFormMealRelation(s.mealRelation || "NONE");
    setFormRequiresNote(s.requiresNote || false);

    if (cat === "medication") {
      const medObj = medications.find((m) => m.id === s.medication?.id);
      const activeRx =
        s.prescription ||
        medObj?.prescriptions?.find((p) => p.isActive) ||
        medObj?.prescriptions?.[0];
      setFormRxDoctorName(activeRx?.doctorName || "");
      setFormRxPrescribedAt(
        activeRx?.prescribedAt ? tehranDateInput(activeRx.prescribedAt) : tehranDateInput()
      );
      setFormRxNotes(activeRx?.notes || "");
    } else {
      setFormRxDoctorName("");
      setFormRxPrescribedAt(tehranDateInput());
      setFormRxNotes("");
    }
    setFormRxReplacePrevious(false);

    setFormDiscontinuePrevious(false);
    setFormSelectedDiscontinueIds([]);
    setFormDiscontinueReason("");

    setIsModalOpen(true);
  }

  // Medication Selection handler
  function handleMedicationSelect(medId: string) {
    setFormMedicationId(medId);
    const med = medications.find((m) => m.id === medId);
    if (med) {
      setFormTitle(formatMedName(med, { withDosage: true }));
    } else {
      setFormTitle("");
    }
  }

  // Deep-link from /medications («مدیریت / ثبت نسخه در لیست فعالیت‌ها»)
  useEffect(() => {
    if (deepLinkHandled || medications.length === 0 || userRole !== "ADMIN") return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get("action");
    const medId = params.get("medicationId");
    if (action === "med-activity" && medId) {
      const targetMed = medications.find((m) => m.id === medId && m.isActive);
      setDeepLinkHandled(true);
      if (targetMed) {
        setEditingSchedule(null);
        setFormCategory("medication");
        setFormVitalType(null);
        setFormMedicationId(targetMed.id);
        setFormTitle(formatMedName(targetMed, { withDosage: true }));
        setFormBlocks([
          { ...createTimingBlock({ targetTime: "08:00" }), mealRelation: "NONE", requiresNote: false },
        ]);
        setFormMealRelation("NONE");
        setFormRequiresNote(false);
        setFormRxDoctorName("");
        setFormRxPrescribedAt(tehranDateInput());
        setFormRxNotes("");
        setFormRxReplacePrevious(false);
        setFormDiscontinuePrevious(false);
        setFormSelectedDiscontinueIds([]);
        setFormDiscontinueReason("");
        setIsModalOpen(true);
      }
      window.history.replaceState({}, "", "/schedules");
    }
  }, [medications, deepLinkHandled, userRole]);

  const summary = isModalOpen ? activitySummary(formBlocks, activeMeals) : [];

  // Submit Form
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (formCategory === "medication" && !formMedicationId) {
      showToast("لطفاً دارو را از لیست انتخاب کنید");
      return;
    }
    if (mixedModes && formCategory === "medication" && (formRxReplacePrevious || !editingSchedule?.isActive)) {
      showToast("برای نسخه جدید یک نوع زمان‌بندی برای همه نوبت‌ها انتخاب کنید");
      return;
    }
    if (!formTitle.trim()) {
      alert("لطفاً عنوان تسک را وارد کنید.");
      return;
    }

    // Validate every full timing block before any request. The same rules are
    // applied per block against that block's own timing mode.
    if (formBlocks.length === 0) {
      showToast("حداقل یک زمان اجرا لازم است");
      return;
    }
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (
      formBlocks.some(
        (block) => block.timingMode === "FIXED" && !timePattern.test(block.targetTime.trim())
      )
    ) {
      showToast("ساعت انجام باید در قالب HH:MM باشد");
      return;
    }
    if (formBlocks.some((block) => block.timingMode === "MEAL_RELATIVE" && !findMealSlot(block.mealSlot, activeMeals))) {
      showToast("وعده غذایی مبنای هر نوبت وعده‌محور را انتخاب کنید");
      return;
    }
    if (formBlocks.some((block) => block.endDate && block.endDate < block.startDate)) {
      showToast("تاریخ پایان نمی‌تواند پیش از شروع باشد");
      return;
    }
    if (formBlocks.some((block) => !block.startDate)) {
      showToast("تاریخ شروع هر نوبت الزامی است");
      return;
    }
    if (formBlocks.some((block) => block.selectedDays.length === 0)) {
      showToast("حداقل یک روز هفته را برای هر نوبت انتخاب کنید");
      return;
    }

    // Duplicate rule is time + weekdays + interval, not time alone: two blocks
    // may share a clock time when their day set or interval differs.
    const duplicateBlockIndex = findDuplicateTimingSignature(
      formBlocks.map((block) => {
        const payload = timingBlockToPayload(block, activeMeals);
        return {
          targetTime: payload.targetTime,
          daysOfWeek: payload.daysOfWeek,
          intervalUnit: payload.intervalUnit,
          intervalValue: payload.intervalValue,
        };
      })
    );
    if (duplicateBlockIndex !== null) {
      showToast("ترکیب ساعت، روزهای هفته و بازه تکرار نباید تکراری باشد");
      return;
    }

    setSubmitting(true);
    try {
      // Full per-block payload: each row keeps its own timing mode + meal
      // rules, time, custom start date, interval, end date and weekdays. No
      // block ever receives a sibling's mode; the server groups the rows.
      const resolvedBlocks = formBlocks.map((block) => timingBlockToPayload(block, activeMeals));

      // Unified medication prescription + schedule route
      if (formCategory === "medication") {
        const isCreatingNewRx =
          !editingSchedule || formRxReplacePrevious || !editingSchedule.isActive;
        const selectedMedObj = medications.find((m) => m.id === formMedicationId);
        const medLabel = selectedMedObj ? formatMedName(selectedMedObj) : formTitle.trim();

        const medBlocks = formBlocks.map((block, idx) => {
          const base = resolvedBlocks[idx];
          return {
            ...base,
            ...(isCreatingNewRx ? { id: undefined } : {}),
            title: formTitle.trim(),
            mealRelation:
              block.timingMode === "FIXED"
                ? block.mealRelation && block.mealRelation !== "NONE"
                  ? block.mealRelation
                  : "NONE"
                : "NONE",
            requiresNote: Boolean(block.requiresNote),
          };
        });

        const medActivityPayload: Record<string, unknown> = {
          medicationId: formMedicationId,
          title: formTitle.trim(),
          doctorName: formRxDoctorName.trim() || null,
          prescribedAt: formRxPrescribedAt || tehranDateInput(),
          notes: formRxNotes.trim() || null,
          blocks: medBlocks,
          ...(isCreatingNewRx ? { replacePreviousPrescription: true } : {}),
          ...(formDiscontinuePrevious && formSelectedDiscontinueIds.length > 0
            ? {
                discontinueMedIds: formSelectedDiscontinueIds,
                discontinueReason:
                  formDiscontinueReason.trim() ||
                  `توقف و جایگزینی با داروی ${medLabel} طبق نسخه پزشک`,
              }
            : {}),
        };

        const res = await fetch("/api/admin/medications/activity", {
          method: isCreatingNewRx ? "POST" : "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(medActivityPayload),
        });

        if (res.ok) {
          showToast(
            isCreatingNewRx
              ? `نسخه و زمان‌بندی «${medLabel}» با موفقیت ثبت شد`
              : `نسخه و زمان‌بندی «${medLabel}» به‌روزرسانی شد`
          );
          setIsModalOpen(false);
          fetchSchedules();
          fetchMedications();
        } else {
          showToast(await readServerError(res, "خطا در ثبت نسخه و زمان‌بندی دارو"));
        }
        return;
      }

      const sharedPayload = {
        title: formTitle.trim(),
        category: formCategory,
        itemType:
          formCategory === "vital"
            ? "vital"
            : formCategory === "dvt_care"
            ? "dvt_care"
            : "routine_task",
        mealRelation: formMealRelation === "NONE" ? null : formMealRelation,
        medicationId: null,
        requiresNote: formRequiresNote,
        vitalType: formCategory === "vital" || formCategory === "dvt_care" ? formVitalType : null,
        legSide:
          (formCategory === "vital" && formVitalType === "dvt_care") || formCategory === "dvt_care"
            ? formLegSide
            : null,
      };

      if (editingSchedule) {
        // Edit Schedule: existing blocks are updated by id, new blocks are
        // created and blocks missing from the form are deleted by the API.
        const editPayload = {
          id: editingSchedule.id,
          blocks: resolvedBlocks,
          ...sharedPayload,
        };

        const res = await fetch("/api/admin/schedules", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(editPayload),
        });

        if (res.ok) {
          showToast("تسک با موفقیت به‌روزرسانی شد");
          setIsModalOpen(false);
          fetchSchedules();
        } else {
          showToast(await readServerError(res, "خطا در به‌روزرسانی تسک"));
        }
      } else {
        // Create Schedule: one POST creates the whole grouped block set.
        const createPayload = {
          ...sharedPayload,
          blocks: resolvedBlocks,
        };

        const res = await fetch("/api/admin/schedules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createPayload),
        });

        if (res.ok) {
          showToast(
            resolvedBlocks.length > 1
              ? "تسک جدید با همه زمان‌ها اضافه شد"
              : "تسک جدید با موفقیت اضافه شد"
          );
          setIsModalOpen(false);
          fetchSchedules();
          fetchMedications();
        } else {
          showToast(await readServerError(res, "خطا در ایجاد تسک"));
        }
      }
    } catch {
      showToast("خطا در برقراری ارتباط با سرور");
    } finally {
      setSubmitting(false);
    }
  }

  // Toggle every row of a group together (a single row is a group of one).
  async function toggleActiveGroup(group: ScheduleGroup) {
    const nextIsActive = !group.rows.every((row) => row.isActive);
    try {
      const responses = await Promise.all(
        group.rows.map((row) =>
          fetch("/api/admin/schedules", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: row.id, isActive: nextIsActive }),
          })
        )
      );
      const failed = responses.find((res) => !res.ok);
      if (!failed) {
        const grouped = group.rows.length > 1;
        if (nextIsActive) {
          showToast(grouped ? "همه نوبت‌های این تسک فعال شدند" : "تسک مجدداً فعال شد");
        } else {
          showToast(grouped ? "همه نوبت‌های این تسک غیرفعال شدند" : "تسک غیرفعال شد");
        }
        fetchSchedules();
      } else {
        showToast(await readServerError(failed, "خطا در تغییر وضعیت تسک"));
      }
    } catch {
      showToast("خطا در تغییر وضعیت تسک");
    }
  }

  // Delete a whole group in one request (ungrouped rows fall back to `id`).
  async function handleDeleteGroup(group: ScheduleGroup) {
    const count = group.rows.length;
    const message =
      group.groupId && count > 1
        ? `آیا از حذف گروه «${group.primary.title}» با ${toPersianDigits(count)} نوبت اطمینان دارید؟`
        : `آیا از حذف تسک «${group.primary.title}» اطمینان دارید؟`;
    if (!confirm(message)) return;

    const url = group.groupId
      ? `/api/admin/schedules?groupId=${encodeURIComponent(group.groupId)}`
      : `/api/admin/schedules?id=${encodeURIComponent(group.primary.id)}`;

    try {
      const res = await fetch(url, { method: "DELETE" });
      if (res.ok) {
        showToast(group.groupId ? "گروه تسک حذف شد" : "تسک حذف شد");
        fetchSchedules();
      } else {
        showToast(await readServerError(res, "خطا در حذف تسک"));
      }
    } catch {
      showToast("خطا در حذف تسک");
    }
  }

  const tehranCurrentTime = normalizeClockTime((() => {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Tehran",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date());
      const h = parts.find((p) => p.type === "hour")?.value || "00";
      const m = parts.find((p) => p.type === "minute")?.value || "00";
      return `${h}:${m}`;
    } catch {
      return "00:00";
    }
  })());

  function isScheduleOverdue(s: ScheduleItem): boolean {
    if (s.status !== "ACTIVE" || s.isCompletedToday) return false;
    if (!isScheduleActiveOnDay(s.daysOfWeek)) return false;
    // A schedule that only starts later today (or in the future) is not overdue.
    if (s.startDate && new Date(s.startDate).getTime() > Date.now()) return false;
    // Compare zero-padded HH:mm strings consistently ("9:00" must not sort
    // after "10:00").
    return normalizeClockTime(s.targetTime) < normalizeClockTime(tehranCurrentTime);
  }

  // Per-row filter predicate; a group is shown when any of its rows matches.
  const matchesScheduleFilter = (s: ScheduleItem) => {
    if (statusFilter === "OVERDUE") {
      if (!isScheduleOverdue(s)) return false;
    } else if (statusFilter === "OFF_SCHEDULE") {
      if (!s.hasOffScheduleToday) return false;
    } else if (statusFilter !== "all" && s.status !== statusFilter) {
      return false;
    }

    if (categoryFilter !== "all") {
      if (categoryFilter === "vital") {
        if (!s.vitalType && s.category !== "vital" && s.category !== "dvt_care") return false;
      } else if (s.category !== categoryFilter) {
        return false;
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchTitle = s.title.toLowerCase().includes(q);
      const matchRecurrence = s.recurrenceText.toLowerCase().includes(q);
      const matchMed = s.medication?.nameFa?.toLowerCase().includes(q) ||
                       s.medication?.nameEn?.toLowerCase().includes(q);
      return matchTitle || matchRecurrence || matchMed;
    }
    return true;
  };

  // P3: rows sharing a groupId render as one card with a time chip per block;
  // ungrouped rows are their own single-row group.
  const scheduleGroups: ScheduleGroup[] = (() => {
    const buckets = new Map<string, ScheduleItem[]>();
    for (const schedule of schedules) {
      const key = schedule.groupId ? `group:${schedule.groupId}` : `single:${schedule.id}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(schedule);
      else buckets.set(key, [schedule]);
    }
    return Array.from(buckets.entries()).map(([key, rows]) => {
      const sortedRows = [...rows].sort((a, b) =>
        normalizeClockTime(a.targetTime).localeCompare(normalizeClockTime(b.targetTime))
      );
      return {
        key,
        groupId: sortedRows[0]?.groupId || null,
        rows: sortedRows,
        primary: sortedRows[0],
      };
    });
  })();

  const filteredGroups = scheduleGroups.filter((group) =>
    group.rows.some(matchesScheduleFilter)
  );

  const filteredAdhocSuggestions = adhocSuggestions.filter((s) => {
    if (
      adhocCategoryFilter !== "all" &&
      normalizeAdhocCategory(s.category) !== adhocCategoryFilter
    ) {
      return false;
    }
    if (adhocSearch.trim()) {
      const q = adhocSearch.toLowerCase().trim();
      const med = s.medicationId
        ? medications.find((item) => item.id === s.medicationId)
        : null;
      const vital = getAdhocVitalType(s.vitalType);
      return (
        s.title.toLowerCase().includes(q) ||
        Boolean(s.category && getAdhocCategoryLabel(s.category).toLowerCase().includes(q)) ||
        Boolean(vital?.title.toLowerCase().includes(q)) ||
        Boolean(med?.nameFa.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const adhocCategoryChips: Array<{ id: string; label: string; icon?: any }> = [
    { id: "all", label: "همه" },
    ...ADHOC_CATEGORIES.map((category) => ({
      id: category.id,
      label: category.label,
      icon: category.icon,
    })),
  ];

  const totalCount = schedules.length;
  const activeCount = schedules.filter((s) => s.status === "ACTIVE").length;
  const overdueCount = schedules.filter((s) => isScheduleOverdue(s)).length;
  const offScheduleCount = schedules.filter((s) => s.hasOffScheduleToday).length;
  const expiredCount = schedules.filter((s) => s.status === "EXPIRED").length;
  const inactiveCount = schedules.filter((s) => s.status === "INACTIVE").length;

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Toast Notification */}
      {toastMessage && (
        <div role="status" className="fixed top-20 left-1/2 -translate-x-1/2 z-[150] px-5 py-3 rounded-2xl bg-emerald-900/90 backdrop-blur-md text-white font-bold text-sm shadow-2xl flex items-center gap-2 border border-emerald-500/40">
          <Info className="w-4 h-4 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Overarching Main Tabs Switcher */}
      <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800/80 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 w-full sm:w-auto self-start">
        <button
          type="button"
          onClick={() => setMainTab("schedules")}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-black text-xs sm:text-sm transition ${
            mainTab === "schedules"
              ? "bg-white dark:bg-slate-900 text-care-700 dark:text-emerald-400 shadow-sm border border-slate-200/60 dark:border-slate-700"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          <span>فعالیت‌های زمان‌بندی‌شده</span>
          <span className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-bold ${
            mainTab === "schedules"
              ? "bg-care-50 dark:bg-emerald-950/60 text-care-700 dark:text-emerald-300"
              : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-400"
          }`}>
            {toPersianDigits(totalCount)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMainTab("adhoc");
            fetchAdhocSuggestions();
          }}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-black text-xs sm:text-sm transition ${
            mainTab === "adhoc"
              ? "bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm border border-slate-200/60 dark:border-slate-700"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
          }`}
        >
          <ClipboardPlus className="w-4 h-4" />
          <span className="hidden sm:inline">فعالیت پرتکرار</span>
          <span className="sm:hidden">پرتکرار</span>
          <span className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-bold ${
            mainTab === "adhoc"
              ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300"
              : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-400"
          }`}>
            {toPersianDigits(adhocSuggestions.length)}
          </span>
        </button>
      </div>

      {mainTab === "schedules" && (
        <>
          {/* Header & Main Action */}
          <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            {/* Top row: Title on right, Refresh button on top-left */}
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2.5 rounded-2xl bg-care-50 dark:bg-emerald-950/40 text-care-700 dark:text-emerald-400">
                  <CalendarClock className="w-6 h-6" />
                </div>
                <div>
                  <h1 className="text-xl font-black text-slate-900 dark:text-slate-100">لیست فعالیت‌ها</h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    تعریف و مدیریت فعالیت‌های درمانی، مراقبتی، دارویی و غذایی بیمار با زمان‌بندی دقیق
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={fetchSchedules}
                className="min-h-11 text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 flex items-center justify-center gap-1 flex-shrink-0 px-1 transition active:scale-95"
                title="بروزرسانی فعالیت‌ها"
                aria-label="بروزرسانی فعالیت‌ها"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>بروزرسانی</span>
              </button>
            </div>

            {/* Action buttons row */}
            {userRole === "ADMIN" ? (
              <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex-wrap">
                <button
                  onClick={openCreateModal}
                  className="px-5 py-2.5 rounded-2xl bg-care-600 hover:bg-care-700 text-white font-black text-xs shadow-lg shadow-care-600/30 flex items-center gap-2 transition active:scale-95"
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>فعالیت با زمان‌بندی</span>
                </button>

                <button
                  disabled={savingMealSlots}
                  onClick={async () => {
                    setPendingRemoval(null);
                    if (await fetchMealSlots()) setIsMealSlotsModalOpen(true);
                    else showToast("دریافت فهرست وعده‌ها ممکن نشد");
                  }}
                  className="px-4 py-2.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-950 dark:text-amber-200 border border-amber-200 dark:border-amber-800 font-bold text-xs flex items-center gap-1.5 transition active:scale-95"
                  title="مدیریت ساعات مرجع وعده‌های غذایی"
                >
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span className="hidden sm:inline">ساعات مرجع وعده‌ها</span>
                  <span className="sm:hidden">وعده‌ها</span>
                </button>

                <button
                  onClick={() => {
                    fetchAdhocSuggestions();
                    setMainTab("adhoc");
                  }}
                  className="px-4 py-2.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-950 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 font-bold text-xs flex items-center gap-1.5 transition active:scale-95"
                  title="مدیریت فعالیت‌های پرتکرار پرستار"
                >
                  <ClipboardPlus className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span className="hidden sm:inline">فعالیت پرتکرار</span>
                  <span className="sm:hidden">پرتکرار</span>
                </button>
              </div>
            ) : (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/80 rounded-2xl p-2.5 px-3.5 text-xs font-bold text-sky-800 dark:text-sky-300 flex items-center gap-2">
                  <Info className="w-4 h-4 flex-shrink-0 text-sky-600 dark:text-sky-400" />
                  <span>{userRole === "VIEWER" ? "دسترسی مشاهده‌کننده: فقط دسترسی مشاهده فعال است." : "دسترسی پرستار: حالت نظارت و بررسی فعال است (تعریف و حذف تسک در انحصار ادمین است)."}</span>
                </div>
              </div>
            )}
          </div>

      {/* Compact Statistics Row */}
      <div className="bg-white dark:bg-slate-900 px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-wrap items-center gap-3 sm:gap-5 text-xs font-bold text-slate-600 dark:text-slate-400">
        <div className="flex items-center gap-1.5">
          <span>کل فعالیت‌ها:</span>
          <span className="font-mono font-black text-slate-900 dark:text-slate-100">{toPersianDigits(totalCount)}</span>
        </div>
        <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
        <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
          <span>فعال:</span>
          <span className="font-mono font-black">{toPersianDigits(activeCount)}</span>
        </div>
        <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
        <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
          <span>معوقه امروز:</span>
          <span className="font-mono font-black">{toPersianDigits(overdueCount)}</span>
        </div>
        <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
        <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
          <span>خارج از نوبت امروز:</span>
          <span className="font-mono font-black">{toPersianDigits(offScheduleCount)}</span>
        </div>
        <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
        <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
          <span>پایان‌یافته:</span>
          <span className="font-mono font-black">{toPersianDigits(expiredCount)}</span>
        </div>
        <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
        <div className="flex items-center gap-1.5 text-slate-500">
          <span>غیرفعال:</span>
          <span className="font-mono font-black">{toPersianDigits(inactiveCount)}</span>
        </div>
      </div>

      {/* Filter and Search Bar (Status Tabs First in RTL, Search Input Follows) */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        {/* Status Tabs */}
        <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto flex-shrink-0">
          {[
            { id: "all", label: "همه" },
            { id: "ACTIVE", label: "فعال" },
            { id: "OVERDUE", label: "معوقه" },
            { id: "OFF_SCHEDULE", label: "خارج از نوبت" },
            { id: "EXPIRED", label: "پایان‌یافته" },
            { id: "INACTIVE", label: "غیرفعال" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id as any)}
              className={`px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition flex items-center gap-1 ${
                statusFilter === tab.id
                  ? tab.id === "OVERDUE"
                    ? "bg-rose-600 text-white shadow-xs"
                    : tab.id === "OFF_SCHEDULE"
                    ? "bg-amber-600 text-white shadow-xs"
                    : "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                  : tab.id === "OVERDUE" && overdueCount > 0
                  ? "text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  : tab.id === "OFF_SCHEDULE" && offScheduleCount > 0
                  ? "text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              <span>{tab.label}</span>
              {tab.id === "OVERDUE" && overdueCount > 0 && (
                <span className="mr-1 px-1.5 py-0.2 rounded-full text-[10px] bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 font-mono font-bold">
                  {toPersianDigits(overdueCount)}
                </span>
              )}
              {tab.id === "OFF_SCHEDULE" && offScheduleCount > 0 && (
                <span className="mr-1 px-1.5 py-0.2 rounded-full text-[10px] bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 font-mono font-bold">
                  {toPersianDigits(offScheduleCount)}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="جستجو در عنوان، نام دارو یا توضیحات فعالیت..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-4 pr-10 py-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 shadow-xs placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
      </div>

      {/* Category Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
        {[
          { id: "all", label: "تمام دسته‌ها" },
          { id: "medication", label: "دارویی", icon: Pill },
          { id: "vital", label: "سنجش‌ها و مراقبت بالینی", icon: Activity },
          { id: "meal", label: "غذا و میان‌وعده", icon: Utensils },
          { id: "routine", label: "روتین و عمومی", icon: Clock },
        ].map((cat) => {
          const Icon = cat.icon;
          const isActive = categoryFilter === cat.id;
          return (
            <button
              key={cat.id}
              onClick={() => setCategoryFilter(cat.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                isActive
                  ? "bg-care-700 text-white shadow-sm"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              {Icon && <Icon className="w-3.5 h-3.5" />}
              <span>{cat.label}</span>
            </button>
          );
        })}
      </div>

      {/* Schedules List */}
      <div className="space-y-3">
        {filteredGroups.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
            <CalendarClock className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <p className="font-bold text-sm text-slate-700 dark:text-slate-300">هیچ تسکی با این مشخصات یافت نشد.</p>
            <button
              onClick={openCreateModal}
              className="mt-4 px-4 py-2 rounded-xl bg-care-50 dark:bg-emerald-950/40 text-care-800 dark:text-emerald-300 font-bold text-xs hover:bg-care-100 dark:hover:bg-emerald-900/50 transition inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>ایجاد تسک جدید</span>
            </button>
          </div>
        ) : (
          filteredGroups.map((group) => {
            const s = group.primary;
            const groupRows = group.rows;
            const isGrouped = Boolean(group.groupId) && groupRows.length > 1;
            const isMed = s.category === "medication";
            const isDvt = s.category === "dvt_care";
            const isMeal = s.category === "meal";
            // A group card reads as ACTIVE while at least one of its rows runs.
            const displayStatus: ScheduleItem["status"] = groupRows.some((row) => row.status === "ACTIVE")
              ? "ACTIVE"
              : groupRows.some((row) => row.status === "EXPIRED")
              ? "EXPIRED"
              : "INACTIVE";
            const groupIsActive = groupRows.every((row) => row.isActive);
            const groupCompletedCount = groupRows.reduce(
              (sum, row) => sum + row.completedTodayCount,
              0
            );
            const groupHasCompletion = groupRows.some((row) => row.isCompletedToday);
            const groupOffScheduleLogs = groupRows.flatMap((row) => row.offScheduleLogsToday || []);
            // One summary line per member block, from each row’s own data.
            const blockSummaryLines = groupRows.map((row) => ({
              id: row.id,
              text: scheduleBlockSummary(row, mealSlots),
            }));

            return (
              <div
                key={group.key}
                className={`bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border-2 transition shadow-xs hover:shadow-md ${
                  displayStatus === "ACTIVE"
                    ? "border-slate-200/90 dark:border-slate-800"
                    : displayStatus === "EXPIRED"
                    ? "border-amber-200 dark:border-amber-900/50 bg-amber-50/30 dark:bg-amber-950/20 opacity-80"
                    : "border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 opacity-60"
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  {/* Left: Time and info */}
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    {/* Time chips: one per block of the group */}
                    <div className="flex flex-wrap items-center gap-1 flex-shrink-0 max-w-[7.5rem]">
                      {groupRows.map((row) => (
                        <span
                          key={row.id}
                          className={`px-2 py-1.5 rounded-xl font-mono text-xs font-black flex items-center justify-center ${
                            row.status === "ACTIVE"
                              ? "bg-slate-900 dark:bg-slate-800 text-white"
                              : "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                          }`}
                          title={row.isCompletedToday ? "امروز انجام شده" : undefined}
                        >
                          {toPersianDigits(row.targetTime)}
                        </span>
                      ))}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-sm font-black text-slate-900 dark:text-slate-100 leading-snug">
                          {s.title}
                        </h2>

                        {isGrouped && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 font-bold text-[10px]">
                            <Clock className="w-3 h-3" />
                            {toPersianDigits(groupRows.length)} نوبت
                          </span>
                        )}

                        {/* Status Badge */}
                        {displayStatus === "ACTIVE" && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold text-[10px]">
                            فعال در برنامه
                          </span>
                        )}
                        {displayStatus === "EXPIRED" && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 font-bold text-[10px]">
                            پایان دوره
                          </span>
                        )}
                        {displayStatus === "INACTIVE" && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-[10px]">
                            غیرفعال
                          </span>
                        )}

                        {/* Category tag */}
                        {s.vitalType ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-bold text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                            {s.vitalType === "blood_sugar" && "🩸 قند خون"}
                            {s.vitalType === "blood_pressure" && "🩺 فشار خون"}
                            {s.vitalType === "urine_output" && "⚡ ادرار سوند"}
                            {s.vitalType === "water_intake" && "💧 آب و مایعات"}
                            {s.vitalType === "dvt_care" &&
                              `⏱️ مراقبت DVT${formatDvtLegSide(s.legSide) ? ` · ${formatDvtLegSide(s.legSide)}` : ""}`}
                            {s.vitalType === "bowel_movement" && "😊 کارکرد روده"}
                            {s.vitalType === "laxative" && "💊 داروی ملین"}
                            {s.vitalType === "clinical_photo" && "📷 تصویر بالینی"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-semibold text-[10px]">
                            {isMed ? "دارو" : isDvt ? "مراقبت/DVT" : isMeal ? "غذا/اسموتی" : "روتین"}
                          </span>
                        )}

                        {/* Requires Note badge */}
                        {s.requiresNote && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 border border-sky-200 dark:border-sky-800 font-bold text-[10px]">
                            <FileText className="w-3 h-3 text-sky-700 dark:text-sky-400" />
                            نیاز به ثبت گزارش
                          </span>
                        )}
                      </div>

                      {/* Recurrence: one compact line per block (grouped cards
                          list every member, single cards list their one block) */}
                      <div className="mt-1 flex items-center gap-2 text-xs font-bold text-care-800 dark:text-emerald-400 flex-wrap">
                        <div className="flex flex-col gap-0.5 min-w-0">
                          {blockSummaryLines.map((line) => (
                            <span key={line.id} className="flex items-start gap-1 leading-relaxed">
                              <RefreshCw className="w-3 h-3 mt-0.5 shrink-0 text-care-600 dark:text-emerald-400" />
                              <span className="break-words">{line.text}</span>
                            </span>
                          ))}
                        </div>

                        {groupHasCompletion && (
                          <span className="text-emerald-700 dark:text-emerald-400 flex items-center gap-1 text-[11px]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            امروز انجام شده ({toPersianDigits(groupCompletedCount)} بار)
                          </span>
                        )}
                      </div>

                      {/* Medication metadata & Prescription info if any */}
                      {(s.medication?.boxNumber || (isMed && (s.prescription?.doctorName || s.prescription?.notes))) && (
                        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                          {s.medication?.boxNumber && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[11px] font-bold">
                              کد {toPersianDigits(s.medication.boxNumber)}
                            </span>
                          )}
                          {s.medication?.stockCount !== undefined && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              موجودی: {toPersianDigits(s.medication.stockCount)} عدد
                            </span>
                          )}
                          {isMed && s.prescription?.doctorName && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              • پزشک: {s.prescription.doctorName}
                            </span>
                          )}
                          {isMed && s.prescription?.notes && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md">
                              • {s.prescription.notes}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Off-schedule medication completions today */}
                      {groupOffScheduleLogs.length > 0 && (
                        <div className="mt-2 p-2.5 rounded-2xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 space-y-1.5">
                          {groupOffScheduleLogs.map((log) => (
                            <div
                              key={log.id}
                              className="flex items-center gap-2 flex-wrap text-[11px] text-amber-950 dark:text-amber-200"
                            >
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-200/80 dark:bg-amber-900/70 text-amber-950 dark:text-amber-100 font-black">
                                <AlertTriangle className="w-3 h-3 text-amber-700 dark:text-amber-300" />
                                {formatOffScheduleBadge(log.offScheduleMinutes)}
                              </span>
                              <span className="font-mono font-bold">
                                برنامه {toPersianDigits(log.occurrenceTime)} ← انجام {formatJalaliTime(log.completedAt)}
                              </span>
                              <span className="text-amber-800 dark:text-amber-300 font-semibold">
                                • {log.nurseName}
                              </span>
                              {log.notes && (
                                <span className="text-amber-900/80 dark:text-amber-300/90 truncate max-w-xs">
                                  ({log.notes})
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Actions */}
                  {userRole === "ADMIN" ? (
                    <div className="flex items-center gap-2 self-end sm:self-center">
                      {/* Toggle Active Button */}
                      <button
                        type="button"
                        onClick={() => toggleActiveGroup(group)}
                        aria-pressed={groupIsActive}
                        aria-label={groupIsActive ? "غیرفعال کردن موقت فعالیت" : "فعال‌سازی مجدد فعالیت"}
                        className={`min-h-11 p-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 transition ${
                          groupIsActive
                            ? "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                            : "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                        }`}
                        title={groupIsActive ? "غیرفعال کردن موقت" : "فعال‌سازی مجدد"}
                      >
                        <Power className="w-4 h-4" />
                        <span className="text-[11px]">{groupIsActive ? "غیرفعال" : "فعال‌سازی"}</span>
                      </button>

                      {/* Edit Button */}
                      <button
                        type="button"
                        onClick={() => openEditModal(s)}
                        aria-label="ویرایش زمان‌بندی"
                        className="inline-flex items-center justify-center min-w-11 min-h-11 p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition"
                        title="ویرایش زمان‌بندی"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>

                      {/* Delete Button */}
                      <button
                        type="button"
                        onClick={() => handleDeleteGroup(group)}
                        aria-label="حذف کامل تسک"
                        className="inline-flex items-center justify-center min-w-11 min-h-11 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-600 dark:text-rose-400 transition"
                        title="حذف کامل تسک"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 self-end sm:self-center">
                      <span className={`px-2.5 py-1 rounded-xl text-[11px] font-bold ${
                        groupIsActive
                          ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
                          : "bg-slate-100 dark:bg-slate-800 text-slate-500"
                      }`}>
                        {groupIsActive ? "فعال" : "غیرفعال"}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
        </>
      )}

      {/* DEDICATED TAB: Recurring Activities (formerly ad-hoc suggestions) */}
      {mainTab === "adhoc" && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {/* Recurring activities header banner */}
          <div className="bg-gradient-to-r from-indigo-50 via-white to-slate-50 dark:from-indigo-950/40 dark:via-slate-900 dark:to-slate-900 p-5 sm:p-6 rounded-3xl border border-indigo-100 dark:border-indigo-900/50 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center flex-shrink-0 shadow-lg shadow-indigo-600/30">
                <ClipboardPlus className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100">
                  مدیریت فعالیت‌های پرتکرار
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  این‌ها با زدن + در موبایل پرستار نمایش داده می‌شوند
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-center flex-wrap">
              {userRole === "ADMIN" && (
                <button
                  type="button"
                  onClick={openCreateSuggestionModal}
                  className="px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-lg shadow-indigo-600/30 flex items-center gap-2 transition active:scale-95"
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>افزودن فعالیت پرتکرار</span>
                </button>
              )}
              <button
                onClick={fetchAdhocSuggestions}
                className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center gap-1.5 transition hover:bg-indigo-50 dark:hover:bg-indigo-950/50 active:scale-95 shadow-2xs"
              >
                <RefreshCw className={"w-3.5 h-3.5" + (loadingSuggestions ? " animate-spin" : "")} />
                <span>بروزرسانی</span>
              </button>
            </div>
          </div>

          {userRole !== "ADMIN" && (
            <div className="bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/80 rounded-2xl p-3 px-4 text-xs font-bold text-sky-800 dark:text-sky-300 flex items-center gap-2">
              <Info className="w-4 h-4 flex-shrink-0 text-sky-600 dark:text-sky-400" />
              <span>دسترسی مشاهده‌کننده / پرستار: فقط مشاهده فعالیت‌های پرتکرار مجاز است (تعریف و حذف در انحصار مدیر است).</span>
            </div>
          )}

          {/* Category chips & search */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
              {adhocCategoryChips.map((cat) => {
                const Icon = cat.icon;
                const count =
                  cat.id === "all"
                    ? adhocSuggestions.length
                    : adhocSuggestions.filter(
                        (item) => normalizeAdhocCategory(item.category) === cat.id
                      ).length;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setAdhocCategoryFilter(cat.id)}
                    className={"px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition flex items-center gap-1.5 " + (adhocCategoryFilter === cat.id ? "bg-indigo-600 text-white shadow-xs" : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800")}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5" />}
                    <span>{cat.label}</span>
                    <span className={"px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold " + (adhocCategoryFilter === cat.id ? "bg-white/20 text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-500")}>
                      {toPersianDigits(count)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="جستجو در فعالیت‌های پرتکرار..."
                value={adhocSearch}
                onChange={(e) => setAdhocSearch(e.target.value)}
                className="w-full pl-3 pr-10 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 shadow-2xs"
              />
            </div>
          </div>

          {/* Recurring activities list */}
          {loadingSuggestions ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-600 dark:text-indigo-400" />
              <span className="text-xs font-bold">در حال بارگذاری فعالیت‌های پرتکرار...</span>
            </div>
          ) : filteredAdhocSuggestions.length === 0 ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700">
              <ClipboardPlus className="w-8 h-8 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
              <p className="text-xs font-bold">هیچ فعالیت پرتکراری با این فیلتر یافت نشد.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredAdhocSuggestions.map((sug) => {
                const cat = getAdhocCategory(sug.category);
                const CatIcon = cat.icon;
                const vital = getAdhocVitalType(sug.vitalType);
                const VitalIcon = vital?.icon;
                const med = sug.medicationId
                  ? medications.find((item) => item.id === sug.medicationId)
                  : null;
                return (
                  <div
                    key={sug.id}
                    className={"bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border-2 transition shadow-xs hover:shadow-md " + (sug.isActive ? "border-slate-200/90 dark:border-slate-800" : "border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 opacity-60")}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <div className={"w-11 h-11 rounded-2xl border flex items-center justify-center flex-shrink-0 " + cat.softClass}>
                          {VitalIcon ? <VitalIcon className="w-5 h-5" /> : <CatIcon className="w-5 h-5" />}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 leading-snug">
                              {sug.title}
                            </h3>
                            <span className={"inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border font-bold text-[10px] " + cat.badgeClass}>
                              <CatIcon className="w-3 h-3" />
                              {cat.label}
                            </span>
                            {sug.requiresNote && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 border border-sky-200 dark:border-sky-800 font-bold text-[10px]">
                                <FileText className="w-3 h-3 text-sky-700 dark:text-sky-400" />
                                نیاز به ثبت گزارش
                              </span>
                            )}
                            {sug.isActive ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold text-[10px]">
                                فعال
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-[10px]">
                                غیرفعال
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 flex items-center gap-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 flex-wrap">
                            {vital && (
                              <span>
                                {"پارامتر بالینی: " + vital.title + (vital.id === "dvt_care" && formatDvtLegSide(sug.legSide) ? " · " + formatDvtLegSide(sug.legSide) : "")}
                              </span>
                            )}
                            {!vital && med && (
                              <span>
                                {"داروی متصل: " + (med.boxNumber ? "کد " + toPersianDigits(med.boxNumber) + " - " : "") + med.nameFa}
                              </span>
                            )}
                            {!vital && !med && sug.category === "meal" && (
                              <span>اتصال به دستور/اسموتی بیمار</span>
                            )}
                            {!vital && !med && sug.category !== "meal" && (
                              <span>بدون پارامتر بالینی</span>
                            )}
                            {sug.defaultNotes && (
                              <span className="text-slate-400 dark:text-slate-500 truncate max-w-full">
                                {" • " + sug.defaultNotes}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {userRole === "ADMIN" && (
                        <div className="flex items-center gap-2 self-end sm:self-center flex-shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleSuggestionActive(sug)}
                            aria-pressed={sug.isActive}
                            aria-label={sug.isActive ? "غیرفعال کردن موقت فعالیت پرتکرار" : "فعال‌سازی مجدد فعالیت پرتکرار"}
                            className={"min-h-11 p-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 transition " + (sug.isActive ? "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700" : "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50")}
                            title={sug.isActive ? "غیرفعال کردن موقت" : "فعال‌سازی مجدد"}
                          >
                            <Power className="w-4 h-4" />
                            <span className="text-[11px]">{sug.isActive ? "غیرفعال" : "فعال‌سازی"}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditSuggestionModal(sug)}
                            aria-label="ویرایش فعالیت پرتکرار"
                            className="inline-flex items-center justify-center min-w-11 min-h-11 p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition"
                            title="ویرایش فعالیت پرتکرار"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteSuggestion(sug)}
                            aria-label="حذف فعالیت پرتکرار"
                            className="inline-flex items-center justify-center min-w-11 min-h-11 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-600 dark:text-rose-400 transition"
                            title="حذف فعالیت پرتکرار"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Recurring Activity Modal (create/edit — same shell as nurse + modal, no scheduling fields) */}
      {isAdhocModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setIsAdhocModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="adhoc-modal-title"
            className="bg-white dark:bg-slate-900 w-full max-w-xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">
                  <ClipboardPlus className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="adhoc-modal-title" className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100">
                    {editingSuggestion ? "ویرایش فعالیت پرتکرار" : "تعریف فعالیت پرتکرار جدید"}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    این فعالیت در لیست + پرستار نمایش داده می‌شود؛ بدون زمان‌بندی و تکرار.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAdhocModalOpen(false)}
                aria-label="بستن پنجره فعالیت پرتکرار"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-300 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveSuggestion} className="flex-1 flex flex-col min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                {/* Category selector */}
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                    دسته‌بندی فعالیت:
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {ADHOC_CATEGORIES.map((cat) => {
                      const Icon = cat.icon;
                      const isSelected = adhocFormCategory === cat.id;
                      return (
                        <button
                          type="button"
                          key={cat.id}
                          onClick={() => handleSuggestionCategoryChange(cat.id)}
                          className={"p-2.5 rounded-2xl border-2 font-bold text-xs flex items-center justify-center gap-1.5 transition " + (isSelected ? "bg-indigo-50 dark:bg-indigo-950/40 border-indigo-600 dark:border-indigo-500 text-indigo-900 dark:text-indigo-200 shadow-xs" : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800")}
                        >
                          <Icon className={"w-4 h-4 " + (isSelected ? "text-indigo-600 dark:text-indigo-400" : "text-slate-400")} />
                          <span>{cat.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Vital clinical parameter grid */}
                {adhocFormCategory === "vital" && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/90 dark:border-slate-700 space-y-2">
                    <label className="block text-xs font-black text-slate-800 dark:text-slate-200">
                      پارامتر بالینی (فرم تخصصی پرستار): <span className="text-rose-500">*</span>
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {ADHOC_VITAL_TYPES.map((item) => {
                        const Icon = item.icon;
                        const isSelected = adhocFormVitalType === item.id;
                        return (
                          <button
                            type="button"
                            key={item.id}
                            onClick={() => handleSuggestionVitalSelect(item.id)}
                            className={"p-2.5 rounded-2xl border-2 text-right flex items-center justify-between transition " + (isSelected ? item.color + " ring-2 ring-slate-800 dark:ring-emerald-400 shadow-xs font-black" : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60")}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-black">{item.title}</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-medium truncate">{item.desc}</div>
                            </div>
                            <div className={"w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mr-2 " + item.iconBg}>
                              <Icon className="w-4 h-4" />
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {adhocFormVitalType === "dvt_care" && (
                      <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-700/80 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-black text-teal-900 dark:text-teal-200 flex items-center gap-1.5">
                            <Lock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                            سمت پای هدف در این فعالیت:
                          </label>
                          <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                            {adhocFormLegSide === "both" ? "انتخاب توسط پرستار" : "قفل برای پرستار"}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              { id: "right", label: "پای راست" },
                              { id: "left", label: "پای چپ" },
                              { id: "both", label: "هر دو پا" },
                            ] as const
                          ).map((opt) => {
                            const active = adhocFormLegSide === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setAdhocFormLegSide(opt.id)}
                                className={`min-h-11 px-3 py-2 rounded-xl border-2 text-xs font-black transition ${
                                  active
                                    ? "bg-teal-600 border-teal-600 text-white shadow-sm shadow-teal-600/25"
                                    : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-teal-400 dark:hover:border-teal-600"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-relaxed">
                          در حالت «پای راست» یا «پای چپ»، سمت پا هنگام شروع تایمر برای پرستار قفل می‌شود تا اشتباه ثبت نشود.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Medication selector */}
                {adhocFormCategory === "medication" && (
                  <div className="p-3.5 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/50 space-y-2">
                    <label className="block text-xs font-black text-indigo-950 dark:text-indigo-200">
                      انتخاب از لیست داروها (اجباری - کسر اتوماتیک موجودی): <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={adhocFormMedicationId}
                      onChange={(e) => handleSuggestionMedicationSelect(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">-- لطفاً یک دارو از لیست انتخاب کنید --</option>
                      {medications.map((med) => (
                        <option key={med.id} value={med.id}>
                          {med.boxNumber ? "[کد " + toPersianDigits(med.boxNumber) + "] " : ""}{med.nameFa} {med.dosage ? "(" + med.dosage + ")" : ""}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      با هر بار ثبت این فعالیت توسط پرستار، ۱ عدد از موجودی این دارو کسر خواهد شد.
                    </p>
                  </div>
                )}

                {/* Meal / smoothie selector */}
                {adhocFormCategory === "meal" && recipes.length > 0 && (
                  <div className="p-3.5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 space-y-2">
                    <label className="block text-xs font-black text-amber-950 dark:text-amber-200">
                      انتخاب از اسموتی‌ها و دستورهای غذایی بیمار:
                    </label>
                    <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-0.5">
                      {recipes.map((recipe) => {
                        const key = recipe.type + ":" + recipe.id;
                        const isSelected = adhocFormMealRelation === key;
                        return (
                          <button
                            type="button"
                            key={key}
                            onClick={() => {
                              setAdhocFormMealRelation(key);
                              setAdhocFormTitle("میان‌وعده: " + recipe.title);
                            }}
                            className={"px-3 py-1.5 rounded-xl text-xs font-bold transition " + (isSelected ? "bg-amber-600 text-white shadow-xs" : "bg-white dark:bg-slate-800 text-amber-950 dark:text-amber-200 border border-amber-200 dark:border-amber-800 hover:bg-amber-100/70 dark:hover:bg-amber-900/40")}
                          >
                            {recipe.type === "smoothie" ? "🥤 " : "🥣 "}
                            {recipe.title}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Final title */}
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                    عنوان نهایی فعالیت: <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={adhocFormTitle}
                    onChange={(e) => setAdhocFormTitle(e.target.value)}
                    placeholder="مثلاً: سنجش قند خون ناشتا، تعویض پانسمان موضعی، میان‌وعده اضافه..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-indigo-500 text-xs font-bold outline-none transition"
                  />
                </div>

                {/* Default notes */}
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                    توضیح پیش‌فرض (برای نمایش به پرستار):
                  </label>
                  <textarea
                    rows={2}
                    value={adhocFormDefaultNotes}
                    onChange={(e) => setAdhocFormDefaultNotes(e.target.value)}
                    placeholder="مثلاً: قبل از سنجش، بیمار ناشتا باشد یا پانسمان با محلول سالین شست‌وشو شود..."
                    className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-indigo-500 text-xs font-medium outline-none transition"
                  />
                </div>

                {/* Requires note */}
                <div className="p-3.5 rounded-2xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/50 flex items-center justify-between">
                  <label className="flex items-center gap-2.5 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={adhocFormRequiresNote}
                      onChange={(e) => setAdhocFormRequiresNote(e.target.checked)}
                      className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    <div>
                      <span className="text-xs font-black text-sky-950 dark:text-sky-200">
                        نیاز به ثبت گزارش / توضیحات پرستار هنگام انجام دارد
                      </span>
                      <p className="text-[10px] text-sky-800 dark:text-sky-400 mt-0.5 leading-relaxed">
                        با تایید پرستار، ثبت توضیح برای این فعالیت الزامی می‌شود.
                      </p>
                    </div>
                  </label>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-sky-200/80 dark:bg-sky-900/60 text-sky-950 dark:text-sky-200 flex-shrink-0">
                    {adhocFormRequiresNote ? "الزامی" : "اختیاری"}
                  </span>
                </div>
              </div>

              {/* Modal footer */}
              <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAdhocModalOpen(false)}
                  className="min-h-11 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={adhocSaving}
                  className="min-h-11 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-lg shadow-indigo-600/30 active:scale-95 transition flex items-center justify-center gap-1.5"
                >
                  {adhocSaving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <Check className="w-4 h-4 stroke-[3]" />
                  <span>{adhocSaving ? "در حال ذخیره..." : editingSuggestion ? "ذخیره تغییرات" : "افزودن فعالیت پرتکرار"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modern Task Modal (Add / Edit) */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-modal-title"
            className="bg-white dark:bg-slate-900 w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header (Fixed at top) */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-care-100 dark:bg-emerald-950/60 text-care-800 dark:text-emerald-300">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="task-modal-title" className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100">
                    {editingSchedule ? "ویرایش زمان‌بندی تسک" : "تعریف تسک مراقبتی جدید"}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    تنظیم ساعت، دوره تکرار و تاریخ پایان اقدام
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="بستن پنجره تسک"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-300 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {/* Scrollable Form Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 sm:space-y-5">
                {/* Category selector */}
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                    دسته‌بندی اقدام:
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { id: "vital", label: "سنجش بالینی", icon: Activity },
                      { id: "medication", label: "دارویی", icon: Pill },
                      { id: "meal", label: "غذا و میان‌وعده", icon: Utensils },
                      { id: "routine", label: "عمومی / سایر", icon: Clock },
                    ].map((cat) => {
                      const Icon = cat.icon;
                      const isSelected = formCategory === cat.id;
                      return (
                        <button
                          type="button"
                          key={cat.id}
                          onClick={() => {
                            if (formCategory !== cat.id) {
                              setFormTitle(""); // Reset title on tab switch!
                            }
                            setFormCategory(cat.id as any);
                            if (cat.id !== "vital") {
                              setFormVitalType(null);
                            }
                          }}
                          className={`p-2.5 rounded-2xl border-2 font-bold text-xs flex items-center justify-center gap-1.5 transition ${
                            isSelected
                              ? "bg-care-50 dark:bg-emerald-950/40 border-care-600 dark:border-emerald-500 text-care-900 dark:text-emerald-200 shadow-xs"
                              : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                          }`}
                        >
                          <Icon className={`w-4 h-4 ${isSelected ? "text-care-600 dark:text-emerald-400" : "text-slate-400"}`} />
                          <span>{cat.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Clinical Parameter Selector (matching QuickActionFAB cards from screenshot) */}
                {formCategory === "vital" && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/90 dark:border-slate-700 space-y-2">
                    <label className="block text-xs font-black text-slate-800 dark:text-slate-200">
                      انتخاب پارامتر بالینی (نوع ثبت مستقیم در تایم‌لاین پرستار):
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {[
                        {
                          id: "blood_sugar",
                          title: "قند خون",
                          desc: "ناشتا / ۲ ساعته / کیپد",
                          defaultTitle: "سنجش قند خون",
                          defaultMeal: "FASTING",
                          icon: Heart,
                          color: "border-rose-300 bg-rose-50 text-rose-950 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800",
                          iconBg: "bg-rose-500 text-white",
                        },
                        {
                          id: "blood_pressure",
                          title: "فشار خون",
                          desc: "سیستول / دیاستول",
                          defaultTitle: "سنجش فشار خون",
                          defaultMeal: "NONE",
                          icon: Stethoscope,
                          color: "border-purple-300 bg-purple-50 text-purple-950 dark:bg-purple-950/40 dark:text-purple-200 dark:border-purple-800",
                          iconBg: "bg-purple-500 text-white",
                        },
                        {
                          id: "urine_output",
                          title: "تخلیه ادرار سوند",
                          desc: "سی سی + رنگ",
                          defaultTitle: "تخلیه ادرار سوند",
                          defaultMeal: "NONE",
                          icon: Activity,
                          color: "border-amber-300 bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800",
                          iconBg: "bg-amber-500 text-white",
                        },
                        {
                          id: "water_intake",
                          title: "آب و مایعات",
                          desc: "استکان / لیوان / ماگ",
                          defaultTitle: "ثبت مصرف آب و مایعات",
                          defaultMeal: "NONE",
                          icon: Droplets,
                          color: "border-sky-300 bg-sky-50 text-sky-950 dark:bg-sky-950/40 dark:text-sky-200 dark:border-sky-800",
                          iconBg: "bg-sky-500 text-white",
                        },
                        {
                          id: "dvt_care",
                          title: "مراقبت پا (DVT)",
                          desc: "تایمر بالا بردن پا",
                          defaultTitle: "مراقبت DVT و بالا بردن پا",
                          defaultMeal: "NONE",
                          icon: Timer,
                          color: "border-teal-300 bg-teal-50 text-teal-950 dark:bg-teal-950/40 dark:text-teal-200 dark:border-teal-800",
                          iconBg: "bg-teal-600 text-white",
                        },
                        {
                          id: "bowel_movement",
                          title: "کارکرد روده (اجابت مزاج)",
                          desc: "+۱ / +۲ / نرمال",
                          defaultTitle: "کنترل اجابت مزاج / کارکرد روده",
                          defaultMeal: "NONE",
                          icon: Smile,
                          color: "border-orange-300 bg-orange-50 text-orange-950 dark:bg-orange-950/40 dark:text-orange-200 dark:border-orange-800",
                          iconBg: "bg-orange-500 text-white",
                        },
                        {
                          id: "laxative",
                          title: "مصرف داروی ملین",
                          desc: "شیاف / شربت / پیدرولاکس",
                          defaultTitle: "تجویز و مصرف داروی ملین",
                          defaultMeal: "NONE",
                          icon: Pill,
                          color: "border-purple-300 bg-purple-50 text-purple-950 dark:bg-purple-950/40 dark:text-purple-200 dark:border-purple-800",
                          iconBg: "bg-purple-600 text-white",
                        },
                        {
                          id: "clinical_photo",
                          title: "ثبت تصویر یا یادداشت بالینی",
                          desc: "عکس پا/DVT، قرمزی پوست، رویداد",
                          defaultTitle: "بررسی بالینی و ثبت عکس",
                          defaultMeal: "NONE",
                          icon: Camera,
                          color: "border-emerald-300 bg-emerald-50 text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800",
                          iconBg: "bg-emerald-600 text-white",
                        },
                      ].map((item) => {
                        const Icon = item.icon;
                        const isSelected = formVitalType === item.id;
                        return (
                          <button
                            type="button"
                            key={item.id}
                            onClick={() => {
                              setFormVitalType(item.id);
                              setFormCategory("vital");
                              if (!formTitle || formTitle.startsWith("سنجش") || formTitle.startsWith("تخلیه") || formTitle.startsWith("ثبت") || formTitle.startsWith("مراقبت") || formTitle.startsWith("بررسی")) {
                                setFormTitle(item.defaultTitle);
                              }
                              if (item.defaultMeal !== "NONE") {
                                setFormMealRelation(item.defaultMeal);
                              }
                            }}
                            className={`p-2.5 rounded-2xl border-2 text-right flex items-center justify-between transition ${
                              isSelected
                                ? `${item.color} ring-2 ring-slate-800 dark:ring-emerald-400 shadow-xs font-black`
                                : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-black">{item.title}</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-medium truncate">{item.desc}</div>
                            </div>
                            <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mr-2 ${item.iconBg}`}>
                              <Icon className="w-4 h-4" />
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {formVitalType === "dvt_care" && (
                      <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-700/80 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-black text-teal-900 dark:text-teal-200 flex items-center gap-1.5">
                            <Lock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                            سمت پای هدف در این فعالیت:
                          </label>
                          <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                            {formLegSide === "both" ? "انتخاب توسط پرستار" : "قفل برای پرستار"}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              { id: "right", label: "پای راست" },
                              { id: "left", label: "پای چپ" },
                              { id: "both", label: "هر دو پا" },
                            ] as const
                          ).map((opt) => {
                            const active = formLegSide === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setFormLegSide(opt.id)}
                                className={`min-h-11 px-3 py-2 rounded-xl border-2 text-xs font-black transition ${
                                  active
                                    ? "bg-teal-600 border-teal-600 text-white shadow-sm shadow-teal-600/25"
                                    : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-teal-400 dark:hover:border-teal-600"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-relaxed">
                          در حالت «پای راست» یا «پای چپ»، سمت پا هنگام شروع تایمر برای پرستار قفل می‌شود تا اشتباه ثبت نشود.
                        </p>
                      </div>
                    )}
                  </div>
                )}

              {/* Medication Selector & Prescription Info if category is medication */}
              {formCategory === "medication" && (() => {
                const activeMedOptions = medications.filter(
                  (m) => m.isActive || m.id === formMedicationId
                );
                const selectedMed = medications.find((m) => m.id === formMedicationId);
                const hasExistingActiveRx = Boolean(
                  selectedMed &&
                    (selectedMed.prescriptions?.some((p) => p.isActive) ||
                      selectedMed.schedules?.some((sc) => sc.isActive))
                );
                const discontinueCandidates = medications.filter(
                  (m) => m.isActive && m.id !== formMedicationId
                );

                return (
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label className="block text-xs font-black text-slate-700 dark:text-slate-300">
                          انتخاب دارو از لیست داروهای بیمار: <span className="text-rose-500">*</span>
                        </label>
                        <Link
                          href="/medications"
                          className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          دارو در لیست نیست؟ تعریف داروی جدید
                        </Link>
                      </div>
                      <select
                        value={formMedicationId}
                        required
                        onChange={(e) => handleMedicationSelect(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 shadow-xs"
                      >
                        <option value="">-- انتخاب دارو از لیست (الزامی) --</option>
                        {activeMedOptions.map((m) => (
                          <option key={m.id} value={m.id} disabled={!m.isActive}>
                            {m.boxNumber ? `[کد ${toPersianDigits(m.boxNumber)}] ` : ""}
                            {m.nameFa}
                            {m.dosage ? ` - ${m.dosage}` : ""}
                            {!m.isActive ? " (متوقف‌شده)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>

                    {!editingSchedule && hasExistingActiveRx && (
                      <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200 text-xs font-bold flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          این دارو هم‌اکنون نسخه و زمان‌بندی فعال دارد؛ با ثبت این فرم، نسخه و نوبت‌های قبلی به‌طور خودکار بسته و این نسخه جایگزین می‌شود.
                        </span>
                      </div>
                    )}

                    {/* Section 1: Prescription Info (اطلاعات نسخه پزشک معالج) */}
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                      <h3 className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5 pb-1 border-b border-slate-200 dark:border-slate-700">
                        <span className="w-2 h-2 rounded-full bg-indigo-600" />
                        <span>۱. اطلاعات نسخه پزشک معالج</span>
                      </h3>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                            نام پزشک تجویزکننده:
                          </label>
                          <input
                            type="text"
                            value={formRxDoctorName}
                            onChange={(e) => setFormRxDoctorName(e.target.value)}
                            placeholder="نام پزشک معالج..."
                            className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                            تاریخ تجویز نسخه:
                          </label>
                          <JalaliDatePicker
                            value={formRxPrescribedAt}
                            onChange={setFormRxPrescribedAt}
                            ariaLabel="تاریخ تجویز نسخه"
                            placeholder="انتخاب تاریخ"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                          توضیحات و نکات نسخه / دستور مصرف بالینی:
                        </label>
                        <input
                          type="text"
                          value={formRxNotes}
                          onChange={(e) => setFormRxNotes(e.target.value)}
                          placeholder="مثلاً مصرف بعد از غذا، پیگیری آزمایش پس از ۲ هفته..."
                          className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                        />
                      </div>

                      {editingSchedule && (
                        <label className="flex items-center gap-2 cursor-pointer pt-1">
                          <input
                            type="checkbox"
                            checked={formRxReplacePrevious}
                            onChange={(e) => setFormRxReplacePrevious(e.target.checked)}
                            className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            ثبت به عنوان نسخه جدید و بستن نسخه قبلی (در حالت خاموش، نسخه فعلی درجا ویرایش می‌شود)
                          </span>
                        </label>
                      )}
                    </div>

                    {/* Section 3: Medication Replacement Options */}
                    {discontinueCandidates.length > 0 && (
                      <div className="p-3.5 rounded-2xl bg-rose-50/60 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/50 space-y-2.5">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={formDiscontinuePrevious}
                            onChange={(e) => setFormDiscontinuePrevious(e.target.checked)}
                            className="w-4 h-4 rounded text-rose-600 focus:ring-rose-500"
                          />
                          <span className="text-xs font-black text-rose-950 dark:text-rose-200">
                            این نسخه داروی دیگری را متوقف/جایگزین می‌کند
                          </span>
                        </label>

                        {formDiscontinuePrevious && (
                          <div className="pt-2 border-t border-rose-200/60 dark:border-rose-900/50 space-y-2">
                            <label className="block text-[11px] font-bold text-rose-900 dark:text-rose-300">
                              داروهایی که باید متوقف شوند را انتخاب کنید:
                            </label>
                            <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                              {discontinueCandidates.map((m) => {
                                const isSelected = formSelectedDiscontinueIds.includes(m.id);
                                return (
                                  <label
                                    key={m.id}
                                    className={`flex items-center justify-between p-2 rounded-xl border text-xs font-bold cursor-pointer transition ${
                                      isSelected
                                        ? "bg-rose-100 dark:bg-rose-900/40 border-rose-300 text-rose-950 dark:text-rose-200"
                                        : "bg-white dark:bg-slate-800 border-rose-200 dark:border-rose-900/40 text-slate-700 dark:text-slate-300 hover:bg-rose-50/50"
                                    }`}
                                  >
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={isSelected}
                                        onChange={(e) => {
                                          if (e.target.checked) {
                                            setFormSelectedDiscontinueIds((prev) => [...prev, m.id]);
                                          } else {
                                            setFormSelectedDiscontinueIds((prev) => prev.filter((id) => id !== m.id));
                                          }
                                        }}
                                        className="w-3.5 h-3.5 rounded text-rose-600"
                                      />
                                      <span>{m.nameFa}</span>
                                    </div>
                                    {m.boxNumber && (
                                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                        کد {toPersianDigits(m.boxNumber)}
                                      </span>
                                    )}
                                  </label>
                                );
                              })}
                            </div>

                            <div>
                              <label className="block text-[11px] font-bold text-rose-900 dark:text-rose-300 mb-1">
                                علت بالینی قطع داروی قبلی:
                              </label>
                              <input
                                type="text"
                                value={formDiscontinueReason}
                                onChange={(e) => setFormDiscontinueReason(e.target.value)}
                                placeholder="علت بالینی قطع داروی قبلی..."
                                className="w-full px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Title Input (locked to auto-generated medication title for medication tasks) */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-300">
                    عنوان کامل تسک: <span className="text-rose-500">*</span>
                  </label>
                  {formCategory === "medication" && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[10px] font-bold">
                      <Lock className="w-3 h-3" />
                      خودکار و غیرقابل ویرایش
                    </span>
                  )}
                </div>
                {formCategory === "medication" ? (
                  <>
                    <div className="relative">
                      <input
                        type="text"
                        required
                        readOnly
                        tabIndex={-1}
                        aria-readonly="true"
                        placeholder="ابتدا دارو را از لیست بالا انتخاب کنید..."
                        value={formTitle}
                        className="w-full pl-9 pr-3.5 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-black text-slate-700 dark:text-slate-200 placeholder:text-slate-400 cursor-not-allowed select-none focus:outline-none"
                      />
                      <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                    <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-1">
                      برای جلوگیری از خطای نام‌گذاری، عنوان فعالیت‌های دارویی به‌صورت خودکار از نام دارو تنظیم می‌شود.
                    </p>
                  </>
                ) : (
                  <input
                    type="text"
                    required
                    placeholder="مثلاً: تعویض پانسمان ساعد، بالا بردن پا، ثبت قند خون..."
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-care-500 shadow-xs"
                  />
                )}
              </div>

              {/* Step 1: per-time timing blocks (shared with the meds modal) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300">
                    زمان‌های اجرای تسک: <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                    {formBlocks.length > 1
                      ? `${toPersianDigits(formBlocks.length)} نوبت`
                      : "یک نوبت"}
                  </span>
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-[11px] font-black text-slate-700 dark:text-slate-300">
                    نوع زمان‌بندی فعالیت
                  </legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(
                      [
                        {
                          mode: "FIXED" as const,
                          title: "ساعت مشخص",
                          desc: "اجرا در ساعت ثابت دلخواه",
                          icon: Clock,
                        },
                        {
                          mode: "MEAL_RELATIVE" as const,
                          title: "بر اساس وعده غذایی",
                          desc: "خودکار بر پایه صبحانه، ناهار، شام...",
                          icon: Utensils,
                        },
                      ]
                    ).map(({ mode, title, desc, icon: ModeIcon }) => {
                      const selected = !mixedModes && formBlocks[0]?.timingMode === mode;
                      const isDisabled = mode === "MEAL_RELATIVE" && !activeMeals.length;
                      return (
                        <label
                          key={mode}
                          className={`group relative flex items-center gap-3 rounded-2xl border-2 p-3 transition-all ${
                            isDisabled
                              ? "opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60"
                              : selected
                              ? "cursor-pointer border-emerald-600 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-100 shadow-sm ring-2 ring-emerald-500/20"
                              : "cursor-pointer border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800"
                          }`}
                        >
                          <input
                            type="radio"
                            name="activityMode"
                            value={mode}
                            checked={selected}
                            disabled={isDisabled}
                            onChange={() => selectMode(mode)}
                            className="sr-only"
                          />
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition ${
                              selected
                                ? "bg-emerald-600 text-white shadow-xs"
                                : "bg-slate-100 dark:bg-slate-700/80 text-slate-500 dark:text-slate-400"
                            }`}
                          >
                            <ModeIcon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-black leading-tight">{title}</div>
                            <div
                              className={`text-[10px] font-medium mt-0.5 truncate ${
                                selected
                                  ? "text-emerald-800 dark:text-emerald-300"
                                  : "text-slate-500 dark:text-slate-400"
                              }`}
                            >
                              {desc}
                            </div>
                          </div>
                          <span
                            aria-hidden="true"
                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition ${
                              selected
                                ? "border-emerald-600 dark:border-emerald-400 bg-emerald-600 dark:bg-emerald-500 text-white"
                                : "border-slate-300 dark:border-slate-600"
                            }`}
                          >
                            {selected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {!activeMeals.length && (
                    <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                      برای زمان‌بندی وعده‌محور، ابتدا یک وعده فعال تعریف کنید.
                    </p>
                  )}
                  {mixedModes && (
                    <p className="text-xs leading-6 text-amber-700 dark:text-amber-300">
                      این فعالیت قدیمی ترکیبی است. برای حفظ تنظیمات قبلی نوع زمان‌بندی را تغییر ندهید. برای افزودن نوبت، یک نوع برای همه نوبت‌ها انتخاب کنید.
                    </p>
                  )}
                </fieldset>
                {formBlocks.map((block, index) => (
                  <TimingBlock
                    key={block.id || `block-${index}`}
                    value={block}
                    onChange={(patch) => updateFormBlock(index, patch)}
                    index={index}
                    total={formBlocks.length}
                    onRemove={formBlocks.length > 1 ? () => removeFormBlock(index) : undefined}
                    mealSlots={activeMeals}
                    timeLabel={formCategory === "medication" ? "ساعت مصرف" : "ساعت اجرا"}
                    extra={
                      formCategory === "medication" && block.timingMode === "FIXED" ? (
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            شرط زمانی نسبت به غذا (اختیاری):
                          </label>
                          <select
                            value={block.mealRelation || "NONE"}
                            onChange={(e) => updateFormBlock(index, { mealRelation: e.target.value })}
                            className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold text-xs"
                          >
                            <option value="NONE">بدون قید غذا</option>
                            <option value="FASTING">ناشتا (صبح زود)</option>
                            <option value="BEFORE_MEAL">قبل از غذا</option>
                            <option value="WITH_MEAL">همراه غذا</option>
                            <option value="AFTER_MEAL">بعد از غذا</option>
                            <option value="BEDTIME">قبل از خواب</option>
                          </select>
                        </div>
                      ) : null
                    }
                    footer={
                      formCategory === "medication" ? (
                        <label className="flex items-center gap-2 cursor-pointer pt-1 border-t border-slate-100 dark:border-slate-800">
                          <input
                            type="checkbox"
                            checked={Boolean(block.requiresNote)}
                            onChange={(e) => updateFormBlock(index, { requiresNote: e.target.checked })}
                            className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                            پرستار هنگام ثبت این نوبت باید یادداشت / گزارش وضعیت وارد کند
                          </span>
                        </label>
                      ) : null
                    }
                  />
                ))}

                <button
                  type="button"
                  disabled={mixedModes}
                  onClick={addFormBlock}
                  className="w-full py-2 rounded-xl border border-dashed border-care-300 dark:border-emerald-800 bg-care-50/60 dark:bg-emerald-950/20 text-care-800 dark:text-emerald-300 text-[11px] font-bold hover:bg-care-100/70 dark:hover:bg-emerald-950/40 transition flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{formCategory === "medication" ? "افزودن نوبت مصرف دیگر برای این دارو" : "افزودن زمان دیگر"}</span>
                </button>
                <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  تاریخ شروع، پایان و روزهای اجرای هر نوبت جداگانه تنظیم می‌شوند.
                </p>
              </div>

              {/* Step 4: Requires Note on Completion (for non-medication tasks; medications have per-slot setting) */}
              {formCategory !== "medication" && (
                <div className="p-3.5 rounded-2xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/50 flex items-center justify-between">
                  <label className="flex items-center gap-2.5 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={formRequiresNote}
                      onChange={(e) => setFormRequiresNote(e.target.checked)}
                      className="w-4 h-4 rounded text-care-600 focus:ring-care-500"
                    />
                    <div>
                      <span className="text-xs font-black text-sky-950 dark:text-sky-200">
                        نیاز به ثبت گزارش / توضیحات پرستار هنگام انجام دارد
                      </span>
                      <p className="text-[10px] text-sky-800 dark:text-sky-400 mt-0.5 leading-relaxed">
                        با تایید «انجام شد» توسط پرستار، پاپ‌آپ باز می‌شود تا گزارش بالینی ثبت شود (مانند مقدار مصرف صبحانه یا وضعیت موضع)
                      </p>
                    </div>
                  </label>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-sky-200/80 dark:bg-sky-900/60 text-sky-950 dark:text-sky-200 flex-shrink-0">
                    {formRequiresNote ? "الزامی" : "اختیاری"}
                  </span>
                </div>
              )}

              {/* Live Preview Box */}
              <div className="p-3.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900/50 text-indigo-950 dark:text-indigo-200 flex items-start gap-2.5">
                <Sparkles className="w-5 h-5 text-indigo-600 dark:text-indigo-400 flex-shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed">
                  <h4 className="font-black">خلاصه کلی فعالیت {formTitle && "«" + formTitle + "»"} • {toPersianDigits(summary.length)} نوبت</h4>
                  <ol className="mt-1 divide-y divide-indigo-200 dark:divide-indigo-800" aria-live="polite">
                    {summary.map((line, index) => (
                      <li key={index} className="py-1.5 leading-6">
                        <strong>نوبت {toPersianDigits(index + 1)} — </strong>{line}
                        {(formCategory === "medication" ? formBlocks[index].requiresNote : formRequiresNote) && " • گزارش الزامی"}
                      </li>
                    ))}
                  </ol>
                </div>
              </div>

              </div>

              {/* Modal Buttons (Fixed at bottom) */}
              <div className="p-3.5 sm:p-4 bg-slate-50/90 dark:bg-slate-800/90 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="min-h-11 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                >
                  انصراف
                </button>

                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-11 px-6 py-2.5 rounded-xl bg-care-600 hover:bg-care-700 text-white text-xs font-black shadow-md shadow-care-600/30 transition active:scale-95 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {submitting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingSchedule ? "ذخیره تغییرات" : "افزودن و فعال‌سازی"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}



      {/* Meal Reference Slots Modal */}
      {isMealSlotsModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setIsMealSlotsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="meal-slots-modal-title"
            className="bg-white dark:bg-slate-900 w-full max-w-lg max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-amber-50/70 dark:bg-amber-950/40 flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="meal-slots-modal-title" className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100">
                    تنظیم ساعات مرجع وعده‌های غذایی
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    این ساعات به عنوان ساعت پایه برای تسک‌های وعده‌محور استفاده می‌شوند
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMealSlotsModalOpen(false)}
                aria-label="بستن پنجره ساعات وعده‌ها"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-300 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 min-h-0 p-4 sm:p-6 space-y-3 overflow-y-auto">
              {editingMealSlots.length === 0 ? (
                <div className="text-center py-6 text-slate-400 text-xs">
                  هیچ وعده‌ای تعریف نشده است. می‌توانید با دکمه زیر وعده جدید اضافه کنید.
                </div>
              ) : (
                editingMealSlots.map((slot, idx) => (
                  <div
                    key={slot.id || slot.name || `slot-${idx}`}
                    className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50"
                  >
                    <div className="flex-1 min-w-0">
                      <input
                        type="text"
                        disabled={savingMealSlots || !!pendingRemoval}
                        aria-label="عنوان وعده"
                        value={slot.labelFa}
                        placeholder="نام وعده (مثلاً ناهار، چای عصر...)"
                        onChange={(e) => {
                          const newLabel = e.target.value;
                          setEditingMealSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, labelFa: newLabel } : s))
                          );
                        }}
                        className="w-full px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                      />
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-auto">
                      <input
                        type="time"
                        disabled={savingMealSlots || !!pendingRemoval}
                        aria-label={`ساعت ${slot.labelFa}`}
                        value={slot.defaultTime}
                        onChange={(e) => {
                          const newTime = e.target.value;
                          setEditingMealSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, defaultTime: newTime } : s))
                          );
                        }}
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-mono font-black text-slate-900 dark:text-slate-100"
                      />

                      <button
                        type="button"
                        onClick={() => {
                          if (!slot.id) setEditingMealSlots((prev) => prev.filter((_, i) => i !== idx));
                          else if (changedSlots.length) showToast("ابتدا تغییرات ذخیره‌نشده را ذخیره یا لغو کنید");
                          else setPendingRemoval({ id: slot.id, choice: "" });
                        }}
                        disabled={savingMealSlots || !!pendingRemoval}
                        aria-label="حذف این وعده"
                        className="inline-flex items-center justify-center min-w-11 min-h-11 p-1.5 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                        title="حذف این وعده"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="w-full flex flex-wrap gap-3 items-start text-xs leading-6">
                      <label>
                        <input type="checkbox" checked={slot.isActive} className="ml-1"
                          disabled={savingMealSlots || !!pendingRemoval || (slot.isActive && !!slot.dependencies?.length)}
                          onChange={() => setEditingMealSlots(rows => rows.map((row, i) => i === idx ? {...row, isActive: !row.isActive} : row))} />
                        فعال
                      </label>
                      {!!slot.dependencies?.length && (
                        <details className="flex-1">
                          <summary className="cursor-pointer font-bold text-amber-800 dark:text-amber-300">
                            {toPersianDigits(slot.dependencies.length)} نوبت وابسته
                            {changedSlots.includes(slot) && " • با ذخیره، برنامه‌های زیر به‌روز می‌شوند"}
                          </summary>
                          {slot.dependencies.map(dep => (
                            <p key={dep.id}>{dep.title} • {toPersianDigits(dep.targetTime)} {dep.isActive ? "" : "(غیرفعال)"}</p>
                          ))}
                        </details>
                      )}
                    </div>
                    {pendingRemoval?.id === slot.id && (
                      <div className="w-full space-y-2 text-xs leading-6">
                        <p>حذف «{slot.labelFa}» بلافاصله پس از تأیید اعمال می‌شود.</p>
                        {!!slot.dependencies?.length && (
                          <select aria-label="تعیین تکلیف نوبت‌های وابسته" value={pendingRemoval.choice}
                            className="w-full bg-white dark:bg-slate-900 border p-2 rounded-lg"
                            onChange={e => setPendingRemoval({ id: slot.id, choice: e.target.value })}>
                            <option value="">برای نوبت‌های وابسته انتخاب کنید</option>
                            <option value="detach">حفظ ساعت فعلی هر نوبت به‌صورت ثابت</option>
                            {activeMeals.filter(row => row.id !== slot.id).map(row => (
                              <option key={row.id} value={row.id}>انتقال به {row.labelFa} ({toPersianDigits(row.defaultTime)}) با حفظ فاصله</option>
                            ))}
                          </select>
                        )}
                        <div className="flex gap-4">
                          <button type="button" disabled={savingMealSlots || (!!slot.dependencies?.length && !pendingRemoval.choice)}
                            className="rounded-xl bg-rose-700 text-white px-3 py-2 disabled:opacity-40"
                            onClick={() => removeMeal(slot, pendingRemoval.choice)}>تأیید حذف</button>
                          <button type="button" disabled={savingMealSlots} onClick={() => setPendingRemoval(null)}>لغو حذف</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}

              <button
                type="button"
                disabled={savingMealSlots || !!pendingRemoval}
                onClick={() => {
                  const newOrder = editingMealSlots.length + 1;
                  setEditingMealSlots((prev) => [
                    ...prev,
                    {
                      id: "",
                      name: `SLOT_${Date.now()}`,
                      labelFa: "",
                      defaultTime: "12:00",
                      order: newOrder,
                      isActive: true,
                    },
                  ]);
                }}
                className="w-full py-2.5 rounded-2xl border border-dashed border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300 text-xs font-bold hover:bg-amber-100/60 transition flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>افزودن وعده یا زمان مرجع جدید</span>
              </button>
            </div>

            {/* Modal Footer */}
            <div className="p-3.5 sm:p-4 bg-slate-50/90 dark:bg-slate-800/90 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 flex-shrink-0">
              <button
                type="button"
                onClick={() => setIsMealSlotsModalOpen(false)}
                className="min-h-11 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={savingMealSlots || !!pendingRemoval || !changedSlots.length}
                onClick={handleSaveMealSlots}
                className="min-h-11 px-6 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-md shadow-amber-600/30 transition flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {savingMealSlots && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>ذخیره تغییرات</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
