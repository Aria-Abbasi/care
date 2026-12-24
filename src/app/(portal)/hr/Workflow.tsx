import type { profile } from "@/lib/hr";
import { formatPeriodLabel, formatToman, isoToJalaliDisplay } from "@/lib/hrFields";
import { formatJalaliDateTime } from "@/lib/jalali";
import { Form, Input, JalaliDateField } from "./forms";

type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;

const labels: Record<string, string> = {
  leave: "مرخصی",
  advance: "مساعده",
  loan: "وام",
  bonus: "پاداش",
  other: "سایر",
  PENDING: "در انتظار بررسی",
  APPROVED: "تأیید شده",
  REJECTED: "رد شده",
  PAID: "پرداخت شده",
};

export default function Workflow({
  p,
  admin,
  own,
}: {
  p: Person;
  admin: boolean;
  own: boolean;
}) {
  const id = p.id;

  function paymentForm(kind: string, target = "", reverse = false) {
    return (
      <Form
        id={id}
        op={reverse ? "reverse" : "pay"}
        target={target}
        title={reverse ? "ثبت برگشت تراکنش" : "ثبت پرداخت (تومان)"}
        danger={reverse}
        confirmMessage={
          reverse
            ? "آیا از ثبت سند برگشت برای این تراکنش اطمینان دارید؟"
            : "آیا از ثبت قطعی این پرداخت اطمینان دارید؟ تراکنش‌های ثبت‌شده قابل ویرایش نیستند."
        }
      >
        {kind ? (
          <input type="hidden" name="kind" value={kind} />
        ) : (
          <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200">
            <span>نوع پرداخت مستقل</span>
            <select name="kind">
              <option value="bonus">پاداش</option>
              <option value="other">سایر پرداخت‌ها</option>
            </select>
          </label>
        )}
        {!reverse && (
          <Input
            name="amount"
            label="مبلغ (تومان)"
            inputMode="numeric"
            placeholder="مثلاً 2,000,000"
          />
        )}
        <JalaliDateField name="date" label="تاریخ پرداخت" />
        <Input name="title" label="عنوان / شرح" />
        <Input name="location" label="محل یا روش پرداخت" />
        <Input name="reference" label="شناسه یکتای رسید" dir="ltr" />
      </Form>
    );
  }

  return (
    <>
      <section>
        <h2>درخواست‌ها · تومان</h2>
        {own && !p.terminated && p.user.isActive && (
          <div className="space-y-2 mt-3">
            {(["leave", "advance", "loan"] as const).map((op) => (
              <details key={op}>
                <summary>ثبت درخواست {labels[op]}</summary>
                <Form id={id} op={op} title="ارسال درخواست">
                  {op === "leave" ? (
                    <>
                      <JalaliDateField name="start" label="از تاریخ" />
                      <JalaliDateField name="end" label="تا تاریخ" />
                    </>
                  ) : (
                    <Input
                      name="amount"
                      label="مبلغ درخواستی (تومان)"
                      inputMode="numeric"
                      placeholder="مثلاً 5,000,000"
                    />
                  )}
                  {op === "loan" && (
                    <Input
                      name="installment"
                      label="قسط ماهانه (تومان)"
                      inputMode="numeric"
                      placeholder="مثلاً 1,000,000"
                    />
                  )}
                  <Input name="explanation" label="توضیح (الزامی)" />
                </Form>
              </details>
            ))}
          </div>
        )}

        <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-3">
          {p.requests.length === 0 && (
            <p className="py-2 text-xs text-slate-500">درخواستی ثبت نشده است.</p>
          )}
          {p.requests.map((r) => {
            const limit = r.loan?.amount ?? r.advance?.amount;
            const kind = r.leave ? "leave" : r.loan ? "loan" : "advance";
            const recoveredTotal = r.recoveries.reduce((sum, x) => sum + x.amount, 0n);
            return (
              <article className="py-3 space-y-1.5" key={r.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <strong>
                    {labels[kind]} · {labels[r.status] || r.status}
                  </strong>
                  <span className="text-xs text-slate-500">
                    ثبت: {formatJalaliDateTime(r.submitted)}
                  </span>
                  {r.reviewedAt && (
                    <span className="text-xs text-slate-500">
                      · بررسی: {formatJalaliDateTime(r.reviewedAt)}
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-700 dark:text-slate-300">
                  {r.leave
                    ? `از ${isoToJalaliDisplay(r.leave.start)} تا ${isoToJalaliDisplay(r.leave.end)}`
                    : limit !== undefined
                      ? [
                          `مبلغ: ${formatToman(limit)}`,
                          `پرداخت‌شده: ${formatToman(r.paid)}`,
                          `مانده پرداخت: ${formatToman(limit - r.paid)}`,
                          `مانده بازپرداخت: ${formatToman(r.paid - recoveredTotal)}`,
                          r.loan ? `قسط ماهانه: ${formatToman(r.loan.installment)}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : null}
                </p>

                <p className="text-xs text-slate-600 dark:text-slate-400">
                  توضیح: {r.explanation}
                  {r.note ? ` · نظر مدیر: ${r.note}` : ""}
                </p>

                {admin && r.status === "PENDING" && (
                  <div className="flex flex-wrap gap-2">
                    {(["approve", "reject"] as const).map((op) => (
                      <Form
                        key={op}
                        id={id}
                        op={op}
                        target={r.id}
                        title={op === "approve" ? "تأیید درخواست" : "رد درخواست"}
                        danger={op === "reject"}
                      >
                        <Input
                          name="note"
                          label={op === "reject" ? "دلیل رد (الزامی)" : "نظر مدیر (اختیاری)"}
                          optional={op === "approve"}
                        />
                      </Form>
                    ))}
                  </div>
                )}

                {admin && limit !== undefined && r.status === "APPROVED" && (
                  <details>
                    <summary className="text-xs text-teal-700 dark:text-teal-400">
                      ثبت پرداخت این درخواست
                    </summary>
                    {paymentForm(kind, r.id)}
                  </details>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {admin && (
        <section>
          <h2>تعدیلات حقوقی (مرخصی معوق / پاداش پرداخت‌نشده / کسورات)</h2>
          <details className="mt-2">
            <summary>ثبت تعدیل جدید برای دوره باز</summary>
            <Form id={id} op="adjustment" title="ثبت تعدیل">
              <Input name="month" label="ماه شمسی مقصد" placeholder="1404-02" dir="ltr" />
              <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200">
                <span>نوع تعدیل</span>
                <select name="kind">
                  <option value="LATE_LEAVE_DEDUCTION">کسر مرخصی معوق (دوره نهایی‌شده)</option>
                  <option value="BONUS_PAYABLE">پاداش/مزایای پرداخت‌نشده</option>
                  <option value="DEDUCTION">سایر کسورات</option>
                  <option value="CORRECTION">اصلاح حساب (+ یا -)</option>
                </select>
              </label>
              <Input name="amount" label="مبلغ (تومان)" inputMode="numeric" placeholder="2,000,000" />
              <Input name="explanation" label="توضیح (الزامی)" />
            </Form>
          </details>
          {p.adjustments.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-3 text-xs">
              {p.adjustments.map((adj) => (
                <p className="py-2" key={adj.id}>
                  <strong>{formatPeriodLabel(adj.month)}</strong> · {adj.kind} ·{" "}
                  {formatToman(adj.amount, { signed: true })} · {adj.explanation} · {adj.actorName}
                </p>
              ))}
            </div>
          )}
        </section>
      )}

      <section>
        <h2>پرداخت‌ها و تراکنش‌های نقدی · تومان</h2>
        {admin && (
          <details className="mt-2">
            <summary>ثبت پرداخت مستقل (پاداش / سایر)</summary>
            {paymentForm("")}
          </details>
        )}
        <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-3">
          {p.payments.length === 0 && (
            <p className="py-2 text-xs text-slate-500">تراکنشی ثبت نشده است.</p>
          )}
          {p.payments.map((x) => (
            <article className="py-3 break-words text-xs space-y-1" key={x.id}>
              <div>
                <strong>{isoToJalaliDisplay(x.date)}</strong> · {labels[x.kind] || x.kind} ·{" "}
                {x.title} · <strong>{formatToman(x.amount, { signed: x.amount < 0n })}</strong> ·{" "}
                {x.location} · رسید: <bdi dir="ltr" className="font-mono">{x.reference}</bdi>
                {x.reversal && (
                  <span className="mr-1 text-rose-600 font-bold">(برگشت خورده)</span>
                )}
              </div>
              {admin && !x.reversal && !x.reversalOf && (
                <details>
                  <summary className="text-rose-700 dark:text-rose-400">
                    برگشت تراکنش
                  </summary>
                  {paymentForm(x.kind, x.id, true)}
                </details>
              )}
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
