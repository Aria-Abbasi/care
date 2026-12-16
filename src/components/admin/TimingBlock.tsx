"use client";

import { Check, Clock, Repeat, Sparkles, Trash2, Utensils } from "lucide-react";
import { toPersianDigits } from "@/lib/jalali";
import JalaliDatePicker from "@/components/JalaliDatePicker";
import {
  computeMealRelativeTargetTime,
  formatBlockSummary,
  resolveMealSlotName,
  SCHEDULE_WEEK_DAYS,
  type MealRelationDirection,
  type MealSlotLike,
  type ScheduleIntervalUnit,
  type ScheduleTimingBlock,
  type ScheduleTimingMode,
} from "@/lib/scheduleForm";

/** Built-in meal times used until the admin meal-slot list is available. */
const FALLBACK_MEAL_SLOTS: MealSlotLike[] = [
  { name: "BREAKFAST", labelFa: "صبحانه", defaultTime: "08:30" },
  { name: "MORNING_SNACK", labelFa: "میان‌وعده صبح", defaultTime: "10:30" },
  { name: "LUNCH", labelFa: "ناهار", defaultTime: "13:00" },
  { name: "AFTERNOON_SNACK", labelFa: "میان‌وعده عصر", defaultTime: "17:00" },
  { name: "DINNER", labelFa: "شام", defaultTime: "20:30" },
];

const MEAL_RELATION_OPTIONS: Array<{ id: MealRelationDirection; label: string }> = [
  { id: "AFTER", label: "بعد از" },
  { id: "WITH", label: "همزمان با" },
  { id: "BEFORE", label: "قبل از" },
];

export interface TimingBlockProps {
  /** The block being edited (exactly one clock time + its own timing mode). */
  value: ScheduleTimingBlock;
  /** Apply a partial update; the parent owns the block array. */
  onChange: (patch: Partial<ScheduleTimingBlock>) => void;
  /** Zero-based position inside the form (used for labels). */
  index?: number;
  /** Number of blocks in the form; a block can be removed only when > 1 unless allowEmpty is true. */
  total?: number;
  allowEmpty?: boolean;
  onRemove?: () => void;
  /** Reference meal slots used by this block's own meal-relative mode. */
  mealSlots?: MealSlotLike[];
  timeLabel?: string;
  /** Extra per-block controls (e.g. the optional food-relation select). */
  extra?: React.ReactNode;
  /** Extra footer content (requires-note, live summary). */
  footer?: React.ReactNode;
  disabled?: boolean;
}

/**
 * Shared per-block timing editor.
 *
 * Both the schedules page form and the medication activity modal render one
 * TimingBlock per clock time. Every block owns its own timing mode (fixed clock
 * time or meal-relative), its own meal fields, its own time, custom-only start
 * date, interval and optional end date, plus the active weekdays. Because the
 * mode lives on the block, one form can mix fixed and meal-based blocks.
 */
export function TimingBlock({
  value,
  onChange,
  index = 0,
  total = 1,
  allowEmpty = false,
  onRemove,
  mealSlots = [],
  timeLabel = "ساعت اجرا",
  extra,
  footer,
  disabled = false,
}: TimingBlockProps) {
  const blockNumber = toPersianDigits(index + 1);
  const canRemove = Boolean(onRemove) && (allowEmpty || total > 1);
  const availableMealSlots = mealSlots.length > 0 ? mealSlots : FALLBACK_MEAL_SLOTS;
  const mealRelative = value.timingMode === "MEAL_RELATIVE";
  const resolvedMealSlot = resolveMealSlotName(value.mealSlot, availableMealSlots);
  const mealComputation = computeMealRelativeTargetTime(
    resolvedMealSlot,
    value.mealOffsetRelation,
    value.mealOffsetHours,
    value.mealOffsetMinutes,
    availableMealSlots
  );
  const displayedTime = mealRelative ? mealComputation.time : value.targetTime;
  // One shared one-line description, rendered under every block in both forms.
  const blockSummary = formatBlockSummary({
    ...value,
    mealSlot: resolvedMealSlot,
    mealSlots: availableMealSlots,
  });

  /** Patch this block's meal fields and keep its derived clock time in sync. */
  function changeMealFields(patch: Partial<ScheduleTimingBlock>) {
    const next = { ...value, ...patch };
    const nextMealSlot = resolveMealSlotName(next.mealSlot, availableMealSlots);
    const { time } = computeMealRelativeTargetTime(
      nextMealSlot,
      next.mealOffsetRelation,
      next.mealOffsetHours,
      next.mealOffsetMinutes,
      availableMealSlots
    );
    onChange({ ...patch, mealSlot: nextMealSlot, targetTime: time });
  }

  function changeTimingMode(mode: ScheduleTimingMode) {
    if (mode === value.timingMode) return;
    if (mode === "MEAL_RELATIVE") {
      // Switching to meal-relative derives this block's own clock time and
      // reconciles mealSlot against the active meal-slot list.
      onChange({ timingMode: mode, mealSlot: resolvedMealSlot, targetTime: mealComputation.time });
      return;
    }
    onChange({ timingMode: mode });
  }

  return (
    <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900 shadow-xs space-y-3">
      {/* Block header: one time per block, with an explicit remove action. */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-[11px] font-black shrink-0">
            نوبت {blockNumber}
          </span>
          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
            {mealRelative
              ? `وعده‌محور (ساعت ${toPersianDigits(displayedTime)})`
              : `ساعت ${toPersianDigits(displayedTime)}`}
          </span>
        </div>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            disabled={disabled}
            aria-label={`حذف نوبت ${blockNumber}`}
            className="inline-flex items-center justify-center min-h-9 min-w-9 px-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 transition text-[11px] font-bold gap-1 disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">حذف</span>
          </button>
        )}
      </div>

      {/* This block's own timing mode: unmistakably mutually exclusive radio cards */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[11px] font-black text-slate-700 dark:text-slate-200">
            روش زمان‌بندی این نوبت (فقط یکی را انتخاب کنید):
          </span>
          <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500">
            {mealRelative ? "حالت فعال: وعده‌محور" : "حالت فعال: ساعت مشخص"}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label={`نحوه زمان‌بندی نوبت ${blockNumber}`}
          className="grid grid-cols-1 sm:grid-cols-2 gap-2"
        >
          <button
            type="button"
            role="radio"
            aria-checked={!mealRelative}
            disabled={disabled}
            onClick={() => changeTimingMode("FIXED")}
            className={`relative text-right p-3 rounded-2xl border-2 transition flex items-start gap-2.5 disabled:opacity-40 ${
              !mealRelative
                ? "border-indigo-500 dark:border-indigo-400 bg-indigo-50/80 dark:bg-indigo-950/40 shadow-sm ring-2 ring-indigo-500/20"
                : "border-slate-200 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-800/40 opacity-65 hover:opacity-100 hover:border-slate-300 dark:hover:border-slate-600"
            }`}
          >
            <span
              className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 transition ${
                !mealRelative
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900"
              }`}
            >
              {!mealRelative && <Check className="w-2.5 h-2.5 stroke-[3.5]" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={`text-xs font-black flex items-center gap-1.5 ${
                    !mealRelative
                      ? "text-indigo-950 dark:text-indigo-100"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>بر اساس ساعت مشخص</span>
                </span>
                {!mealRelative && (
                  <span className="px-1.5 py-0.5 rounded-md bg-indigo-600 text-white text-[9px] font-black shrink-0">
                    انتخاب‌شده
                  </span>
                )}
              </div>
              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                اجرا در یک ساعت ثابت دلخواه (مثلاً ۰۸:۰۰)
              </p>
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={mealRelative}
            disabled={disabled}
            onClick={() => changeTimingMode("MEAL_RELATIVE")}
            className={`relative text-right p-3 rounded-2xl border-2 transition flex items-start gap-2.5 disabled:opacity-40 ${
              mealRelative
                ? "border-emerald-500 dark:border-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/40 shadow-sm ring-2 ring-emerald-500/20"
                : "border-slate-200 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-800/40 opacity-65 hover:opacity-100 hover:border-slate-300 dark:hover:border-slate-600"
            }`}
          >
            <span
              className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 transition ${
                mealRelative
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900"
              }`}
            >
              {mealRelative && <Check className="w-2.5 h-2.5 stroke-[3.5]" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={`text-xs font-black flex items-center gap-1.5 ${
                    mealRelative
                      ? "text-emerald-950 dark:text-emerald-100"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  <Utensils className="w-3.5 h-3.5 shrink-0" />
                  <span>بر اساس وعده غذایی</span>
                </span>
                {mealRelative && (
                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-600 text-white text-[9px] font-black shrink-0">
                    انتخاب‌شده
                  </span>
                )}
              </div>
              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                محاسبه خودکار ساعت نسبت به صبحانه، ناهار یا شام
              </p>
            </div>
          </button>
        </div>

        {/* Active timing configuration panel: shows ONLY the active mode's controls */}
        {mealRelative ? (
          <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300/80 dark:border-emerald-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-black text-emerald-950 dark:text-emerald-200">
              <span className="flex items-center gap-1.5">
                <Utensils className="w-3.5 h-3.5" />
                <span>تنظیمات زمان‌بندی وعده‌محور</span>
              </span>
              <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                ساعت به‌صورت خودکار محاسبه می‌شود
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-emerald-950 dark:text-emerald-200 mb-1">
                  وعده غذایی مبنا:
                </label>
                <select
                  disabled={disabled}
                  value={resolvedMealSlot}
                  aria-label={`وعده غذایی مبنای نوبت ${blockNumber}`}
                  onChange={(e) => changeMealFields({ mealSlot: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 disabled:opacity-50"
                >
                  {availableMealSlots.map((ms) => (
                    <option key={ms.name} value={ms.name}>
                      {ms.labelFa || ms.name} (پایه: {toPersianDigits(ms.defaultTime || "--:--")})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-emerald-950 dark:text-emerald-200 mb-1">
                  نسبت با وعده:
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {MEAL_RELATION_OPTIONS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={value.mealOffsetRelation === r.id}
                      aria-label={`${r.label} وعده در نوبت ${blockNumber}`}
                      onClick={() => changeMealFields({ mealOffsetRelation: r.id })}
                      className={`py-1.5 rounded-xl text-[11px] font-bold border transition disabled:opacity-40 ${
                        value.mealOffsetRelation === r.id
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

            {value.mealOffsetRelation !== "WITH" && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  مقدار فاصله زمانی:
                </span>
                <select
                  disabled={disabled}
                  value={value.mealOffsetHours}
                  aria-label={`فاصله ساعتی با وعده نوبت ${blockNumber}`}
                  onChange={(e) => changeMealFields({ mealOffsetHours: Number(e.target.value) })}
                  className="px-2 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 disabled:opacity-50"
                >
                  {[0, 1, 2, 3, 4].map((h) => (
                    <option key={h} value={h}>
                      {toPersianDigits(h)} ساعت
                    </option>
                  ))}
                </select>
                <select
                  disabled={disabled}
                  value={value.mealOffsetMinutes}
                  aria-label={`فاصله دقیقه‌ای با وعده نوبت ${blockNumber}`}
                  onChange={(e) => changeMealFields({ mealOffsetMinutes: Number(e.target.value) })}
                  className="px-2 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 disabled:opacity-50"
                >
                  {[0, 15, 30, 45].map((m) => (
                    <option key={m} value={m}>
                      {toPersianDigits(m)} دقیقه
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="p-2 rounded-xl bg-emerald-100/80 dark:bg-emerald-900/50 border border-emerald-200/80 dark:border-emerald-800 text-emerald-950 dark:text-emerald-100 text-[11px] font-bold flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                <span>{timeLabel} محاسبه‌شده (خودکار):</span>
              </span>
              <span className="font-mono font-black text-sm">{toPersianDigits(displayedTime)}</span>
            </div>
          </div>
        ) : (
          <div className="p-3 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-900/60 space-y-2">
            <label className="block text-[11px] font-black text-indigo-950 dark:text-indigo-200">
              {timeLabel} (ساعت ثابت): <span className="text-rose-500">*</span>
            </label>
            <input
              type="time"
              required
              disabled={disabled}
              value={value.targetTime}
              onChange={(e) => onChange({ targetTime: e.target.value })}
              aria-label={`${timeLabel} نوبت ${blockNumber}`}
              className="w-full min-h-10 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 text-sm font-black font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </div>
        )}
      </div>

      {/* Custom-only start date */}
      <div>
        <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300 mb-1">
          تاریخ شروع (دلخواه): <span className="text-rose-500">*</span>
        </label>
        <JalaliDatePicker
          value={value.startDate}
          onChange={(startDate) => onChange({ startDate })}
          disabled={disabled}
          required
          ariaLabel={`تاریخ شروع نوبت ${blockNumber}`}
          placeholder="انتخاب تاریخ شروع"
        />
      </div>

      {/* Form-specific extra controls (e.g. optional food relation). */}
      {extra}

      {/* Interval + end date on one compact row. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-black text-slate-700 dark:text-slate-300 flex items-center gap-1">
              <Repeat className="w-3.5 h-3.5 text-slate-400" />
              تکرار
            </label>
            {!mealRelative && (
              <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={value.repeatMode === "RECURRING"}
                  onClick={() => onChange({ repeatMode: "RECURRING" })}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition disabled:opacity-40 ${
                    value.repeatMode === "RECURRING"
                      ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                      : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  دوره‌ای
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={value.repeatMode === "ONCE"}
                  onClick={() => onChange({ repeatMode: "ONCE" })}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition disabled:opacity-40 ${
                    value.repeatMode === "ONCE"
                      ? "bg-slate-900 dark:bg-slate-700 text-white shadow-xs"
                      : "text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  یک‌بار
                </button>
              </div>
            )}
          </div>

          {mealRelative ? (
            <span className="inline-flex px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 text-emerald-950 dark:text-emerald-200 text-[11px] font-bold">
              روزانه — وعده‌محور
            </span>
          ) : value.repeatMode === "RECURRING" ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-black text-slate-700 dark:text-slate-300">هر</span>
              <input
                type="number"
                min="1"
                max="1000"
                disabled={disabled}
                aria-label={`تعداد فاصله تکرار نوبت ${blockNumber}`}
                value={value.intervalValue}
                onChange={(e) => onChange({ intervalValue: parseInt(e.target.value, 10) || 1 })}
                className="w-14 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-center font-bold text-xs focus:outline-none focus:border-care-500 disabled:opacity-50"
              />
              <select
                disabled={disabled}
                value={value.intervalUnit}
                aria-label={`واحد فاصله تکرار نوبت ${blockNumber}`}
                onChange={(e) => onChange({ intervalUnit: e.target.value as ScheduleIntervalUnit })}
                className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 disabled:opacity-50"
              >
                <option value="HOURS">ساعت</option>
                <option value="DAYS">روز</option>
                <option value="WEEKS">هفته</option>
              </select>
              <span className="text-[11px] font-black text-slate-700 dark:text-slate-300">یک‌بار</span>
            </div>
          ) : (
            <span className="inline-flex px-2.5 py-1 rounded-lg bg-slate-200/80 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200 text-[11px] font-bold">
              بدون تکرار
            </span>
          )}
        </div>

        <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-black text-amber-950 dark:text-amber-200">
              تاریخ پایان (خالی = بدون پایان)
            </label>
            <span className="text-[10px] font-bold text-amber-800 dark:text-amber-400">
              {value.endDate ? "محدود" : "دائمی"}
            </span>
          </div>
          <JalaliDatePicker
            value={value.endDate}
            onChange={(endDate) => onChange({ endDate })}
            disabled={disabled}
            ariaLabel={`تاریخ پایان نوبت ${blockNumber}`}
            placeholder="بدون پایان (خالی)"
          />
          <p className="text-[10px] font-bold text-amber-800/90 dark:text-amber-400/90 leading-relaxed">
            اگر خالی بماند، نوبت تا زمان غیرفعال‌سازی ادامه دارد.
          </p>
        </div>
      </div>

      {/* Active weekdays for this block. */}
      <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-1.5">
        <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300">
          روزهای فعال در هفته:
        </label>
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
          {SCHEDULE_WEEK_DAYS.map((day) => {
            const isSelected = value.selectedDays.includes(day.id);
            return (
              <button
                type="button"
                key={day.id}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    selectedDays: isSelected
                      ? value.selectedDays.filter((id) => id !== day.id)
                      : [...value.selectedDays, day.id],
                  })
                }
                aria-pressed={isSelected}
                aria-label={`روز ${day.label} نوبت ${blockNumber}`}
                className={`inline-flex items-center justify-center min-h-11 py-1.5 rounded-xl text-xs font-bold border transition disabled:opacity-40 ${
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

      {/* Shared one-line summary of this block (same helper everywhere). */}
      <div className="flex items-start gap-1.5 p-2.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/50 text-[11px] font-bold text-indigo-950 dark:text-indigo-200">
        <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
        <span className="leading-relaxed">
          <span className="font-black">خلاصه نوبت {blockNumber}: </span>
          {blockSummary}
        </span>
      </div>

      {footer}
    </div>
  );
}

export default TimingBlock;
