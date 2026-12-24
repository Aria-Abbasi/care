import type { profile } from "@/lib/hr";
import {
  formatPeriodLabel,
  formatToman,
  isoToJalaliDisplay,
  toPersianDigitsStr,
} from "@/lib/hrFields";
import { formatJalaliDateTime } from "@/lib/jalali";
import { Form, Input, JalaliDateField } from "./forms";

type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;

const labels: Record<string, string> = {
  leave: "مرخصی",
  advance: "مساعده",
  loan: "وام",
  bonus: "پاداش",
  other: "سایر",
  repayment: "بازپرداخت دستی",
  PENDING: "در انتظار بررسی",
  APPROVED: "تأیید شده",
  REJECTED: "رد شده",
  CANCELLED: "لغو شده",
  PAID: "پرداخت شده",
};

const installmentStatusFa: Record<string, string> = {
  PAID: "تسویه‌شده",
  PARTIAL: "پرداخت جزئی",
  OVERDUE: "معوق",
  DUE: "سررسید ماه جاری",
  UPCOMING: "آتی",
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
  const avail = p.advanceAvailability;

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
        {!reverse && kind === "loan" && (
          <Input
            name="repaymentStartMonth"
            label="ماه شروع اقساط (اختیاری)"
            placeholder="1404-02"
            dir="ltr"
            optional
          />
        )}
        <JalaliDateField name="date" label="تاریخ پرداخت" />
        <Input name="title" label="عنوان / شرح" />
        <Input name="location" label="محل یا روش پرداخت" />
        <Input name="reference" label="شناسه یکتای رسید" dir="ltr" />
        {!reverse && kind === "advance" && admin && (
          <>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-300 min-h-11">
              <input type="checkbox" name="overrideCeiling" value="1" />
              <span>تجاوز استثنایی از سقف (با دلیل مدیر)</span>
            </label>
            <Input
              name="overrideReason"
              label="دلیل عبور از سقف (در صورت تیک)"
              optional
            />
          </>
        )}
      </Form>
    );
  }

  return (
    <>
      {/* Advance Availability Breakdown Card */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2>سقف مساعده قابل درخواست ({avail.monthLabelFa})</h2>
          <span className="text-sm font-black px-3 py-1 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-900 dark:text-emerald-200">
            حداکثر مساعده قابل دریافت: {formatToman(avail.maxAvailableAdvanceRial)}
          </span>
        </div>

        {avail.blockedReason ? (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-300 font-bold">
            {avail.blockedReason}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 mt-3 text-xs">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
              <div className="text-slate-500 dark:text-slate-400">حقوق پیش‌بینی ماهانه</div>
              <div className="font-bold mt-1">{formatToman(avail.projectedMonthlySalaryRial)}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {toPersianDigitsStr(String(avail.eligibleDays))} روز مشمول اشتغال
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
              <div className="text-slate-500 dark:text-slate-400">مرخصی تاییدشده</div>
              <div className="font-bold mt-1 text-rose-700 dark:text-rose-300">
                {formatToman(avail.leaveDeductionRial)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {toPersianDigitsStr(String(avail.approvedLeaveDays))} روز مرخصی بدون حقوق
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
              <div className="text-slate-500 dark:text-slate-400">بدهی قبلی و اقساط معوق</div>
              <div className="font-bold mt-1">{formatToman(avail.previousDebtRial)}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                اقساط وام این ماه: {formatToman(avail.loanInstallmentsDueRial)}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
              <div className="text-slate-500 dark:text-slate-400">مساعده پرداخت‌شده و رزرو</div>
              <div className="font-bold mt-1">{formatToman(avail.advancesAlreadyPaidRial)}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                رزرو درخواست‌های باز: {formatToman(avail.pendingReservationsRial)}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Requests Section */}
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
                      label={
                        op === "advance"
                          ? `مبلغ درخواستی (حداکثر ${formatToman(avail.maxAvailableAdvanceRial)})`
                          : "اصل وام درخواستی (تومان)"
                      }
                      inputMode="numeric"
                      placeholder="مثلاً 5,000,000"
                    />
                  )}
                  {op === "loan" && (
                    <>
                      <Input
                        name="installment"
                        label="قسط ماهانه (تومان)"
                        inputMode="numeric"
                        placeholder="مثلاً 1,000,000"
                      />
                      <Input
                        name="repaymentStartMonth"
                        label="ماه شروع بازپرداخت (اختیاری)"
                        placeholder="1404-02"
                        dir="ltr"
                        optional
                      />
                    </>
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
            const limit =
              r.loan
                ? (r.loan.approvedAmount ?? r.loan.amount)
                : r.advance
                  ? (r.advance.approvedAmount ?? r.advance.amount)
                  : undefined;
            const kind = r.leave ? "leave" : r.loan ? "loan" : "advance";
            const recoveredTotal =
              r.recoveries.reduce((sum, x) => sum + x.amount, 0n) +
              r.payments
                .filter((x) => x.kind === "repayment")
                .reduce((sum, x) => sum + x.amount, 0n);
            const remainingDebt = r.paid > recoveredTotal ? r.paid - recoveredTotal : 0n;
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
                          `مانده پرداخت: ${formatToman(limit > r.paid ? limit - r.paid : 0n)}`,
                          `مانده بدهی: ${formatToman(remainingDebt)}`,
                          r.loan ? `قسط ماهانه: ${formatToman(r.loan.installment)}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : null}
                </p>

                <p className="text-xs text-slate-600 dark:text-slate-400">
                  توضیح: {r.explanation}
                  {r.note ? ` · نظر مدیر: ${r.note}` : ""}
                  {r.overrideReason ? ` · دلیل عبور از سقف: ${r.overrideReason}` : ""}
                </p>

                {admin && r.status === "PENDING" && (
                  <div className="flex flex-wrap gap-2">
                    <Form id={id} op="approve" target={r.id} title="تأیید درخواست">
                      <Input name="note" label="نظر مدیر (اختیاری)" optional />
                      {r.advance && (
                        <>
                          <label className="inline-flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-300 min-h-11">
                            <input type="checkbox" name="overrideCeiling" value="1" />
                            <span>تجاوز استثنایی از سقف</span>
                          </label>
                          <Input name="overrideReason" label="دلیل عبور از سقف" optional />
                        </>
                      )}
                      {r.loan && (
                        <Input
                          name="repaymentStartMonth"
                          label="ماه شروع اقساط"
                          value={r.loan.repaymentStartMonth || ""}
                          placeholder="1404-02"
                          dir="ltr"
                          optional
                        />
                      )}
                    </Form>
                    <Form id={id} op="reject" target={r.id} title="رد درخواست" danger>
                      <Input name="note" label="دلیل رد (الزامی)" />
                    </Form>
                  </div>
                )}

                {((own && r.status === "PENDING") ||
                  (admin &&
                    (r.status === "PENDING" || r.status === "APPROVED") &&
                    r.paid === 0n)) && (
                  <Form
                    id={id}
                    op="cancel"
                    target={r.id}
                    title="لغو درخواست"
                    danger
                  />
                )}

                {admin && limit !== undefined && r.status === "APPROVED" && (
                  <details>
                    <summary className="text-xs text-teal-700 dark:text-teal-400">
                      ثبت پرداخت این درخواست
                    </summary>
                    {paymentForm(kind, r.id)}
                  </details>
                )}

                {admin && remainingDebt > 0n && (
                  <details>
                    <summary className="text-xs text-emerald-700 dark:text-emerald-400">
                      ثبت بازپرداخت دستی / تسویه زودتر از موعد
                    </summary>
                    <Form
                      id={id}
                      op="repay"
                      target={r.id}
                      title="ثبت بازپرداخت"
                      confirmMessage="آیا از ثبت این بازپرداخت دستی اطمینان دارید؟"
                    >
                      <Input
                        name="amount"
                        label={`مبلغ بازپرداخت (حداکثر ${formatToman(remainingDebt)})`}
                        inputMode="numeric"
                      />
                      <JalaliDateField name="date" label="تاریخ بازپرداخت" />
                      <Input name="title" label="شرح" placeholder="بازپرداخت دستی" />
                      <Input name="location" label="روش / محل دریافت" />
                      <Input name="reference" label="شناسه یکتای رسید" dir="ltr" />
                    </Form>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {/* Loans & Installment Schedules */}
      {p.loans.length > 0 && (
        <section>
          <h2>وام‌ها و جدول اقساط · تومان</h2>
          <div className="space-y-4 mt-3">
            {p.loans.map((ln) => (
              <div
                key={ln.requestId}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>
                    اصل تاییدشده: {formatToman(ln.approvedPrincipalRial)} · پرداخت‌شده:{" "}
                    {formatToman(ln.disbursedPrincipalRial)}
                  </strong>
                  <span>
                    مانده بدهی: <strong>{formatToman(ln.outstandingBalanceRial)}</strong> · بازیافت‌شده:{" "}
                    {formatToman(ln.totalRecoveredRial)}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  قسط ماهانه: {formatToman(ln.installmentRial)} · شروع بازپرداخت:{" "}
                  {ln.repaymentStartMonth ? formatPeriodLabel(ln.repaymentStartMonth) : "پس از پرداخت"} · اقساط معوق:{" "}
                  {toPersianDigitsStr(String(ln.overdueInstallmentsCount))} · باقی‌مانده:{" "}
                  {toPersianDigitsStr(String(ln.remainingInstallmentsCount))} از{" "}
                  {toPersianDigitsStr(String(ln.totalInstallmentsCount))}
                </p>
                {ln.schedule.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                          <th className="py-1.5 px-2">قسط</th>
                          <th className="py-1.5 px-2">ماه سررسید</th>
                          <th className="py-1.5 px-2">مبلغ قسط</th>
                          <th className="py-1.5 px-2">پرداخت‌شده</th>
                          <th className="py-1.5 px-2">مانده</th>
                          <th className="py-1.5 px-2">وضعیت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {ln.schedule.map((row) => (
                          <tr key={row.seq}>
                            <td className="py-1.5 px-2">{toPersianDigitsStr(String(row.seq))}</td>
                            <td className="py-1.5 px-2">{row.dueMonthLabelFa}</td>
                            <td className="py-1.5 px-2">{formatToman(row.scheduledRial)}</td>
                            <td className="py-1.5 px-2">{formatToman(row.paidRial)}</td>
                            <td className="py-1.5 px-2">{formatToman(row.remainingRial)}</td>
                            <td className="py-1.5 px-2">{installmentStatusFa[row.status]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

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

      {/* Unified Financial Ledger */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2>دفتر کل مالی کارمند · تومان</h2>
          <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
            کل مانده بدهی: {formatToman(p.ledger.summary.totalOutstandingDebtRial)} (مساعده:{" "}
            {formatToman(p.ledger.summary.outstandingAdvancesRial)} · وام:{" "}
            {formatToman(p.ledger.summary.outstandingLoansRial)} · سایر کسورات:{" "}
            {formatToman(p.ledger.summary.outstandingDeductionsRial)})
          </span>
        </div>

        {admin && (
          <details className="mt-2">
            <summary>ثبت پرداخت مستقل (پاداش / سایر)</summary>
            {paymentForm("")}
          </details>
        )}

        <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-3">
          {p.ledger.entries.length === 0 && (
            <p className="py-2 text-xs text-slate-500">گردش مالی ثبت نشده است.</p>
          )}
          {p.ledger.entries.map((entry) => (
            <article className="py-2.5 break-words text-xs flex flex-wrap items-center justify-between gap-2" key={entry.id}>
              <div>
                <span
                  className={`inline-block ml-2 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    entry.isCashMovement
                      ? "bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300"
                      : "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                  }`}
                >
                  {entry.isCashMovement ? "گردش نقدی" : "غیرنقدی"}
                </span>
                <strong>{entry.dateJalali}</strong> · {entry.kindLabelFa} · {entry.title}
                {entry.location ? ` · ${entry.location}` : ""} · شناسه:{" "}
                <bdi dir="ltr" className="font-mono">{entry.reference}</bdi>
                {entry.reversed && (
                  <span className="mr-1 text-rose-600 font-bold">(برگشت خورده)</span>
                )}
              </div>
              <strong className={entry.amountRial < 0n ? "text-rose-700 dark:text-rose-300" : "text-emerald-700 dark:text-emerald-300"}>
                {formatToman(entry.amountRial, { signed: true })}
              </strong>
            </article>
          ))}
        </div>

        {admin && p.payments.some((x) => !x.reversal && !x.reversalOf) && (
          <details className="mt-3">
            <summary className="text-xs text-rose-700 dark:text-rose-400">
              ثبت برگشت برای تراکنش‌های نقدی
            </summary>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-2">
              {p.payments
                .filter((x) => !x.reversal && !x.reversalOf)
                .map((x) => (
                  <div key={x.id} className="py-2 text-xs">
                    <p className="font-bold">
                      {isoToJalaliDisplay(x.date)} · {labels[x.kind] || x.kind} · {x.title} ·{" "}
                      {formatToman(x.amount)} · <bdi dir="ltr">{x.reference}</bdi>
                    </p>
                    {paymentForm(x.kind, x.id, true)}
                  </div>
                ))}
            </div>
          </details>
        )}
      </section>
    </>
  );
}
