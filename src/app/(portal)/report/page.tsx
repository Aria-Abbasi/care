"use client";

import type { DvtSummaryResponse } from "@/lib/dvt";
import { formatDurationFa } from "@/lib/duration";
import { TimerDetails, type TimerRecord } from "@/components/admin/TimerRecord";
import { useEffect, useState } from "react";
import { Printer, HeartPulse, Shield, Calendar, User, FileText } from "lucide-react";
import { toPersianDigits, formatJalaliDate, formatJalaliLong, formatJalaliDateTime } from "@/lib/jalali";

interface ReportData {
  patient: {
    fullName: string;
    age: number;
    bloodType: string;
    notes: string;
  };
  metrics: {
    period: string;
    glucoseAvg: number | null;
    glucoseMin: number | null;
    glucoseMax: number | null;
    glucoseSpikes: number | null;
    dailyAvgIntake: number | null;
    dailyAvgOutput: number | null;
    dvtAvgDailyMinutes: number | null;
  };
  activeMedications: Array<{
    boxNumber?: string | null;
    nameFa: string;
    instructions?: string | null;
    doctorName?: string | null;
    doctorOrderNotes?: string | null;
  }>;
  discontinuedMedications: Array<{
    boxNumber?: string | null;
    nameFa: string;
    discontinuedAt?: string | null;
    discontinuedBy?: string | null;
    discontinuedReason?: string | null;
  }>;
  medicationHistory?: Array<{
    id: string;
    actionType: string;
    medicationName: string;
    description: string;
    createdAt: string;
    doctorName?: string | null;
  }>;
  activityLogs?: Array<{ id: string; title: string; date: string; status: string; nurse: string; notes: string | null }>;
  bowelTimeline?: Array<{ id: string; jalaliDateTime: string; text: string }>;
  dvtTotals?: Array<{ side: string; label: string; seconds: number }>;
  sessions?: DvtSummaryResponse["reportSessions"];
  timerEvents?: TimerRecord[];
  dvtMeasurements?: Array<{ date: string; value: number; desc: string | null }>;
  recentIncidents: Array<{
    date: string;
    category: string;
    noteText: string;
  }>;
}

const REPORT_RANGE = "30d";
const REPORT_DAYS = 30;
const REPORT_PERIOD = "۳۰ روز اخیر";

const REPORT_PATIENT = {
  fullName: "آقای جواد یزدانی",
  age: 78,
  bloodType: "A+",
  notes:
    "سابقه DVT پای راست، دیابت ملیتوس نوع ۲، تحت درمان آنتی‌کواگولان (آپیکسابان)، انسولین و رژیم هیدراتاسیون",
};

// When the API has no data we render «—» instead of any fabricated clinical number.
function dash(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : toPersianDigits(v);
}

function buildMetrics(analytics: any): ReportData["metrics"] {
  const kpi = analytics?.kpi ?? {};
  const sugars: number[] = (Array.isArray(analytics?.glucoseChart) ? analytics.glucoseChart : [])
    .map((g: any) => Number(g?.value))
    .filter((v: number) => Number.isFinite(v));

  const totalIntake = Number(kpi.todayIntake) || 0;
  const totalOutput = Number(kpi.todayOutput) || 0;
  const totalDvtMinutes = Number(kpi.uniqueDvtMinutes) || 0;
  const glucoseAvg = Number(kpi.glucoseAvg) || 0;

  return {
    period: REPORT_PERIOD,
    glucoseAvg: sugars.length > 0 && glucoseAvg > 0 ? glucoseAvg : null,
    glucoseMin: sugars.length > 0 ? Math.min(...sugars) : null,
    glucoseMax: sugars.length > 0 ? Math.max(...sugars) : null,
    glucoseSpikes: sugars.length > 0 ? Number(kpi.glucoseSpikesCount) || 0 : null,
    // Daily average = 30-day period sum / 30 days (not the raw period sum).
    dailyAvgIntake: Number(kpi.intakeCount) > 0
      ? Math.round(totalIntake / REPORT_DAYS)
      : null,
    dailyAvgOutput: Number(kpi.outputCount) > 0
      ? Math.round(totalOutput / REPORT_DAYS)
      : null,
    // DVT daily average = period total / 30 days (was wrongly divided by 14).
    dvtAvgDailyMinutes: analytics?.dvtSummary?.uniqueIntervalCount > 0 ? Math.round(totalDvtMinutes / REPORT_DAYS) : null,
  };
}

export default function DoctorReportPage() {
  const [data, setData] = useState<ReportData | null>(null);
  const [side, setSide] = useState("all");
  const [includeStarts, setIncludeStarts] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadReport() {
      try {
        const [res, medsRes] = await Promise.all([
          fetch(`/api/admin/analytics?range=${REPORT_RANGE}&report=1`),
          fetch("/api/admin/medications"),
        ]);
        if (!res.ok || !medsRes.ok) throw new Error("Report unavailable");
        const [analytics, medsJson] = await Promise.all([res.json(), medsRes.json()]);
        if (!analytics?.kpi || !Array.isArray(medsJson?.medications)) throw new Error("Incomplete report");

        const allMeds = Array.isArray(medsJson?.medications) ? medsJson.medications : [];
        const activeMeds = allMeds.filter((m: any) => m.isActive);
        // Reactivated medications keep a historical discontinuedAt value only if
        // legacy data was not cleared; the live source of truth is isActive.
        const discontinuedMeds = allMeds.filter((m: any) => !m.isActive);
        const clinicalPhotos = Array.isArray(analytics?.clinicalPhotos)
          ? analytics.clinicalPhotos
          : [];

        setData({
          patient: REPORT_PATIENT,
          metrics: buildMetrics(analytics),
          activityLogs: analytics?.activityLogs,
          bowelTimeline: analytics?.bowelTimeline,
          dvtTotals: analytics?.dvtSummary ? [
            { side: "right", label: "پای راست", seconds: analytics.dvtSummary.right.seconds },
            { side: "left", label: "پای چپ", seconds: analytics.dvtSummary.left.seconds },
            { side: "unknown", label: "سمت نامشخص", seconds: analytics.dvtSummary.unknown.seconds },
          ] : undefined,
          sessions: analytics?.dvtSummary?.reportSessions,
          timerEvents: analytics?.timerEvents,
          dvtMeasurements: analytics?.dvtMeasurements,
          activeMedications: activeMeds,
          discontinuedMedications: discontinuedMeds,
          medicationHistory: analytics?.medicationHistory ?? [],
          recentIncidents: clinicalPhotos.map((p: any) => ({
            date: p.createdAt,
            category: p.category,
            noteText: p.noteText,
          })),
        });
      } catch (err) {
        console.error("Report load error:", err);
        setData(null);
      } finally {
        setLoading(false);
      }
    }
    loadReport();
  }, []);

  function handlePrint() {
    window.print();
  }

  if (!loading && !data) return (
    <div role="alert" className="p-8 text-center">
      گزارش کامل دریافت نشد.
      <button className="mr-3 underline" onClick={() => window.location.reload()}>تلاش دوباره</button>
    </div>
  );
  if (!data) {
    return (
      <div className="p-12 text-center text-slate-500 font-bold">
        در حال آماده‌سازی و استخراج گزارش بالینی پزشک...
      </div>
    );
  }

  const visibleEvents = data.timerEvents?.filter(e =>
    (side === "all" || (e.legSide ?? "unknown") === side) && (includeStarts || e.action !== "START")
  );

  const sessions = data.sessions?.filter(s => side === "all" || s.legSide === side) ?? [];
  const count = sessions.filter(s => s.startsInRange).length;
  const totalSeconds = sessions.reduce((sum, s) => sum + s.seconds, 0);

  return (
    <div className="space-y-6">
      {/* Action Bar (Hidden in Print) */}
      <div className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-3 flex-wrap bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div>
          <h1 className="text-xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <FileText className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
            <span>خلاصه وضعیت بالینی جهت ویزیت پزشک معالج</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            جهت ارائه به پزشکان معالج (متخصص قلب و عروق، داخلی، غدد، ارولوژی)
          </p>
        </div>

        <button
          onClick={handlePrint}
          className="w-full sm:w-auto px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white font-black text-xs shadow-lg flex items-center justify-center gap-2 transition active:scale-95"
        >
          <Printer className="w-4 h-4" />
          <span>چاپ / ذخیره به عنوان PDF</span>
        </button>
      </div>

      {/* Printable Report Document */}
      <div className="bg-white dark:bg-slate-900 p-8 sm:p-12 rounded-3xl border border-slate-300 dark:border-slate-800 shadow-sm print:bg-white print:text-slate-900 print:border-none print:shadow-none print:p-0">
        {/* Document Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 flex-wrap pb-6 border-b-2 border-slate-900 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-700 text-white flex items-center justify-center font-black">
              <HeartPulse className="w-7 h-7" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-slate-900 dark:text-slate-100">گزارش جامع پایش بالینی بیمار در منزل</h2>
              <div className="text-xs font-bold text-slate-600 dark:text-slate-400 mt-1">
                سامانه پایش هوشمند مراقبت • بیمار: {data.patient.fullName}
              </div>
            </div>
          </div>

          <div className="text-right sm:text-left text-xs font-bold text-slate-500 dark:text-slate-400">
            <div>تاریخ تنظیم: {formatJalaliLong(new Date())}</div>
            <div className="mt-1">بازه گزارش: {data.metrics.period}</div>
          </div>
        </div>

        {/* Patient Profile Demographics */}
        <div className="my-6 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">نام بیمار:</span>
            <span className="font-black text-slate-900 dark:text-slate-100 text-sm">{data.patient.fullName}</span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">سن:</span>
            <span className="font-bold text-slate-900 dark:text-slate-100">{toPersianDigits(data.patient.age)} سال</span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">گروه خونی:</span>
            <span className="font-bold text-slate-900 dark:text-slate-100 font-mono" dir="ltr">{data.patient.bloodType}</span>
          </div>
          <div className="sm:col-span-4 mt-2 pt-2 border-t border-slate-200 dark:border-slate-700">
            <span className="text-slate-500 dark:text-slate-400 block">تشخیص‌های بالینی و ملاحظات:</span>
            <span className="font-bold text-slate-800 dark:text-slate-200 leading-relaxed">{data.patient.notes}</span>
          </div>
        </div>

        {/* Vitals Summary Table */}
        <div className="my-6">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
            <span>خلاصه میانگین علائم حیاتی و شاخص‌های کنترلی ({data.metrics.period})</span>
          </h3>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">میانگین قند خون:</span>
              <span className="text-xl font-black text-slate-900 dark:text-slate-100 font-mono">
                {dash(data.metrics.glucoseAvg)} <span className="text-xs">mg/dL</span>
              </span>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                حداقل: {dash(data.metrics.glucoseMin)} | حداکثر: {dash(data.metrics.glucoseMax)}
              </div>
            </div>

            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">اسپایک قند (&gt;۱۸۰):</span>
              <span className="text-xl font-black text-rose-600 dark:text-rose-400 font-mono">
                {dash(data.metrics.glucoseSpikes)} <span className="text-xs">مورد</span>
              </span>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">نیاز به تطبیق دوز انسولین</div>
            </div>

            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">میانگین بالانس مایعات روزانه:</span>
              <span className="text-base font-black text-slate-900 dark:text-slate-100 font-mono">
                ورودی: {dash(data.metrics.dailyAvgIntake)} cc
              </span>
              <div className="text-[10px] text-amber-700 dark:text-amber-400 font-bold mt-1">
                تخلیه ادرار: {dash(data.metrics.dailyAvgOutput)} cc
              </div>
            </div>

            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">زمان یکتای مراقبت پاها (DVT):</span>
              <span className="text-xl font-black text-teal-700 dark:text-teal-400 font-mono">
                {dash(data.metrics.dvtAvgDailyMinutes)} <span className="text-xs">دقیقه/روز</span>
              </span>
              <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold mt-1">همراه با ماساژ و هیدراتاسیون</div>
            </div>
          </div>
        </div>

        {/* Current Medication Regimen Table */}
        <div className="my-6">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
            <span>پروتکل دارویی فعال در منزل</span>
          </h3>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border border-slate-200 dark:border-slate-700">
              <thead className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 font-black text-slate-700 dark:text-slate-300">
                <tr>
                  <th className="p-2.5">کد دارو</th>
                  <th className="p-2.5">نام دارو</th>
                  <th className="p-2.5">دستور مصرف</th>
                  <th className="p-2.5">پزشک معالج</th>
                  <th className="p-2.5">توضیحات دارو / نسخه</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {data.activeMedications.map((m, idx) => (
                  <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="p-2.5 font-bold font-mono">
                      {m.boxNumber ? `کد ${toPersianDigits(m.boxNumber)}` : "---"}
                    </td>
                    <td className="p-2.5 font-black text-slate-900 dark:text-slate-100">
                      {m.boxNumber ? `[کد ${toPersianDigits(m.boxNumber)}] ` : ""}{m.nameFa}
                    </td>
                    <td className="p-2.5 text-slate-700 dark:text-slate-300">{m.instructions || "طبق دستور"}</td>
                    <td className="p-2.5 text-slate-600 dark:text-slate-400">{m.doctorName || "---"}</td>
                    <td className="p-2.5 text-slate-500 dark:text-slate-400 text-[11px]">{m.doctorOrderNotes || "---"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Discontinued Medication History Table */}
        {data.discontinuedMedications.length > 0 && (
          <div className="my-6">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-600" />
              <span>تاریخچه تغییرات و توقف دستورات دارویی</span>
            </h3>

            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs border border-rose-200 dark:border-rose-900/60 bg-rose-50/20 dark:bg-rose-950/10">
                <thead className="bg-rose-100/70 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-900/60 font-black text-rose-950 dark:text-rose-200">
                  <tr>
                    <th className="p-2.5">نام داروی متوقف‌شده</th>
                    <th className="p-2.5">کد سابق</th>
                    <th className="p-2.5">تاریخ قطع</th>
                    <th className="p-2.5">دستوردهنده / پزشک</th>
                    <th className="p-2.5">علت بالینی توقف / جایگزینی</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rose-200/60 dark:divide-rose-900/40">
                  {data.discontinuedMedications.map((m, idx) => (
                    <tr key={idx} className="hover:bg-rose-50/50 dark:hover:bg-rose-950/20">
                      <td className="p-2.5 font-black text-slate-900 dark:text-slate-100">
                        {m.boxNumber ? `[کد ${toPersianDigits(m.boxNumber)}] ` : ""}{m.nameFa}
                      </td>
                      <td className="p-2.5 font-bold font-mono text-slate-600 dark:text-slate-400">
                        {m.boxNumber ? `کد ${toPersianDigits(m.boxNumber)}` : "---"}
                      </td>
                      <td className="p-2.5 font-mono text-slate-700 dark:text-slate-300">
                        {m.discontinuedAt ? formatJalaliDate(m.discontinuedAt) : "---"}
                      </td>
                      <td className="p-2.5 text-slate-700 dark:text-slate-300">{m.discontinuedBy || "پزشک معالج"}</td>
                      <td className="p-2.5 text-rose-900 dark:text-rose-300 font-medium leading-relaxed">
                        {m.discontinuedReason || "طبق دستور پزشک قطع شد"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Detailed Medication Events Timeline (Narrative) */}
        {data.medicationHistory && data.medicationHistory.length > 0 && (
          <div className="my-6">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
              <span>گزارش تفصیلی وقایع و تغییرات زمانی داروها</span>
            </h3>

            <div className="space-y-2 text-xs">
              {data.medicationHistory.map((h, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 flex-1">
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                        h.actionType === "CREATED"
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : h.actionType === "STOPPED"
                          ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                          : h.actionType === "REACTIVATED"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                          : h.actionType === "RESTOCKED"
                          ? "bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                          : h.actionType === "STOCK_ADJUSTED"
                          ? "bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300"
                          : "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                      }`}
                    >
                      {h.actionType === "CREATED"
                        ? "افزودن"
                        : h.actionType === "STOPPED"
                        ? "توقف"
                        : h.actionType === "REACTIVATED"
                        ? "فعال‌سازی مجدد"
                        : h.actionType === "RESTOCKED"
                        ? "خرید دارو"
                        : h.actionType === "STOCK_ADJUSTED"
                        ? "اصلاح موجودی"
                        : h.actionType === "RESTOCK_CANCELLED"
                        ? "خرید لغوشده"
                        : "تغییر زمان‌بندی"}
                    </span>
                    <span className="font-bold text-slate-900 dark:text-slate-100 leading-relaxed">
                      {h.description}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 font-mono whitespace-nowrap">
                    {h.doctorName && <span>پزشک: {h.doctorName}</span>}
                    <span>{formatJalaliDateTime(h.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <section className="my-6 space-y-3 text-xs">
          <h3 className="text-sm font-black">فعالیت‌های ثبت‌شده · {REPORT_PERIOD}</h3>
          {data.activityLogs?.map(item => <article key={item.id} className="border-b border-slate-200 dark:border-slate-700 py-2 break-inside-avoid min-w-0">
            <p className="font-bold">{item.title} · {item.status === "DONE" ? "انجام شد" : item.status === "SKIPPED" ? "انجام نشد" : item.status === "REFUSED" ? "رد شد" : item.status}</p>
            <p>{formatJalaliDateTime(item.date)} · {item.nurse}</p>
            {item.notes && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.notes}</p>}
          </article>)}
          {!data.activityLogs?.length && <p>سابقه‌ای در این دوره ثبت نشده است.</p>}
        </section>
        <section className="my-6 space-y-3 text-xs">
          <h3 className="text-sm font-black">کارکرد روده و مصرف ملین</h3>
          {data.bowelTimeline?.map(item => <article key={item.id} className="border-b py-2 break-inside-avoid">
            <p>{item.jalaliDateTime}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
          </article>)}
          {!data.bowelTimeline?.length && <p>سابقه‌ای در این دوره ثبت نشده است.</p>}
        </section>
        <section className="my-6 space-y-3 text-xs">
          <h3 className="text-sm font-black">گزارش مراقبت پاها و تاریخچهٔ تایمرها · {REPORT_PERIOD}</h3>
          <div className="flex flex-wrap gap-3 items-center">
            <label>نمایش
              <select value={side} onChange={e => setSide(e.target.value)} className="mr-2 rounded-lg p-2 bg-slate-100 dark:bg-slate-800">
                <option value="all">همه</option><option value="right">پای راست</option><option value="left">پای چپ</option><option value="unknown">نامشخص</option>
              </select>
            </label>
            <label><input type="checkbox" checked={includeStarts} onChange={e => setIncludeStarts(e.target.checked)} /> نمایش رویدادهای شروع</label>
          </div>
          {data.dvtTotals?.filter(total => side === "all" || side === total.side).map(total => <p key={total.label}>{total.label} · {formatDurationFa(total.seconds)}</p>)}
          <p className="font-bold">تعداد جلسات شروع‌شده و تکمیل‌شده بر اساس روز شروع: {toPersianDigits(count)} · مجموع زمان پاها در بازه: {formatDurationFa(totalSeconds)}</p>
          {sessions.map(s => (
            <p key={s.id}>
              {formatJalaliDateTime(s.startedAt)} · {s.legSide === "right" ? "راست" : s.legSide === "left" ? "چپ" : "نامشخص"} · {formatDurationFa(s.seconds)}
              {!s.startsInRange && " · ادامه از قبل بازه"}
              {s.status === "RECOVERED" && " · بازیابی‌شده"}
              {s.isManual && " · دستی"}
              {s.isLegacy && " · قدیمی"}
            </p>
          ))}
          <h4 className="font-bold">رویدادهای تایمر به تفکیک زمان ثبت</h4>
          {!visibleEvents ? <p>دریافت تاریخچه ناموفق بود.</p> : !visibleEvents.length ? (
            <p>رویدادی با این فیلتر ثبت نشده است.</p>
          ) : (
            <div className="divide-y">
              {visibleEvents.map(e => (
                <article className="py-2 flex items-center justify-between gap-2 break-inside-avoid" key={e.id}>
                  <TimerDetails event={e} />
                  {e.photoUrl && (
                    <a href={e.photoUrl} target="_blank" rel="noreferrer" className="shrink-0 print:hidden text-emerald-700 dark:text-emerald-300">
                      <img src={e.photoUrl} alt="تصویر مرتبط با مراقبت پا" loading="lazy" className="rounded-xl object-cover w-16 h-16" />
                      نمایش تصویر
                    </a>
                  )}
                </article>
              ))}
            </div>
          )}
          {!!data.dvtMeasurements?.length && (
            <div className="space-y-2">
              <h4 className="font-bold">اندازه‌گیری‌های ثبت‌شدهٔ پاها</h4>
              {data.dvtMeasurements.map((m,i) => <p key={i}>{formatJalaliDateTime(m.date)} · {toPersianDigits(m.value)} {m.desc}</p>)}
            </div>
          )}
        </section>

        {/* Clinical Observations & Incidents */}
        <div className="my-6">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
            <span>یادداشت‌های بالینی و مشاهدات پرستاری اخیر</span>
          </h3>

          <div className="space-y-2 text-xs">
            {data.recentIncidents.length > 0 ? (
              data.recentIncidents.slice(0, 5).map((inc, i) => (
                <div key={i} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-start gap-2">
                  <span className="font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {formatJalaliDate(inc.date)}:
                  </span>
                  <span className="font-medium text-slate-800 dark:text-slate-200">{inc.noteText}</span>
                </div>
              ))
            ) : (
              <p className="text-xs text-slate-400 dark:text-slate-500">یادداشت تصویری برای نمایش وجود ندارد.</p>
            )}
          </div>
        </div>

        {/* Doctor Signature Block */}
        <div className="mt-12 pt-6 border-t border-slate-300 dark:border-slate-700 grid grid-cols-2 text-center text-xs font-bold text-slate-600 dark:text-slate-400">
          <div>
            <p>مهر و امضای سرپرست پرونده در منزل</p>
            <div className="h-16 mt-2" />
          </div>
          <div>
            <p>مهر و امضای پزشک معالج</p>
            <div className="h-16 mt-2" />
          </div>
        </div>
      </div>
    </div>
  );
}
