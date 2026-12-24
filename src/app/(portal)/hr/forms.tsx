"use client";

import { useState, type FormEvent, type HTMLAttributes, type ReactNode } from "react";
import JalaliDatePicker from "@/components/JalaliDatePicker";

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

export function JalaliDateField({
  name,
  label,
  value = "",
  optional = false,
  placeholder = "مثلاً ۱۴۰۴/۰۱/۰۱",
}: {
  name: string;
  label: string;
  value?: string;
  optional?: boolean;
  placeholder?: string;
}) {
  const [iso, setIso] = useState(value);
  return (
    <div className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200 w-48 max-w-full">
      <span>{label}</span>
      <input type="hidden" name={name} value={iso} required={!optional} />
      <JalaliDatePicker
        value={iso}
        onChange={setIso}
        required={!optional}
        ariaLabel={label}
        placeholder={placeholder}
      />
    </div>
  );
}
