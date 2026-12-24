import type { profile } from "@/lib/hr";
import { formatPeriodLabel, formatToman } from "@/lib/hrFields";
import { formatJalaliDateTime } from "@/lib/jalali";
import { Form, Input, JalaliDateField } from "./forms";

type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;

export default function Settlement({ p }: { p: Person }) {
  const s = p.settlement;
  if (!s || (!s.isTerminated && s.history.length === 0)) return null;

  return (
    <section id="hr-settlement">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>تسویه نهایی پایان همکاری · تومان</h2>
        {s.isTerminated && (
          <span className="text-xs font-bold px-3 py-1 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300">
            آخرین روز کاری: {s.lastWorkingDayJalali}
          </span>
        )}
      </div>

      {s.isTerminated && s.finalMonthKey && !s.finalMonthFinalized && (
        <p className="mt-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs font-bold text-amber-800 dark:text-amber-300">
          هشدار: فیش حقوقی ماه پایانی ({formatPeriodLabel(s.finalMonthKey)}) هنوز نهایی نشده است. پیش از تسویه نهایی، فیش ماه پایانی را نهایی کنید.
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 mt-3 text-xs">
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
          <div className="text-slate-500 dark:text-slate-400">حقوق‌های نهایی پرداخت‌نشده</div>
          <div className="font-bold mt-1 text-emerald-700 dark:text-emerald-300">
            {formatToman(s.unpaidSalariesRial)}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
          <div className="text-slate-500 dark:text-slate-400">مانده مساعده‌ها</div>
          <div className="font-bold mt-1">{formatToman(s.outstandingAdvancesRial)}</div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
          <div className="text-slate-500 dark:text-slate-400">مانده وام‌ها</div>
          <div className="font-bold mt-1">{formatToman(s.outstandingLoansRial)}</div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
          <div className="text-slate-500 dark:text-slate-400">سایر تعهدات و کسورات</div>
          <div className="font-bold mt-1">{formatToman(s.otherObligationsRial)}</div>
        </div>
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 p-3">
          <div className="text-emerald-800 dark:text-emerald-300">خالص قابل پرداخت به کارمند</div>
          <div className="font-black mt-1 text-emerald-900 dark:text-emerald-200">
            {formatToman(s.netDueToEmployeeRial)}
          </div>
        </div>
        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 p-3">
          <div className="text-rose-800 dark:text-rose-300">بدهی باقی‌مانده کارمند (بخشیده نمی‌شود)</div>
          <div className="font-black mt-1 text-rose-900 dark:text-rose-200">
            {formatToman(s.remainingDebtRial)}
          </div>
        </div>
      </div>

      {s.isTerminated && (
        <details className="mt-4">
          <summary>ثبت سند تسویه نهایی (غیرقابل تغییر)</summary>
          <Form
            id={p.id}
            op="recordSettlement"
            title="ثبت سند تسویه نهایی"
            confirmMessage="آیا از ثبت سند رسمی تسویه نهایی اطمینان دارید؟ این سند قابل حذف یا ویرایش نخواهد بود و بدهی باقی‌مانده را خودکار نمی‌بخشد."
          >
            <JalaliDateField name="settlementDate" label="تاریخ تسویه نهایی" />
            <Input
              name="explanation"
              label="توضیح تسویه نهایی (الزامی)"
              placeholder="تسویه کامل حقوق و بدهی‌ها"
            />
          </Form>
        </details>
      )}

      {s.history.length > 0 && (
        <div className="mt-4 space-y-2">
          <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300">
            سوابق تسویه نهایی ثبت‌شده
          </h3>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {s.history.map((h) => (
              <article key={h.id} className="py-2.5 space-y-1">
                <p>
                  <strong>تاریخ تسویه: {h.settlementDateJalali}</strong> · آخرین روز کاری:{" "}
                  {h.lastWorkingDayJalali} · ثبت: {formatJalaliDateTime(h.created)} · {h.actorName}
                </p>
                <p className="text-slate-600 dark:text-slate-300">
                  حقوق پرداخت‌نشده: {formatToman(h.unpaidSalariesRial)} · مساعده:{" "}
                  {formatToman(h.outstandingAdvancesRial)} · وام:{" "}
                  {formatToman(h.outstandingLoansRial)} · خالص به کارمند:{" "}
                  <strong>{formatToman(h.netDueToEmployeeRial)}</strong> · بدهی باقی‌مانده:{" "}
                  <strong>{formatToman(h.remainingDebtRial)}</strong>
                </p>
                <p className="text-slate-500">توضیح: {h.explanation}</p>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
