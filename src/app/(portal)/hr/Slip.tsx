"use client";

import { downloadReport } from "@/lib/reportPdf";

export default function Slip({
  month,
  title = "فیش حقوقی",
  lines,
}: {
  month: string;
  title?: string;
  lines: string[];
}) {
  function handleDownload() {
    const blocks = lines.map((text, idx) => ({
      text,
      heading: idx === 0 || text.startsWith("خالص پرداختی") || text.startsWith("— "),
    }));
    void downloadReport(title, `payslip-${month}.pdf`, blocks);
  }

  function handlePrint() {
    if (typeof window !== "undefined") {
      window.print();
    }
  }

  return (
    <div className="no-print flex flex-wrap items-center gap-2 my-2">
      <button
        type="button"
        className="min-h-11 rounded-xl bg-teal-700 hover:bg-teal-800 text-white px-4 py-2 text-xs font-bold transition"
        onClick={handleDownload}
      >
        دریافت فیش PDF
      </button>
      <button
        type="button"
        className="min-h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 px-4 py-2 text-xs font-bold transition"
        onClick={handlePrint}
      >
        چاپ فیش
      </button>
    </div>
  );
}
