"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import {
  formatJalaliDate,
  formatJalaliLong,
  isoToJalali,
  jalaliToISO,
  tehranMoment,
  tehranTodayISO,
  toEnglishDigits,
  toPersianDigits,
} from "@/lib/jalali";

/** Calendar day parts in the Jalali calendar (jm is 1-12). */
interface JalaliParts {
  jy: number;
  jm: number;
  jd: number;
}

interface PanelPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

export interface JalaliDatePickerProps {
  /** Gregorian "YYYY-MM-DD" (the API/form shape), or "" when empty. */
  value: string;
  /** Emits the same Gregorian "YYYY-MM-DD" shape, or "" when cleared. */
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  /** Accessible name for the trigger (the visible label stays outside). */
  ariaLabel: string;
  placeholder?: string;
  className?: string;
}

// useLayoutEffect on the client (position before paint), useEffect on the
// server so SSR does not log the "layout effect does nothing on the server"
// warning for this client component.
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const WEEKDAY_LABELS = [
  { short: "شن", full: "شنبه" },
  { short: "یک", full: "یک‌شنبه" },
  { short: "دو", full: "دوشنبه" },
  { short: "سه", full: "سه‌شنبه" },
  { short: "چهار", full: "چهارشنبه" },
  { short: "پنج", full: "پنج‌شنبه" },
  { short: "جمعه", full: "جمعه" },
];

/** "۱۴۰۳/۰۳/۰۲" -> { jy: 1403, jm: 3, jd: 2 }; null when not a display date. */
function parseJalaliDisplay(display: string): JalaliParts | null {
  if (!display) return null;
  const [yearPart, monthPart, dayPart] = toEnglishDigits(display).split("/");
  const jy = Number(yearPart);
  const jm = Number(monthPart);
  const jd = Number(dayPart);
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) return null;
  if (jy <= 0 || jm < 1 || jm > 12 || jd < 1) return null;
  return { jy, jm, jd };
}

/** Noon-anchored Tehran moment for a Gregorian "YYYY-MM-DD" so the calendar
 *  day never shifts when the browser timezone differs from Tehran. */
function dayMoment(iso: string) {
  return tehranMoment(`${iso}T12:00:00+03:30`).locale("en");
}

/**
 * Accessible Jalali (Persian) date picker.
 *
 * The public value stays a Gregorian "YYYY-MM-DD" string so existing API
 * payloads and validations are untouched; only the UI speaks Jalali. The
 * trigger shows the formatted Jalali day, and the dialog panel is portalled to
 * <body> so it can escape modal overflow clipping while staying 44px-touchable.
 */
export function JalaliDatePicker({
  value,
  onChange,
  disabled = false,
  required = false,
  ariaLabel,
  placeholder = "انتخاب تاریخ",
  className = "",
}: JalaliDatePickerProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ jy: number; jm: number }>({ jy: 0, jm: 1 });
  const [focusDay, setFocusDay] = useState(1);
  const [position, setPosition] = useState<PanelPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const selectedParts = value ? parseJalaliDisplay(isoToJalali(value)) : null;
  const selectedISO = selectedParts
    ? jalaliToISO(selectedParts.jy, selectedParts.jm, selectedParts.jd)
    : "";
  const todayISO = tehranTodayISO();
  const invalidValue = Boolean(value) && !selectedParts;

  // Viewed month, derived from Jalali parts (never from manual month math).
  const firstISO = view.jy > 0 ? jalaliToISO(view.jy, view.jm, 1) : "";
  const firstMoment = firstISO ? dayMoment(firstISO) : null;
  const daysInMonth = firstMoment ? firstMoment.jDaysInMonth() : 0;
  // Saturday is the first column: moment's day() is 0=Sunday, so +1 % 7 gives
  // Saturday=0 ... Friday=6 without touching the calendar arithmetic.
  const leadingBlanks = firstMoment ? (firstMoment.day() + 1) % 7 : 0;
  const monthLabel = firstMoment
    ? toPersianDigits(firstMoment.clone().locale("fa").format("jMMMM jYYYY"))
    : "";

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    setPosition(null);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  function openPanel() {
    const todayParts = parseJalaliDisplay(isoToJalali(tehranTodayISO()));
    const pickedParts = value ? parseJalaliDisplay(isoToJalali(value)) : null;
    const base = pickedParts ?? todayParts;
    if (!base) return;
    setView({ jy: base.jy, jm: base.jm });
    setFocusDay(base.jd);
    setPosition(null);
    setOpen(true);
  }

  function togglePanel() {
    if (open) {
      setOpen(false);
      setPosition(null);
      return;
    }
    openPanel();
  }

  function selectDay(iso: string) {
    onChange(iso);
    closeAndFocusTrigger();
  }

  function clearValue() {
    onChange("");
    closeAndFocusTrigger();
  }

  function selectToday() {
    const iso = tehranTodayISO();
    onChange(iso);
    const parts = parseJalaliDisplay(isoToJalali(iso));
    if (parts) {
      setView({ jy: parts.jy, jm: parts.jm });
      setFocusDay(parts.jd);
    }
    closeAndFocusTrigger();
  }

  /** Move the viewed month with moment's jMonth unit (no manual rollover). */
  function navigateMonth(delta: number, keepDay: boolean) {
    if (!firstISO) return;
    const target = dayMoment(firstISO).add(delta, "jMonth");
    const nextYear = target.jYear();
    const nextMonth = target.jMonth() + 1;
    const nextDays = target.jDaysInMonth();
    setView({ jy: nextYear, jm: nextMonth });
    setFocusDay((current) => (keepDay ? Math.min(current, nextDays) : 1));
  }

  /** Move focus by whole days, crossing month boundaries when needed. */
  function moveFocusByDays(delta: number) {
    const currentISO = jalaliToISO(view.jy, view.jm, focusDay);
    if (!currentISO) return;
    const targetISO = dayMoment(currentISO).add(delta, "day").format("YYYY-MM-DD");
    const parts = parseJalaliDisplay(isoToJalali(targetISO));
    if (!parts) return;
    setView({ jy: parts.jy, jm: parts.jm });
    setFocusDay(parts.jd);
  }

  function handleGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      // The panel inherits RTL: left is forwards (next day), right is backwards.
      case "ArrowLeft":
        event.preventDefault();
        moveFocusByDays(1);
        break;
      case "ArrowRight":
        event.preventDefault();
        moveFocusByDays(-1);
        break;
      case "ArrowUp":
        event.preventDefault();
        moveFocusByDays(-7);
        break;
      case "ArrowDown":
        event.preventDefault();
        moveFocusByDays(7);
        break;
      case "Home":
        event.preventDefault();
        setFocusDay(1);
        break;
      case "End":
        event.preventDefault();
        setFocusDay(daysInMonth);
        break;
      case "PageUp":
        event.preventDefault();
        navigateMonth(-1, true);
        break;
      case "PageDown":
        event.preventDefault();
        navigateMonth(1, true);
        break;
      // Enter/Space are handled natively by the day buttons.
      default:
        break;
    }
  }

  // Keep the portalled panel glued to its trigger (and flip it above when the
  // space below is too small). Scroll may come from any ancestor, so capture.
  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      if (rect.width === 0 || rect.bottom < 0 || rect.top > viewportHeight) {
        setOpen(false);
        setPosition(null);
        return;
      }

      const width = Math.max(0, Math.min(22 * 16, viewportWidth - 16));
      const maxLeft = Math.max(8, viewportWidth - width - 8);
      const left = Math.min(Math.max(8, rect.left), maxLeft);

      const maxHeight = Math.max(1, viewportHeight - 16);
      const panelHeight = Math.min(panel?.offsetHeight ?? 360, maxHeight);
      const spaceBelow = viewportHeight - rect.bottom - 8;
      const spaceAbove = rect.top - 8;
      const wantedTop =
        spaceBelow >= panelHeight || spaceBelow >= spaceAbove
          ? rect.bottom + 8
          : rect.top - panelHeight - 8;
      const top = Math.min(Math.max(8, wantedTop), Math.max(8, viewportHeight - panelHeight - 8));

      setPosition({ top, left, width, maxHeight });
    };

    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, view.jy, view.jm]);

  // Outside pointerdown closes without stealing focus back from the page.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
      setPosition(null);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [open]);

  // Escape closes the panel and returns focus to the trigger. Capture phase so
  // an enclosing modal's own Escape handler does not also close the modal.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open, closeAndFocusTrigger]);

  // Move focus to the selected day (or today / first of month) when opening and
  // after roving-tabindex movement. The old day button is removed by re-render,
  // so focusing the new [data-jalali-day] node is required.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const dayButton = panel.querySelector<HTMLButtonElement>(
      `[data-jalali-day="${focusDay}"]`
    );
    dayButton?.focus();
  }, [open, focusDay, view.jy, view.jm]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      setPosition(null);
    }
  }, [disabled, open]);

  const triggerClasses = [
    "inline-flex w-full min-h-11 items-center gap-2 px-3 py-2 rounded-xl",
    "border border-slate-200 dark:border-slate-700",
    "bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100",
    "text-right transition focus:outline-none focus:border-care-500",
    "focus-visible:ring-2 focus-visible:ring-care-500/40",
    "disabled:opacity-50 disabled:cursor-not-allowed",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={togglePanel}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-required={required || undefined}
        aria-invalid={invalidValue || undefined}
        className={triggerClasses}
      >
        <CalendarDays className="w-4 h-4 shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${value ? "" : "text-slate-400 dark:text-slate-500"}`}>
          {value ? formatJalaliDate(value) : placeholder}
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="false"
            aria-label={`تقویم ${ariaLabel}`}
            dir="rtl"
            style={{
              position: "fixed",
              top: position ? position.top : -9999,
              left: position ? position.left : -9999,
              width: position ? position.width : "min(22rem, calc(100vw - 16px))",
              maxHeight: position ? position.maxHeight : "calc(100vh - 16px)",
              visibility: position ? "visible" : "hidden",
            }}
            className="z-[60] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            {/* Month header: Persian month + year, 44px month navigation. */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => navigateMonth(-1, false)}
                aria-label="ماه قبل"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-600 transition hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-care-500 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="min-w-0 flex-1 text-center text-sm font-black" aria-live="polite">
                {monthLabel}
              </div>
              <button
                type="button"
                onClick={() => navigateMonth(1, false)}
                aria-label="ماه بعد"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-600 transition hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-care-500 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Saturday-first weekday header (matches the RTL grid order). */}
            <div className="grid grid-cols-7 gap-0.5 border-b border-slate-100 pb-1 dark:border-slate-800">
              {WEEKDAY_LABELS.map((day) => (
                <div
                  key={day.full}
                  className="text-center text-[10px] font-black text-slate-500 dark:text-slate-400"
                >
                  <abbr title={day.full} className="no-underline">
                    {day.short}
                  </abbr>
                </div>
              ))}
            </div>

            <div
              role="group"
              aria-label="روزهای ماه"
              onKeyDown={handleGridKeyDown}
              className="mt-1 grid grid-cols-7 gap-0.5"
            >
              {Array.from({ length: leadingBlanks }).map((_, index) => (
                <span key={`blank-${index}`} aria-hidden="true" />
              ))}
              {Array.from({ length: daysInMonth }).map((_, index) => {
                const day = index + 1;
                const iso = jalaliToISO(view.jy, view.jm, day);
                const isSelected = Boolean(iso) && iso === selectedISO;
                const isToday = iso === todayISO;
                const isFocusTarget = day === focusDay;
                return (
                  <button
                    key={iso || day}
                    type="button"
                    data-jalali-day={day}
                    tabIndex={isFocusTarget ? 0 : -1}
                    onClick={() => selectDay(iso)}
                    aria-label={formatJalaliLong(iso)}
                    aria-current={isToday ? "date" : undefined}
                    aria-pressed={isSelected}
                    className={`min-h-11 min-w-11 rounded-xl text-sm font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-care-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 ${
                      isSelected
                        ? "bg-care-700 text-white shadow-xs hover:bg-care-800"
                        : isToday
                          ? "border border-care-500 bg-care-50 text-care-800 hover:bg-care-100 dark:bg-emerald-950/40 dark:text-care-300 dark:hover:bg-emerald-900/50"
                          : "border border-transparent text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    }`}
                  >
                    {toPersianDigits(day)}
                  </button>
                );
              })}
            </div>

            {/* Footer: today and a real clear that emits "". */}
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
              <button
                type="button"
                onClick={selectToday}
                className="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-xs font-black text-care-700 transition hover:bg-care-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-care-500 dark:text-care-300 dark:hover:bg-emerald-950/40"
              >
                امروز
              </button>
              <button
                type="button"
                onClick={clearValue}
                className="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-xs font-black text-slate-500 transition hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                پاک کردن
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export default JalaliDatePicker;
