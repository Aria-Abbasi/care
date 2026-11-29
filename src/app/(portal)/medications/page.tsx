"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Pill, Plus, Search, AlertCircle, Check, X,
  Clock, Package, User, PlusCircle, MinusCircle, Edit3,
  Calendar, FileText, Ban, RotateCcw, Info, Sparkles, Stethoscope,
  CalendarClock, CheckCircle2, History, AlertTriangle, ShieldCheck, Trash2, Utensils
} from "lucide-react";
import { formatMedName, formatMedCode } from "@/lib/medicationCode";
import {
  toPersianDigits, toEnglishDigits, formatJalaliDate, formatJalaliDateTime,
  formatJalaliFromNow, formatRecurrenceText, getJalaliToday
} from "@/lib/jalali";
import {
  SCHEDULE_WEEK_DAYS,
  buildTehranDateTime,
  buildTehranEndOfDay,
  computeMealRelativeTargetTime,
  loadIntervalFromSchedule,
  loadSelectedWeekDays,
  normalizeClockTime,
  resolveDaysOfWeek,
  resolveFormInterval,
  tehranDateInput,
  type ScheduleIntervalUnit,
  type ScheduleRepeatMode,
} from "@/lib/scheduleForm";

interface MealSlotItem {
  id: string;
  name: string;
  labelFa: string;
  defaultTime: string;
  order: number;
  isActive: boolean;
}

const DEFAULT_MEAL_SLOTS: MealSlotItem[] = [
  { id: "1", name: "BREAKFAST", labelFa: "صبحانه", defaultTime: "08:30", order: 1, isActive: true },
  { id: "2", name: "MORNING_SNACK", labelFa: "میان‌وعده صبح", defaultTime: "10:30", order: 2, isActive: true },
  { id: "3", name: "LUNCH", labelFa: "ناهار", defaultTime: "13:00", order: 3, isActive: true },
  { id: "4", name: "AFTERNOON_SNACK", labelFa: "میان‌وعده عصر", defaultTime: "17:00", order: 4, isActive: true },
  { id: "5", name: "DINNER", labelFa: "شام", defaultTime: "20:30", order: 5, isActive: true },
];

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

interface EditableMedSchedule {
  id?: string;
  groupId?: string | null;
  title?: string;
  category: string;
  timingMode: "FIXED" | "MEAL_RELATIVE";
  targetTime: string;
  mealRelation: string;
  mealSlot: string;
  mealOffsetRelation: "AFTER" | "BEFORE" | "WITH";
  mealOffsetHours: number;
  mealOffsetMinutes: number;
  repeatMode: ScheduleRepeatMode;
  intervalUnit: ScheduleIntervalUnit;
  intervalValue: number;
  selectedDays: string[];
  startDate: string;
  endDate: string;
  requiresNote: boolean;
}

// The shared helper needs a slot list; fall back to the built-in meal times
// until /api/admin/meal-slots answers.
function effectiveMealSlots(slotsList: MealSlotItem[]): MealSlotItem[] {
  return slotsList.length > 0 ? slotsList : DEFAULT_MEAL_SLOTS;
}

// The shared helper builds its label with Latin digits; the stored
// rulesJson.label has always used Persian digits, so keep that format here.
function mealTimingWithPersianLabel(
  slotName: string,
  relation: "AFTER" | "BEFORE" | "WITH",
  offsetHours: number,
  offsetMinutes: number,
  slotsList: MealSlotItem[]
): { time: string; label: string } {
  const slots = effectiveMealSlots(slotsList);
  const { time } = computeMealRelativeTargetTime(
    slotName,
    relation,
    offsetHours,
    offsetMinutes,
    slots
  );
  const slot = slots.find((s) => s.name === slotName) || slots[0];
  const slotLabel = slot?.labelFa || slotName;
  let offsetDesc = "";
  if (offsetHours > 0) offsetDesc += `${toPersianDigits(offsetHours)} ساعت `;
  if (offsetMinutes > 0) offsetDesc += `${toPersianDigits(offsetMinutes)} دقیقه `;
  if (!offsetDesc) offsetDesc = "همزمان ";
  else if (relation === "AFTER") offsetDesc += "بعد از ";
  else if (relation === "BEFORE") offsetDesc += "قبل از ";
  const label = relation === "WITH" ? `همراه با ${slotLabel}` : `${offsetDesc}${slotLabel}`;
  return { time, label };
}

function createDefaultMedSchedule(index = 0): EditableMedSchedule {
  const defaultTimes = ["08:00", "14:00", "20:00", "23:00"];

  return {
    category: "medication",
    timingMode: "FIXED",
    targetTime: defaultTimes[index % defaultTimes.length],
    mealRelation: "NONE",
    mealSlot: "LUNCH",
    mealOffsetRelation: "AFTER",
    mealOffsetHours: 1,
    mealOffsetMinutes: 0,
    repeatMode: "RECURRING",
    intervalUnit: "DAYS",
    intervalValue: 1,
    // All seven chips preselected = every day.
    selectedDays: [...SCHEDULE_WEEK_DAYS.map((day) => day.id)],
    startDate: "",
    endDate: "",
    requiresNote: false,
  };
}

function convertScheduleToEditable(s: ScheduleItem, slotsList: MealSlotItem[]): EditableMedSchedule {
  // Interval is shown exactly as stored (no preset mapping); "ONCE" becomes the
  // one-off repeat mode instead of an interval.
  const interval = loadIntervalFromSchedule(s.intervalUnit, s.intervalValue);

  const item: EditableMedSchedule = {
    id: s.id,
    // Keep the group so an activity rebuild does not split multi-time rows.
    groupId: s.groupId || null,
    title: s.title,
    category: s.category || "medication",
    timingMode: "FIXED",
    targetTime: normalizeClockTime(s.targetTime || "08:00"),
    mealRelation: s.mealRelation || "NONE",
    mealSlot: "LUNCH",
    mealOffsetRelation: "AFTER",
    mealOffsetHours: 1,
    mealOffsetMinutes: 0,
    repeatMode: interval.repeatMode,
    intervalUnit: interval.unit,
    intervalValue: interval.value,
    selectedDays: loadSelectedWeekDays(s.daysOfWeek),
    // Kept hidden: an untouched stored start date must not shift on save.
    startDate: s.startDate ? tehranDateInput(s.startDate) : "",
    endDate: s.endDate ? tehranDateInput(s.endDate) : "",
    requiresNote: Boolean(s.requiresNote),
  };

  // Stored meal-relative timing comes from rulesJson, regardless of category.
  if (s.rulesJson) {
    try {
      const parsed = JSON.parse(s.rulesJson);
      if (parsed.timingMode === "MEAL_RELATIVE") {
        item.timingMode = "MEAL_RELATIVE";
        item.mealSlot = parsed.mealSlot || "LUNCH";
        item.mealOffsetRelation = parsed.relation || "AFTER";
        const offMin = Number(parsed.offsetMinutes) || 0;
        item.mealOffsetHours = Math.floor(offMin / 60);
        item.mealOffsetMinutes = offMin % 60;
        item.targetTime = mealTimingWithPersianLabel(
          item.mealSlot,
          item.mealOffsetRelation,
          item.mealOffsetHours,
          item.mealOffsetMinutes,
          slotsList
        ).time;
      }
    } catch {
      // ignore malformed rulesJson
    }
  }

  return item;
}

function convertEditableToApiPayload(
  s: EditableMedSchedule,
  medName: string,
  boxNumber?: string | null,
  slotsList: MealSlotItem[] = []
) {
  const mealTimed = s.timingMode === "MEAL_RELATIVE";
  let targetTime = normalizeClockTime(s.targetTime || "08:00");
  let rulesJson: string | null = null;

  // Meal-relative work is driven by the meal slot, not by a clock time.
  if (mealTimed) {
    const comp = mealTimingWithPersianLabel(
      s.mealSlot,
      s.mealOffsetRelation,
      s.mealOffsetHours,
      s.mealOffsetMinutes,
      slotsList
    );
    targetTime = comp.time;
    rulesJson = JSON.stringify({
      timingMode: "MEAL_RELATIVE",
      mealSlot: s.mealSlot,
      relation: s.mealOffsetRelation,
      offsetMinutes: s.mealOffsetHours * 60 + s.mealOffsetMinutes,
      label: comp.label,
    });
  }

  // One source of truth for the interval (meal-timed work is daily).
  const { unit: intervalUnit, value: intervalValue } = resolveFormInterval({
    repeatMode: s.repeatMode,
    unit: s.intervalUnit,
    value: s.intervalValue,
    mealRelative: mealTimed,
  });

  // Build the instants in the Tehran timezone, not from the browser clock.
  const startDate = buildTehranDateTime(s.startDate || tehranDateInput(), targetTime);
  // An empty end date means "no end"; a chosen date ends at Tehran end of day.
  const endDate = s.endDate ? buildTehranEndOfDay(s.endDate) : null;

  let title = s.title?.trim();
  if (!title) {
    title = medName.trim();
    if (boxNumber?.trim()) {
      title += ` (جعبه ${boxNumber.trim()})`;
    }
  }

  return {
    id: s.id,
    groupId: s.groupId || null,
    title,
    targetTime,
    mealRelation: !mealTimed && s.mealRelation !== "NONE" ? s.mealRelation : null,
    startDate: startDate.toISOString(),
    endDate: endDate ? endDate.toISOString() : null,
    intervalUnit,
    intervalValue,
    daysOfWeek: resolveDaysOfWeek(s.selectedDays),
    rulesJson,
    requiresNote: Boolean(s.requiresNote),
  };
}

function getSchedSentence(s: EditableMedSchedule, slotsList: MealSlotItem[]) {
  const payload = convertEditableToApiPayload(s, "دارو", null, slotsList);
  return formatRecurrenceText(
    payload.intervalUnit,
    payload.intervalValue,
    payload.targetTime,
    payload.endDate ? new Date(payload.endDate) : null,
    new Date(payload.startDate)
  );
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
  prescriptions?: Array<{
    id: string;
    doctorName?: string | null;
    prescribedAt: string;
    notes?: string | null;
    isActive: boolean;
  }>;
}

interface MedicationHistoryItem {
  id: string;
  medicationId?: string | null;
  medicationName: string;
  actionType: "CREATED" | "SCHEDULE_CHANGED" | "STOPPED" | "REACTIVATED" | "RESTOCKED";
  description: string;
  reason?: string | null;
  doctorName?: string | null;
  performedBy?: string | null;
  detailsJson?: string | null;
  createdAt: string;
}

export default function AdminMedicationsPage() {
  const [medications, setMedications] = useState<Medication[]>([]);
  const [history, setHistory] = useState<MedicationHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string>("ADMIN");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"active" | "discontinued" | "history" | "all">("active");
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

  // Restock / Purchase Modal State
  const [isRestockModalOpen, setIsRestockModalOpen] = useState(false);
  const [restockMed, setRestockMed] = useState<Medication | null>(null);
  const [restockAmount, setRestockAmount] = useState<string>("");
  const [restockDate, setRestockDate] = useState<string>("");
  const [restockDoctor, setRestockDoctor] = useState<string>("");
  const [restockPharmacy, setRestockPharmacy] = useState<string>("");
  const [restockNotes, setRestockNotes] = useState<string>("");
  const [restockSubmitting, setRestockSubmitting] = useState(false);

  function openRestockModal(med: Medication) {
    setRestockMed(med);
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
    if (isNaN(amount) || amount <= 0) {
      alert("لطفاً تعداد معتبر وارد کنید");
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
        setMedications((prev) =>
          prev.map((m) =>
            m.id === restockMed.id ? { ...m, stockCount: m.stockCount + amount } : m
          )
        );
        showToast(`موجودی «${restockMed.nameFa}» با موفقیت ${toPersianDigits(amount)} عدد افزایش یافت`);
        setIsRestockModalOpen(false);
        setRestockMed(null);
        fetchMeds();
      } else {
        const data = await res.json();
        alert(data.error || "خطا در ثبت افزایش موجودی");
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

  // Form 2: Medication Activity / Prescription Modal (ثبت فعالیت دارو)
  const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
  const [activityMed, setActivityMed] = useState<Medication | null>(null);
  const [activityDoctorName, setActivityDoctorName] = useState("");
  const [activityPrescribedAt, setActivityPrescribedAt] = useState(() => new Date().toISOString().split("T")[0]);
  const [activityNotes, setActivityNotes] = useState("");
  const [activityReplacePrevious, setActivityReplacePrevious] = useState(true);
  const [activityMedSchedules, setActivityMedSchedules] = useState<EditableMedSchedule[]>([]);
  const [activityDiscontinueOther, setActivityDiscontinueOther] = useState(false);
  const [activitySelectedDiscontinueIds, setActivitySelectedDiscontinueIds] = useState<string[]>([]);
  const [activityDiscontinueReason, setActivityDiscontinueReason] = useState("");
  const [activitySubmitting, setActivitySubmitting] = useState(false);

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

  const fetchMeds = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/medications");
      if (res.ok) {
        const data = await res.json();
        setMedications(data.medications || []);
        setHistory(data.history || []);
      }
    } catch (err) {
      console.error("Failed to load medications:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user?.role) setUserRole(data.user.role);
      })
      .catch(() => {});

    fetchMeds();
    fetchMealSlots();
  }, [fetchMeds, fetchMealSlots]);

  // Modal a11y: Escape to close + body scroll lock (presentation only)
  const anyModalOpen =
    isModalOpen ||
    isStopModalOpen ||
    isRestockModalOpen ||
    isActivityModalOpen ||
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
      } else if (isActivityModalOpen) {
        setIsActivityModalOpen(false);
        setActivityMed(null);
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
    isActivityModalOpen,
    isReactivateModalOpen,
    isStopModalOpen,
    isModalOpen,
  ]);

  function updateActivityScheduleItem(index: number, updates: Partial<EditableMedSchedule>) {
    setActivityMedSchedules((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item;
        const updated = { ...item, ...updates };
        // Meal-relative work keeps its own clock time derived from the meal slot.
        if (updated.timingMode === "MEAL_RELATIVE") {
          const comp = mealTimingWithPersianLabel(
            updated.mealSlot,
            updated.mealOffsetRelation,
            updated.mealOffsetHours,
            updated.mealOffsetMinutes,
            mealSlots
          );
          updated.targetTime = comp.time;
        }
        return updated;
      })
    );
  }

  function addActivityScheduleItem() {
    setActivityMedSchedules((prev) => [...prev, createDefaultMedSchedule(prev.length)]);
  }

  function removeActivityScheduleItem(index: number) {
    setActivityMedSchedules((prev) => prev.filter((_, i) => i !== index));
  }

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
    setFormLowStockThreshold((med.lowStockThreshold || 15).toString());
    setFormDrugInteractions(med.timeConstraints || "");
    setFormSpecificNotes(med.doctorOrderNotes || "");
    setIsModalOpen(true);
  }

  function openActivityModal(med: Medication) {
    setActivityMed(med);
    // Find latest active prescription if available
    const activeRx = med.prescriptions?.find((p) => p.isActive) || med.prescriptions?.[0];
    setActivityDoctorName(activeRx?.doctorName || med.doctorName || "");
    setActivityPrescribedAt(new Date().toISOString().split("T")[0]);
    setActivityNotes(activeRx?.notes || med.instructions || "");
    setActivityReplacePrevious(true);

    if (med.schedules && med.schedules.length > 0) {
      setActivityMedSchedules(med.schedules.map((s) => convertScheduleToEditable(s, mealSlots)));
    } else {
      setActivityMedSchedules([createDefaultMedSchedule(0)]);
    }

    setActivityDiscontinueOther(false);
    setActivitySelectedDiscontinueIds([]);
    setActivityDiscontinueReason("");
    setIsActivityModalOpen(true);
  }

  function openStopModal(med: Medication) {
    setStoppingMed(med);
    setStopReason("");
    setStopDoctorName(med.doctorName || "");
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
        showToast(`داروی ${reactivatingMed.nameFa} مجدداً فعال شد.`);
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

    setSubmitting(true);
    try {
      if (editingMed) {
        const payload: any = {
          id: editingMed.id,
          nameFa: formNameFa.trim(),
          lowStockThreshold: parseInt(formLowStockThreshold, 10) || 15,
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
          lowStockThreshold: parseInt(formLowStockThreshold, 10) || 15,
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

  // Save Form 2: ثبت فعالیت دارو (نسخه و زمان‌بندی)
  async function handleSaveActivity() {
    if (!activityMed) return;

    // Same guard as the schedules form: a slot with no weekday never runs.
    if (activityMedSchedules.some((s) => s.selectedDays.length === 0)) {
      showToast("حداقل یک روز هفته را انتخاب کنید");
      return;
    }

    setActivitySubmitting(true);
    try {
      const schedulesPayload = activityMedSchedules.map((s) =>
        convertEditableToApiPayload(s, activityMed.nameFa, activityMed.boxNumber, mealSlots)
      );

      const payload: any = {
        medicationId: activityMed.id,
        doctorName: activityDoctorName.trim() || null,
        prescribedAt: activityPrescribedAt,
        notes: activityNotes.trim() || null,
        replacePreviousPrescription: activityReplacePrevious,
        schedules: schedulesPayload,
      };

      if (activityDiscontinueOther && activitySelectedDiscontinueIds.length > 0) {
        payload.discontinueMedIds = activitySelectedDiscontinueIds;
        payload.discontinueReason =
          activityDiscontinueReason.trim() || `توقف و جایگزینی با داروی ${formatMedName(activityMed)} طبق نسخه پزشک`;
      }

      const res = await fetch("/api/admin/medications/activity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        showToast(`نسخه و زمان‌بندی «${formatMedName(activityMed)}» با موفقیت ثبت شد.`);
        setIsActivityModalOpen(false);
        setActivityMed(null);
        fetchMeds();
      } else {
        const d = await res.json();
        alert(d.error || "خطا در ثبت فعالیت دارو");
      }
    } catch (err) {
      console.error("Activity save error:", err);
      alert("خطا در ارتباط با سرور");
    } finally {
      setActivitySubmitting(false);
    }
  }

  // Filter based on active tabs & search
  const filteredMeds = medications.filter((m) => {
    if (activeTab === "active" && !m.isActive) return false;
    if (activeTab === "discontinued" && m.isActive) return false;

    if (!searchQuery.trim()) return true;
    const qRaw = searchQuery.toLowerCase().trim();
    const qFa = toPersianDigits(qRaw);
    const qEn = toEnglishDigits(qRaw);

    const boxFa = m.boxNumber ? toPersianDigits(m.boxNumber) : "";
    const boxEn = m.boxNumber ? toEnglishDigits(m.boxNumber) : "";

    return (
      m.nameFa.toLowerCase().includes(qRaw) ||
      Boolean(m.nameEn && m.nameEn.toLowerCase().includes(qRaw)) ||
      Boolean(m.dosage && m.dosage.toLowerCase().includes(qRaw)) ||
      Boolean(m.boxNumber && (m.boxNumber.includes(qRaw) || boxFa.includes(qFa) || boxEn.includes(qEn))) ||
      Boolean(m.doctorName && m.doctorName.toLowerCase().includes(qRaw)) ||
      Boolean(m.instructions && m.instructions.toLowerCase().includes(qRaw)) ||
      Boolean(m.discontinuedReason && m.discontinuedReason.toLowerCase().includes(qRaw))
    );
  });

  const filteredHistory = history.filter((h) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      h.medicationName.toLowerCase().includes(q) ||
      h.description.toLowerCase().includes(q) ||
      (h.doctorName && h.doctorName.toLowerCase().includes(q)) ||
      (h.performedBy && h.performedBy.toLowerCase().includes(q)) ||
      (h.reason && h.reason.toLowerCase().includes(q))
    );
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
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)] sm:max-w-md px-5 py-3 rounded-2xl bg-emerald-900/90 backdrop-blur-md text-white font-bold text-sm shadow-2xl flex items-start sm:items-center gap-2 border border-emerald-500/40 animate-bounce"
        >
          <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          <span className="min-w-0 break-words">{toastMessage}</span>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
            <div className="p-2.5 rounded-2xl bg-care-50 dark:bg-emerald-950/40 text-care-700 dark:text-emerald-400">
              <Pill className="w-6 h-6" />
            </div>
            <span>لیست داروها و تاریخچه</span>
          </h1>
          <p className="text-xs sm:text-sm font-semibold text-slate-500 dark:text-slate-400 mt-1">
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

      {/* Low Stock Warning Banner */}
      {lowStockCount > 0 && (
        <div className="p-4 rounded-3xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 text-amber-900 dark:text-amber-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
            <span className="text-xs font-black">
              هشدار کسری: {toPersianDigits(lowStockCount)} قلم داروی مصرفی به حداقل موجودی رسیده‌اند و نیاز به شارژ دارند.
            </span>
          </div>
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
        <div>
          {filteredMeds.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <Pill className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="font-bold text-sm text-slate-700 dark:text-slate-300">هیچ دارویی در این دسته یافت نشد.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredMeds.map((med) => {
                const isLowStock = med.isActive && med.stockCount <= med.lowStockThreshold;
                const isDiscontinued = !med.isActive;
                const activePrescription = med.prescriptions?.find((p) => p.isActive) || med.prescriptions?.[0];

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
                          <h2 className="text-sm font-black text-slate-900 dark:text-slate-100">{med.nameFa}</h2>
                          {isDiscontinued && (
                            <span className="px-2 py-0.5 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 text-xs font-black">
                              متوقف‌شده
                            </span>
                          )}
                        </div>

                        {userRole === "ADMIN" && (
                          <div className="flex items-center gap-1.5">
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
                            {/* A stopped medication cannot get a new prescription: hide the activity action. */}
                            {med.isActive && (
                              <button
                                onClick={() => openActivityModal(med)}
                                className="px-2 py-1 rounded-xl bg-care-50 hover:bg-care-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/60 text-care-800 dark:text-emerald-300 text-[11px] font-bold flex items-center gap-1 transition"
                                title="ثبت فعالیت دارو (نسخه و زمان‌بندی)"
                              >
                                <CalendarClock className="w-3.5 h-3.5" />
                                <span>فعالیت</span>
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
                          </div>
                        )}
                      </div>

                      {/* Fixed specific notes (توضیحات اختصاصی دارو) */}
                      {med.doctorOrderNotes && (
                        <div className="mt-2.5 p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
                          <span className="font-black block text-[11px] mb-0.5 text-slate-900 dark:text-slate-100">توضیحات اختصاصی دارو:</span>
                          <p className="leading-relaxed">{med.doctorOrderNotes}</p>
                        </div>
                      )}

                      {/* Active Prescription Doctor & Notes */}
                      {(activePrescription?.notes || activePrescription?.doctorName) && (
                        <div className="mt-2 p-2.5 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 text-xs text-emerald-900 dark:text-emerald-300">
                          <div className="flex items-center justify-between font-black text-[11px] mb-0.5">
                            <span>نسخه پزشک:</span>
                            {activePrescription.doctorName && (
                              <span className="text-emerald-800 dark:text-emerald-400">پزشک: {activePrescription.doctorName}</span>
                            )}
                          </div>
                          {activePrescription.notes && (
                            <p className="leading-relaxed">{activePrescription.notes}</p>
                          )}
                        </div>
                      )}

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

                      {/* Metadata: Doctor name, Time Constraints, Active Schedules */}
                      <div className="mt-2.5 space-y-1.5">
                        {med.doctorName && (
                          <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                            <User className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span>پزشک تجویزکننده: {med.doctorName}</span>
                          </div>
                        )}

                        {med.timeConstraints && (
                          <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs font-bold">
                            <Clock className="w-3 h-3 text-amber-600 dark:text-amber-400 flex-shrink-0" />
                            <span>تداخل دارویی: {med.timeConstraints}</span>
                          </div>
                        )}

                        {med.schedules && med.schedules.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap pt-1">
                            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">زمان‌بندی:</span>
                            {med.schedules.map((sc) => (
                              <span
                                key={sc.id}
                                className="px-2 py-0.5 rounded-lg bg-care-50 dark:bg-emerald-950/40 text-care-800 dark:text-emerald-300 border border-care-200 dark:border-emerald-800 text-xs font-bold flex items-center gap-1"
                              >
                                <CalendarClock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                <span>ساعت {toPersianDigits(sc.targetTime)}</span>
                                {sc.intervalUnit && (
                                  <span className="text-xs opacity-75">
                                    ({sc.intervalUnit === "HOURS" ? `هر ${toPersianDigits(sc.intervalValue)}س` : "روزانه"})
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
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
                          {toPersianDigits(med.stockCount)} عدد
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
                    افزودن موجودی (فرم خرید دارو)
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
                aria-label="بستن پنجره افزودن موجودی"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-2 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleRestockSubmit} className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* Current Stock Banner */}
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-bold">
                <span className="text-slate-600 dark:text-slate-400">موجودی فعلی در منزل:</span>
                <span className="font-mono font-black text-slate-900 dark:text-slate-100 text-sm">
                  {toPersianDigits(restockMed.stockCount)} عدد
                </span>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-300 mb-1">
                  تعداد خریداری‌شده (افزایش به موجودی): <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min="1"
                    required
                    value={restockAmount}
                    onChange={(e) => setRestockAmount(e.target.value)}
                    placeholder="تعداد به عدد..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    autoFocus
                  />
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    عدد
                  </span>
                </div>
                {/* Quick Add Presets */}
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
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/30 transition active:scale-95 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Package className="w-4 h-4" />
                  <span>{restockSubmitting ? "در حال ثبت..." : "ثبت خرید و افزایش موجودی"}</span>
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
                    بازگشت دارو به رژیم دارویی بیمار و فعال‌سازی زمان‌بندی‌های معتبر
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
                <span>نسخه‌های قبلی بازگشایی نمی‌شوند؛ فقط خود دارو و زمان‌بندی‌های معتبر آخرین نسخه مجدداً فعال می‌شوند. زمان‌بندی‌های منقضی‌شده فعال نخواهند شد.</span>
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
                <input
                  type="date"
                  value={reactivateDate}
                  onChange={(e) => setReactivateDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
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
                <span>با تأیید، دارو و زمان‌بندی‌های معتبر آخرین نسخه در کارتابل پرستار مجدداً فعال شده و واقعه در گزارش ثبت می‌شود.</span>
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
                    پزشک دستوردهنده:
                  </label>
                  <input
                    type="text"
                    value={stopDoctorName}
                    onChange={(e) => setStopDoctorName(e.target.value)}
                    placeholder="نام پزشک معالج..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    تاریخ اعمال توقف:
                  </label>
                  <input
                    type="date"
                    value={stopDate}
                    onChange={(e) => setStopDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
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

      {/* Form 2: Modal ثبت فعالیت دارو (نسخه و زمان‌بندی) */}
      {isActivityModalOpen && activityMed && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-hidden"
          onClick={() => {
            setIsActivityModalOpen(false);
            setActivityMed(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="activity-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 w-full max-w-2xl max-h-[92dvh] flex flex-col rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-indigo-50/70 dark:bg-indigo-950/40 flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-300">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div>
                  <h2 id="activity-modal-title" className="text-base font-black text-slate-900 dark:text-slate-100">
                    ثبت فعالیت دارو (نسخه و زمان‌بندی)
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {formatMedName(activityMed)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setIsActivityModalOpen(false);
                  setActivityMed(null);
                }}
                aria-label="بستن"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-xl p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* Doctor and Date */}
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
                      value={activityDoctorName}
                      onChange={(e) => setActivityDoctorName(e.target.value)}
                      placeholder="نام پزشک معالج..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      تاریخ تجویز نسخه:
                    </label>
                    <input
                      type="date"
                      value={activityPrescribedAt}
                      onChange={(e) => setActivityPrescribedAt(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    توضیحات و نکات نسخه / دستور مصرف بالینی:
                  </label>
                  <input
                    type="text"
                    value={activityNotes}
                    onChange={(e) => setActivityNotes(e.target.value)}
                    placeholder="مثلاً مصرف بعد از غذا، پیگیری آزمایش پس از ۲ هفته..."
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 outline-none"
                  />
                </div>

                <label className="flex items-center gap-2 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={activityReplacePrevious}
                    onChange={(e) => setActivityReplacePrevious(e.target.checked)}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
                  />
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    نسخه‌ها و نوبت‌های قبلی این دارو غیرفعال و این نسخه جایگزین آنها شود
                  </span>
                </label>
              </div>

              {/* Schedules and timing conditions (شرط زمانی و زمان‌بندی مصرف) */}
              <div className="p-4 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50 space-y-3">
                <div className="flex items-center justify-between pb-1 border-b border-indigo-200/60 dark:border-indigo-900/50">
                  <h3 className="text-xs font-black text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-indigo-600" />
                    <span>۲. زمان‌بندی و شرط زمانی مصرف در کارتابل پرستار</span>
                  </h3>

                  <button
                    type="button"
                    onClick={addActivityScheduleItem}
                    className="min-h-10 min-w-10 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1 shadow-xs transition active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>افزودن نوبت</span>
                  </button>
                </div>

                {activityMedSchedules.length === 0 ? (
                  <div className="text-center py-6 text-slate-400 text-xs bg-white dark:bg-slate-800 rounded-2xl border border-dashed border-indigo-200 dark:border-indigo-800 space-y-2">
                    <p>هیچ نوبت زمانی برای این دارو مشخص نشده است.</p>
                    <button
                      type="button"
                      onClick={addActivityScheduleItem}
                      className="px-3 py-1 rounded-xl bg-indigo-600 text-white text-xs font-bold"
                    >
                      + افزودن نوبت اول
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {activityMedSchedules.map((s, sIdx) => (
                      <div
                        key={s.id || `act-sched-${sIdx}`}
                        className="p-3.5 rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-white/95 dark:bg-slate-900 shadow-xs space-y-3"
                      >
                        {/* Header of the schedule card */}
                        <div className="flex items-center justify-between pb-2 border-b border-indigo-100 dark:border-indigo-900/60">
                          <div className="flex items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200 text-xs font-black">
                              نوبت {toPersianDigits(sIdx + 1)}
                            </span>
                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                              {s.timingMode === "MEAL_RELATIVE"
                                ? `نسبت به وعده غذایی (${toPersianDigits(s.targetTime)})`
                                : `ساعت ${toPersianDigits(s.targetTime)}`}
                            </span>
                          </div>
                          {activityMedSchedules.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeActivityScheduleItem(sIdx)}
                              aria-label={`حذف نوبت ${toPersianDigits(sIdx + 1)}`}
                              className="min-h-10 min-w-10 px-2 text-rose-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition text-xs flex items-center justify-center gap-1 font-bold"
                              title="حذف این نوبت"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>حذف نوبت</span>
                            </button>
                          )}
                        </div>

                        {/* Timing mode: fixed clock time or meal-relative (compact) */}
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300">
                            نحوه زمان‌بندی نوبت:
                          </label>
                          <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                            <button
                              type="button"
                              aria-pressed={s.timingMode === "FIXED"}
                              onClick={() => updateActivityScheduleItem(sIdx, { timingMode: "FIXED" })}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition ${
                                s.timingMode === "FIXED"
                                  ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                                  : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                              }`}
                            >
                              ساعت مشخص
                            </button>
                            <button
                              type="button"
                              aria-pressed={s.timingMode === "MEAL_RELATIVE"}
                              onClick={() => updateActivityScheduleItem(sIdx, { timingMode: "MEAL_RELATIVE" })}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition ${
                                s.timingMode === "MEAL_RELATIVE"
                                  ? "bg-care-700 text-white shadow-xs"
                                  : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                              }`}
                            >
                              بر اساس وعده غذایی
                            </button>
                          </div>
                        </div>

                        {s.timingMode === "MEAL_RELATIVE" ? (
                          <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800 space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] font-bold text-emerald-950 dark:text-emerald-200 mb-1">
                                  وعده غذایی مبنا:
                                </label>
                                <select
                                  value={s.mealSlot}
                                  onChange={(e) => updateActivityScheduleItem(sIdx, { mealSlot: e.target.value })}
                                  className="w-full px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                                >
                                  {effectiveMealSlots(mealSlots).map((ms) => (
                                    <option key={ms.name} value={ms.name}>
                                      {ms.labelFa} (پایه: {toPersianDigits(ms.defaultTime)})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <label className="block text-[11px] font-bold text-emerald-950 dark:text-emerald-200 mb-1">
                                  نسبت با وعده:
                                </label>
                                <div className="grid grid-cols-3 gap-1">
                                  {[
                                    { id: "AFTER", label: "بعد از" },
                                    { id: "WITH", label: "همراه با" },
                                    { id: "BEFORE", label: "قبل از" },
                                  ].map((r) => (
                                    <button
                                      key={r.id}
                                      type="button"
                                      onClick={() => updateActivityScheduleItem(sIdx, { mealOffsetRelation: r.id as any })}
                                      aria-pressed={s.mealOffsetRelation === r.id}
                                      className={`py-1.5 rounded-xl text-[11px] font-bold border transition ${
                                        s.mealOffsetRelation === r.id
                                          ? "bg-care-700 text-white border-care-700 shadow-xs"
                                          : "bg-white dark:bg-slate-800 border-emerald-200 dark:border-emerald-800 text-slate-700 dark:text-slate-300"
                                      }`}
                                    >
                                      {r.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>

                            {s.mealOffsetRelation !== "WITH" && (
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[11px] font-bold text-emerald-950 dark:text-emerald-200">فاصله زمانی:</span>
                                <select
                                  value={s.mealOffsetHours}
                                  aria-label="فاصله ساعتی با وعده"
                                  onChange={(e) => updateActivityScheduleItem(sIdx, { mealOffsetHours: Number(e.target.value) })}
                                  className="px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                >
                                  {[0, 1, 2, 3, 4].map((h) => (
                                    <option key={h} value={h}>
                                      {toPersianDigits(h)} ساعت
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={s.mealOffsetMinutes}
                                  aria-label="فاصله دقیقه‌ای با وعده"
                                  onChange={(e) => updateActivityScheduleItem(sIdx, { mealOffsetMinutes: Number(e.target.value) })}
                                  className="px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                >
                                  {[0, 15, 30, 45].map((m) => (
                                    <option key={m} value={m}>
                                      {toPersianDigits(m)} دقیقه
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}

                            <div className="p-1.5 rounded-lg bg-emerald-100/70 dark:bg-emerald-900/40 text-emerald-950 dark:text-emerald-200 text-[11px] font-bold flex items-center justify-between">
                              <span>ساعت محاسبه‌شده این نوبت:</span>
                              <span className="font-mono font-black text-sm">{toPersianDigits(s.targetTime)}</span>
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                ساعت مصرف: <span className="text-rose-500">*</span>
                              </label>
                              <input
                                type="time"
                                value={s.targetTime}
                                onChange={(e) => updateActivityScheduleItem(sIdx, { targetTime: e.target.value })}
                                className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold text-sm font-mono text-center focus:outline-none focus:border-indigo-500"
                              />
                            </div>

                            <div>
                              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                شرط زمانی نسبت به غذا (اختیاری):
                              </label>
                              <select
                                value={s.mealRelation}
                                onChange={(e) => updateActivityScheduleItem(sIdx, { mealRelation: e.target.value })}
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
                          </div>
                        )}

                        {/* Repeat interval: one compact row; hidden for meal-relative work */}
                        {s.timingMode === "MEAL_RELATIVE" ? (
                          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-black text-slate-700 dark:text-slate-300">تکرار:</span>
                            <span className="px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 text-emerald-950 dark:text-emerald-200 text-[11px] font-bold">
                              روزانه — وعده‌محور
                            </span>
                          </div>
                        ) : (
                          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                            {s.repeatMode === "RECURRING" ? (
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-black text-slate-700 dark:text-slate-300">هر</span>
                                <input
                                  type="number"
                                  min="1"
                                  max="100"
                                  aria-label="تعداد فاصله تکرار"
                                  value={s.intervalValue}
                                  onChange={(e) => updateActivityScheduleItem(sIdx, { intervalValue: parseInt(e.target.value, 10) || 1 })}
                                  className="w-14 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-center font-bold text-xs focus:outline-none focus:border-indigo-500"
                                />
                                <select
                                  value={s.intervalUnit}
                                  aria-label="واحد فاصله تکرار"
                                  onChange={(e) => updateActivityScheduleItem(sIdx, { intervalUnit: e.target.value as ScheduleIntervalUnit })}
                                  className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                >
                                  <option value="HOURS">ساعت</option>
                                  <option value="DAYS">روز</option>
                                  <option value="WEEKS">هفته</option>
                                </select>
                                <span className="text-[11px] font-black text-slate-700 dark:text-slate-300">یک‌بار</span>
                              </div>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg bg-slate-200/80 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200 text-[11px] font-bold">
                                بدون تکرار (فقط یک‌بار)
                              </span>
                            )}

                            <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                              <button
                                type="button"
                                aria-pressed={s.repeatMode === "RECURRING"}
                                onClick={() => updateActivityScheduleItem(sIdx, { repeatMode: "RECURRING" })}
                                className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition ${
                                  s.repeatMode === "RECURRING"
                                    ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                                    : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                                }`}
                              >
                                دوره‌ای
                              </button>
                              <button
                                type="button"
                                aria-pressed={s.repeatMode === "ONCE"}
                                onClick={() => updateActivityScheduleItem(sIdx, { repeatMode: "ONCE" })}
                                className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition ${
                                  s.repeatMode === "ONCE"
                                    ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                                    : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                                }`}
                              >
                                فقط یک‌بار
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Days of week: the seven chips stay visible, all preselected */}
                        <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-1.5">
                          <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300">
                            روزهای فعال در هفته:
                          </label>
                          <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                            {SCHEDULE_WEEK_DAYS.map((day) => {
                              const isSelected = s.selectedDays.includes(day.id);
                              return (
                                <button
                                  type="button"
                                  key={day.id}
                                  onClick={() =>
                                    updateActivityScheduleItem(sIdx, {
                                      selectedDays: isSelected
                                        ? s.selectedDays.filter((d) => d !== day.id)
                                        : [...s.selectedDays, day.id],
                                    })
                                  }
                                  aria-pressed={isSelected}
                                  aria-label={`روز ${day.label}`}
                                  className={`inline-flex items-center justify-center min-h-11 py-1.5 rounded-xl text-xs font-bold border transition ${
                                    isSelected
                                      ? "bg-care-700 text-white border-care-700 shadow-xs"
                                      : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100"
                                  }`}
                                >
                                  {day.label}
                                </button>
                              );
                            })}
                          </div>
                          <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                            با انتخاب هر ۷ روز، نوبت به صورت «هر روز» ذخیره می‌شود.
                          </p>
                        </div>

                        {/* End date: empty = no end; a date ends at Tehran end of day */}
                        <div className="p-2.5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label className="block text-[11px] font-black text-amber-950 dark:text-amber-200">
                              تاریخ پایان (خالی = بدون پایان)
                            </label>
                            <span className="text-[10px] font-bold text-amber-800 dark:text-amber-400">
                              {s.endDate ? "محدود" : "دائمی و پیوسته"}
                            </span>
                          </div>
                          <input
                            type="date"
                            value={s.endDate}
                            onChange={(e) => updateActivityScheduleItem(sIdx, { endDate: e.target.value })}
                            className="w-full px-3 py-1.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold text-xs"
                          />
                          <p className="text-[10px] font-bold text-amber-800/90 dark:text-amber-400/90 leading-relaxed">
                            اگر خالی بماند، نوبت تا زمان غیرفعال‌سازی ادامه دارد. با انتخاب تاریخ، آخرین اجرا در همان روز (پایان روز به وقت تهران) خواهد بود.
                          </p>
                          {s.endDate && (
                            <div className="text-[10px] font-bold text-amber-900 dark:text-amber-300">
                              پایان دوره: {formatJalaliDate(buildTehranEndOfDay(s.endDate))}
                            </div>
                          )}
                        </div>

                        {/* Requires Note checkbox */}
                        <label className="flex items-center gap-2 cursor-pointer pt-1 border-t border-slate-100 dark:border-slate-800">
                          <input
                            type="checkbox"
                            checked={s.requiresNote}
                            onChange={(e) => updateActivityScheduleItem(sIdx, { requiresNote: e.target.checked })}
                            className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                            پرستار هنگام ثبت این تسک باید یادداشت / گزارش وضعیت وارد کند
                          </span>
                        </label>

                        {/* Recurrence summary */}
                        <div className="text-xs font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5 pt-1 bg-indigo-50/50 dark:bg-indigo-950/20 p-2 rounded-xl">
                          <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span>خلاصه نوبت: {getSchedSentence(s, mealSlots)}</span>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={addActivityScheduleItem}
                      className="w-full py-2.5 rounded-xl border border-dashed border-indigo-300 dark:border-indigo-700 bg-indigo-50/60 dark:bg-indigo-950/40 hover:bg-indigo-100/80 dark:hover:bg-indigo-900/50 text-indigo-900 dark:text-indigo-200 text-xs font-bold flex items-center justify-center gap-2 transition"
                    >
                      <Plus className="w-4 h-4" />
                      <span>افزودن نوبت مصرف دیگر برای این دارو</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Section 3: Discontinue Other Medications (Optional) */}
              {eligibleActiveMeds.filter((m) => m.id !== activityMed.id).length > 0 && (
                <div className="p-3.5 rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 space-y-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activityDiscontinueOther}
                      onChange={(e) => setActivityDiscontinueOther(e.target.checked)}
                      className="w-4 h-4 rounded text-rose-600 focus:ring-rose-500"
                    />
                    <span className="text-xs font-black text-rose-950 dark:text-rose-200">
                      این نسخه داروی دیگری را لغو / متوقف می‌کند (جایگزینی دارو)
                    </span>
                  </label>

                  {activityDiscontinueOther && (
                    <div className="pt-2 border-t border-rose-200/60 dark:border-rose-900/50 space-y-3">
                      <label className="block text-[11px] font-bold text-rose-900 dark:text-rose-300">
                        داروهایی که باید متوقف شوند را انتخاب کنید:
                      </label>
                      <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                        {eligibleActiveMeds
                          .filter((m) => m.id !== activityMed.id)
                          .map((m) => {
                            const isSelected = activitySelectedDiscontinueIds.includes(m.id);
                            return (
                              <label
                                key={m.id}
                                className={`flex items-center justify-between p-2 rounded-xl border text-xs font-bold cursor-pointer transition ${
                                  isSelected
                                    ? "bg-rose-100 dark:bg-rose-900/40 border-rose-300 dark:border-rose-700 text-rose-950 dark:text-rose-200"
                                    : "bg-white dark:bg-slate-800 border-rose-200 dark:border-rose-900/40 text-slate-700 dark:text-slate-300 hover:bg-rose-50/50"
                                }`}
                              >
                                <div className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setActivitySelectedDiscontinueIds((prev) => [...prev, m.id]);
                                      } else {
                                        setActivitySelectedDiscontinueIds((prev) => prev.filter((id) => id !== m.id));
                                      }
                                    }}
                                    className="w-3.5 h-3.5 rounded text-rose-600"
                                  />
                                  <span>{m.nameFa}</span>
                                </div>
                                {m.boxNumber && (
                                  <span className="text-xs text-slate-500 dark:text-slate-400">
                                    کد {toPersianDigits(m.boxNumber)}
                                  </span>
                                )}
                              </label>
                            );
                          })}
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-rose-900 dark:text-rose-300 mb-1">
                          علت بالینی قطع دارو:
                        </label>
                        <input
                          type="text"
                          value={activityDiscontinueReason}
                          onChange={(e) => setActivityDiscontinueReason(e.target.value)}
                          placeholder="علت بالینی قطع یا جایگزینی دارو..."
                          className="w-full px-3 py-2 rounded-xl border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/80 dark:bg-slate-800/80 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsActivityModalOpen(false);
                  setActivityMed(null);
                }}
                className="px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={activitySubmitting}
                onClick={handleSaveActivity}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-lg shadow-indigo-600/30 transition active:scale-95 disabled:opacity-50"
              >
                {activitySubmitting ? "در حال ثبت..." : "ثبت نسخه و زمان‌بندی"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

