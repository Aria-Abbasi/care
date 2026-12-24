"use client";

import { useState, type FormEvent, type HTMLAttributes, type ReactNode } from "react";
import JalaliDatePicker from "@/components/JalaliDatePicker";
import { isoToJalali, jalaliToISO, toEnglishDigits } from "@/lib/jalali";

function makeIdemKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function Form({
  id = "",
  op,
  title,
  target = "",
  danger = false,
  confirmMessage,
  children,
}: {
  id?: string;
  op: string;
  title: string;
  target?: string;
  danger?: boolean;
  confirmMessage?: string;
  children?: ReactNode;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [idemKey] = useState<string>(() => makeIdemKey());

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    if (submitting) {
      e.preventDefault();
      return;
    }
    if (confirmMessage && typeof window !== "undefined") {
      if (!window.confirm(confirmMessage)) {
        e.preventDefault();
        return;
      }
    }
    setSubmitting(true);
  }

  return (
    <form
      action="/api/hr"
      method="post"
      autoComplete="off"
      onSubmit={handleSubmit}
      className="flex flex-wrap items-end gap-3 my-3"
    >
      <input type="hidden" name="personId" value={id} />
      <input type="hidden" name="action" value={op} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="idempotencyKey" value={idemKey} />
      {children}
      <button
        type="submit"
        disabled={submitting}
        className={`min-h-11 rounded-xl text-white px-4 py-2 text-xs font-bold transition disabled:opacity-50 ${
          danger
            ? "bg-rose-700 hover:bg-rose-800"
            : "bg-teal-700 hover:bg-teal-800"
        }`}
      >
        {submitting ? "در حال ثبت..." : title}
      </button>
    </form>
  );
}

export function Input({
  name,
  label,
  type = "text",
  value,
  optional = false,
  placeholder,
  pattern,
  inputMode,
  dir,
}: {
  name: string;
  label: string;
  type?: string;
  value?: string;
  optional?: boolean;
  placeholder?: string;
  pattern?: string;
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
  dir?: "rtl" | "ltr";
}) {
  return (
    <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200 min-w-0">
      <span>{label}</span>
      <input
        required={!optional}
        type={type}
        name={name}
        defaultValue={value}
        placeholder={placeholder}
        pattern={pattern}
        inputMode={inputMode}
        dir={dir}
        className="min-h-11 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-xl px-3 py-2 w-48 max-w-full text-xs font-medium text-slate-900 dark:text-slate-100"
      />
    </label>
  );
}

/**
 * Dual-mode Jalali date field: supports both direct Jalali text entry
 * (e.g. 1404/01/15 or 1369/01/01) AND the accessible JalaliDatePicker dialog.
 * Always submits canonical Jalali or ISO string cleanly for server-side parseHrDate.
 */
export function JalaliDateField({
  name,
  label,
  value = "",
  optional = false,
  placeholder = "مثلاً 1404/01/01",
}: {
  name: string;
  label: string;
  value?: string;
  optional?: boolean;
  placeholder?: string;
}) {
  const initialDisplay = value ? toEnglishDigits(isoToJalali(value)) : "";
  const [text, setText] = useState(initialDisplay);
  const [iso, setIso] = useState(value);

  function handleTextChange(raw: string) {
    setText(raw);
    const norm = toEnglishDigits(raw.trim());
    if (/^1[2345]\d{2}[/-]\d{1,2}[/-]\d{1,2}$/.test(norm)) {
      const converted = jalaliToISO(norm.replace(/-/g, "/"));
      setIso(converted);
    } else if (/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/.test(norm)) {
      setIso(norm);
    } else {
      setIso("");
    }
  }

  function handlePickerChange(nextIso: string) {
    setIso(nextIso);
    setText(nextIso ? toEnglishDigits(isoToJalali(nextIso)) : "");
  }

  return (
    <div className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200 w-52 max-w-full">
      <span>{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          name={name}
          aria-label={label}
          required={!optional}
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder={placeholder}
          dir="ltr"
          className="min-h-11 min-w-0 flex-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-xl px-2.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100"
        />
        <div className="w-11 shrink-0">
          <JalaliDatePicker
            value={iso}
            onChange={handlePickerChange}
            ariaLabel={label}
            placeholder=""
            className="justify-center px-2"
          />
        </div>
      </div>
    </div>
  );
}
