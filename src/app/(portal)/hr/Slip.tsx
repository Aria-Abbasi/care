"use client";
import { downloadReport } from "@/lib/reportPdf";
export default function Slip({
  month,
  lines,
}: {
  month: string;
  lines: string[];
}) {
  return (
    <button
      className="rounded-lg bg-teal-700 text-white p-3 my-2"
      onClick={() =>
        downloadReport(
          "فیش حقوقی",
          "payslip-" + month + ".pdf",
          lines.map((text) => ({ text })),
        )
      }
    >
      دریافت فیش PDF
    </button>
  );
}
