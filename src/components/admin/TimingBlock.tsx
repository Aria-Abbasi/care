"use client";

import { CalendarDays, Clock, Repeat, Trash2 } from "lucide-react";
import { toPersianDigits } from "@/lib/jalali";
import {
  SCHEDULE_WEEK_DAYS,
  type ScheduleIntervalUnit,
  type ScheduleTimingBlock,
} from "@/lib/scheduleForm";

export interface TimingBlockProps {
  /** The block being edited (exactly one clock time). */
  value: ScheduleTimingBlock;
  /** Apply a partial update; the parent owns the block array. */
  onChange: (patch: Partial<ScheduleTimingBlock>) => void;
  /** Zero-based position inside the form (used for labels). */
  index?: number;
  /** Number of blocks in the form; a block can be removed only when > 1. */
  total?: number;
  onRemove?: () => void;
  /** Meal-relative blocks show the computed time instead of an interval. */
  mealRelative?: boolean;
  /** When true the computed clock time is shown read-only (meal-relative). */
  timeReadOnly?: boolean;
  timeLabel?: string;
  /** Extra per-block controls (meal timing mode / meal relation). */
  extra?: React.ReactNode;
  /** Extra footer content (requires-note, live summary). */
  footer?: React.ReactNode;
  disabled?: boolean;
}

/**
 * Shared per-block timing editor.
 *
 * Both the schedules page form and the medication activity modal render one
 * TimingBlock per clock time. The block owns a single time, a custom-only
 * start date, its interval and an optional end date (interval + end date share
 * one row), plus the active weekdays.
 */
export function TimingBlock({
  value,
  onChange,
  index = 0,
  total = 1,
  onRemove,
  mealRelative = false,
  timeReadOnly = false,
  timeLabel = "ساعت اجرا",
  extra,
  footer,
  disabled = false,
}: TimingBlockProps) {
  const blockNumber = toPersianDigits(index + 1);
  const canRemove = Boolean(onRemove) && total > 1;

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
              ? `وعده‌محور (ساعت ${toPersianDigits(value.targetTime)})`
              : `ساعت ${toPersianDigits(value.targetTime)}`}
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

      {/* One clock time + a custom-only start date. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300 mb-1">
            {timeLabel}: <span className="text-rose-500">*</span>
          </label>
          {timeReadOnly ? (
            <div className="w-full min-h-9 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-sm font-black font-mono text-emerald-900 dark:text-emerald-200 flex items-center justify-between">
              <span>{toPersianDigits(value.targetTime)}</span>
              <Clock className="w-3.5 h-3.5" />
            </div>
          ) : (
            <input
              type="time"
              required
              disabled={disabled}
              value={value.targetTime}
              onChange={(e) => onChange({ targetTime: e.target.value })}
              aria-label={`${timeLabel} نوبت ${blockNumber}`}
              className="w-full min-h-9 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-black font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 disabled:opacity-50"
            />
          )}
        </div>

        <div>
          <label className="block text-[11px] font-black text-slate-700 dark:text-slate-300 mb-1">
            تاریخ شروع (دلخواه): <span className="text-rose-500">*</span>
          </label>
          <div className="relative">
            <CalendarDays className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="date"
              required
              disabled={disabled}
              value={value.startDate}
              onChange={(e) => onChange({ startDate: e.target.value })}
              aria-label={`تاریخ شروع نوبت ${blockNumber}`}
              className="w-full min-h-9 pl-3 pr-9 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-care-500 disabled:opacity-50"
            />
          </div>
        </div>
      </div>

      {/* Form-specific timing controls (meal mode / meal relation). */}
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
          <input
            type="date"
            disabled={disabled}
            value={value.endDate}
            onChange={(e) => onChange({ endDate: e.target.value })}
            aria-label={`تاریخ پایان نوبت ${blockNumber}`}
            className="w-full min-h-9 px-3 py-1.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold text-xs focus:outline-none focus:border-amber-500 disabled:opacity-50"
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

      {footer}
    </div>
  );
}

export default TimingBlock;
