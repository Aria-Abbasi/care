import type { profile } from "@/lib/hr";
import {
  formatPeriodLabel,
  formatToman,
  isoToJalaliDisplay,
  recentJalaliMonths,
  toPersianDigitsStr,
} from "@/lib/hrFields";
import { Form, Input, JalaliDateField } from "./forms";
import Slip from "./Slip";

type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;

const statuses: Record<string, string> = {
  DRAFT: "پیش‌نویس",
  REVIEWED: "بررسی شده",
  FINALIZED: "نهایی شده",
  PAID: "پرداخت شده",
};

function parseSnapshotLines(content: string): string[] {
  const parsed = JSON.parse(content);
  if (Array.isArray(parsed)) return parsed.map(String);
  if (parsed && Array.isArray(parsed.lines)) return parsed.lines.map(String);
  return [];
}

export default function Payroll({ p, admin }: { p: Person; admin: boolean }) {
  const id = p.id;
  const jalaliMonths = recentJalaliMonths(13);

  return (
    <section>
      <h2>حقوق روزانه و فیش‌های حقوقی · تومان</h2>

      {admin && (
        <div className="space-y-4 mt-3">
          <details open={p.dailyRates.length === 0}>
            <summary>نرخ حقوق روزانه (مبتنی بر تاریخ اجرا)</summary>
            <Form id={id} op="dailyRate" title="ثبت نرخ روزانه">
              <JalaliDateField name="effective" label="تاریخ اجرا (شمسی)" />
              <Input
                name="dailyRate"
                label="نرخ روزانه (تومان)"
                inputMode="numeric"
                placeholder="مثلاً 2,000,000"
              />
              <Input
                name="monthlyAllowance"
                label="مزایای ثابت ماهانه (اختیاری)"
                value="0"
                optional
                inputMode="numeric"
              />
              <Input
                name="monthlyDeduction"
                label="کسورات ثابت ماهانه (اختیاری)"
                value="0"
                optional
                inputMode="numeric"
              />
              <Input name="explanation" label="توضیح (اختیاری)" optional />
            </Form>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs mt-2">
              {p.dailyRates.length === 0 && (
                <p className="py-2 text-amber-700 dark:text-amber-400">
                  هنوز نرخ روزانه‌ای ثبت نشده است.
                </p>
              )}
              {p.dailyRates.map((r) => (
                <p key={r.id} className="py-2">
                  از <strong>{isoToJalaliDisplay(r.effective)}</strong> · نرخ روزانه:{" "}
                  <strong>{formatToman(r.dailyRate)}</strong>
                  {r.monthlyAllowance > 0n &&
                    ` · مزایای ثابت: ${formatToman(r.monthlyAllowance)}`}
                  {r.monthlyDeduction > 0n &&
                    ` · کسورات ثابت: ${formatToman(r.monthlyDeduction)}`}
                  {r.explanation && ` · ${r.explanation}`} · ثبت توسط {r.actorName}
                </p>
              ))}
            </div>
          </details>

          {p.salaries.length > 0 && (
            <details className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/30 p-3">
              <summary className="text-xs text-amber-800 dark:text-amber-300">
                تنظیمات قدیمی حقوق ماهانه (آرشیو — بدون تبدیل خودکار به نرخ روزانه)
              </summary>
              <div className="mt-2 space-y-1 text-xs text-amber-900 dark:text-amber-200">
                {p.salaries.map((s) => (
                  <p key={s.id}>
                    {isoToJalaliDisplay(s.effective)} · پایه {formatToman(s.base)} · مزایا{" "}
                    {formatToman(s.allowances)} · کسورات {formatToman(s.deductions)} · وضعیت:{" "}
                    {s.legacyKind}
                  </p>
                ))}
              </div>
            </details>
          )}

          <Form id={id} op="draft" title="محاسبه پیش‌نویس حقوق">
            <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200">
              <span>دوره شمسی (ماه حقوقی)</span>
              <select name="month" required defaultValue={jalaliMonths[0]?.key}>
                {jalaliMonths.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.labelFa} ({toPersianDigitsStr(String(m.daysInMonth))} روز)
                  </option>
                ))}
              </select>
            </label>
          </Form>
        </div>
      )}

      <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-4">
        {p.payroll.length === 0 && (
          <p className="py-3 text-xs text-slate-500">فیش حقوقی ثبت نشده است.</p>
        )}
        {p.payroll.map((r) => {
          const lines: string[] = r.snapshot
            ? [
                ...parseSnapshotLines(r.snapshot.content),
                r.paidDate
                  ? `پرداخت‌شده در ${isoToJalaliDisplay(r.paidDate)} · محل: ${r.location}`
                  : r.net === 0n
                    ? "خالص صفر — بدون نیاز به پرداخت نقدی"
                    : "در انتظار ثبت پرداخت",
              ]
            : [];
          const draft = r.status === "DRAFT";
          return (
            <article key={r.id} className="py-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold">
                  {formatPeriodLabel(r.month)} · {statuses[r.status] || r.status}
                </h3>
                {r.calculationMode === "DAILY_JALALI" && (
                  <span className="text-xs text-slate-500">
                    روزهای قابل پرداخت: {toPersianDigitsStr(String(r.payableDays))} · مرخصی:{" "}
                    {toPersianDigitsStr(String(r.leaveDays))}
                  </span>
                )}
              </div>

              {r.snapshot ? (
                <>
                  <div className="grid sm:grid-cols-2 gap-2 my-3 text-xs bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl">
                    {lines.map((l, i) => (
                      <p key={i}>{l}</p>
                    ))}
                  </div>
                  <Slip month={r.month} lines={lines} />
                </>
              ) : (
                <p className="text-xs text-slate-700 dark:text-slate-300">
                  ناخالص: {formatToman(r.gross)} · مساعده: {formatToman(r.advances)} · اقساط:{" "}
                  {formatToman(r.loans)} · سایر کسورات: {formatToman(r.deductions)} · خالص:{" "}
                  <strong>{formatToman(r.net)}</strong>
                  {r.carryForwardDebt > 0n &&
                    ` · بدهی انتقالی: ${formatToman(r.carryForwardDebt)}`}
                </p>
              )}

              {admin && !r.snapshot && (
                <div className="flex flex-wrap gap-2">
                  <Form
                    id={id}
                    op="refresh"
                    title="محاسبه مجدد پیش‌نویس"
                    target={r.id}
                  />
                  <Form
                    id={id}
                    op={draft ? "review" : "finalize"}
                    title={draft ? "تأیید بررسی" : "ثبت نهایی فیش"}
                    target={r.id}
                    confirmMessage={
                      draft
                        ? undefined
                        : "پس از ثبت نهایی، فیش حقوقی و کسورات آن غیرقابل تغییر خواهند بود. ادامه می‌دهید؟"
                    }
                  />
                  {draft && (
                    <Form
                      id={id}
                      op="deleteDraft"
                      title="حذف پیش‌نویس"
                      target={r.id}
                      danger
                    />
                  )}
                </div>
              )}

              {admin && r.status === "FINALIZED" && (
                <Form
                  id={id}
                  op="settle"
                  target={r.id}
                  title={r.net === 0n ? "بستن فیش (خالص صفر)" : "ثبت پرداخت حقوق"}
                  confirmMessage="آیا از ثبت تسویه این فیش حقوقی اطمینان دارید؟"
                >
                  <JalaliDateField name="paidDate" label="تاریخ تسویه" />
                  <Input
                    name="location"
                    label="محل / روش پرداخت"
                    optional={r.net === 0n}
                    placeholder={r.net === 0n ? "تسویه بدون پرداخت نقدی" : "انتقال بانکی"}
                  />
                </Form>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
