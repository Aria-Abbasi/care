"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { downloadReport, type ReportBlock } from "@/lib/reportPdf";

export function ReportPdfButton({ title, file, disabled, blocks, roles }: {
  roles: string[];
  title: string;
  file: string;
  disabled: boolean;
  blocks: () => ReportBlock[];
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save() {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store" });
      if (!response.ok || !roles.includes((await response.json())?.user?.role)) {
        throw new Error("Unauthorized");
      }
      await downloadReport(title, file, blocks());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" disabled={disabled || busy} onClick={save} aria-busy={busy}
      className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold disabled:opacity-50">
      <Download className="w-4 h-4" />
      {busy ? "در حال ساخت PDF…" : "دانلود PDF فارسی"}
    </button>
    {failed && <p role="alert" className="basis-full text-xs text-rose-600">ساخت PDF ناموفق بود. ورود به سامانه را بررسی و دوباره تلاش کنید.</p>}
  </>;
}
