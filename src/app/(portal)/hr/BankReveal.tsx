"use client";

import { useState } from "react";

export default function BankReveal({
  personId,
  accountId,
}: {
  personId: string;
  accountId: string;
}) {
  const [loading, setLoading] = useState(false);
  const [revealed, setRevealed] = useState<{
    iban: string;
    card: string;
    number: string;
  } | null>(null);
  const [error, setError] = useState("");

  async function handleReveal() {
    if (revealed) {
      setRevealed(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const body = new URLSearchParams({
        action: "revealBank",
        personId,
        target: accountId,
      });
      const res = await fetch("/api/hr", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "امکان نمایش اطلاعات کامل وجود ندارد");
      }
      const data = await res.json();
      setRevealed({
        iban: data.iban,
        card: data.card,
        number: data.number,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "خطا در نمایش اطلاعات");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={handleReveal}
        disabled={loading}
        className="min-h-11 text-xs font-bold text-teal-700 dark:text-teal-400 hover:underline disabled:opacity-50"
      >
        {loading
          ? "در حال رمزگشایی..."
          : revealed
            ? "پنهان کردن اطلاعات کامل حساب"
            : "نمایش اطلاعات کامل حساب (ثبت در گزارش ممیزی)"}
      </button>
      {error && <p className="text-xs text-rose-600 mt-1">{error}</p>}
      {revealed && (
        <div className="mt-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-3 text-xs space-y-1">
          <p>
            شبا: <bdi dir="ltr" className="font-mono">{revealed.iban}</bdi>
          </p>
          <p>
            شماره کارت: <bdi dir="ltr" className="font-mono">{revealed.card}</bdi>
          </p>
          <p>
            شماره حساب: <bdi dir="ltr" className="font-mono">{revealed.number}</bdi>
          </p>
        </div>
      )}
    </div>
  );
}
