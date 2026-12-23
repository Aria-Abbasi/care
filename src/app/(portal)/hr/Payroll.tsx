import type { profile } from "@/lib/hr";
import { Form, Input } from "./forms";
import Slip from "./Slip";
type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;
const parts = {
  base: "حقوق پایه",
  allowances: "مزایای ثابت",
  bonus: "پاداش",
  other: "سایر درآمد",
  deductions: "کسورات",
};
const statuses: Record<string, string> = {
  DRAFT: "پیش‌نویس",
  REVIEWED: "بررسی شده",
  FINALIZED: "نهایی",
  PAID: "پرداخت شده",
};
export default function Payroll({ p, admin }: { p: Person; admin: boolean }) {
  const id = p.id;
  return (
    <section>
      <h2>حقوق و فیش‌ها · ریال</h2>
      {admin && (
        <>
          <details>
            <summary>تنظیم حقوق</summary>
            <Form id={id} op="salary" title="ثبت حقوق">
              <Input name="effective" label="تاریخ اجرا" type="date" />
              {Object.entries(parts).map(([name, label]) => (
                <Input key={name} name={name} label={label} value="0" />
              ))}
            </Form>
            {p.salaries.map((s) => (
              <p key={s.id}>
                {s.effective} ·{" "}
                {Object.entries(parts)
                  .map(([k, label]) => label + " " + s[k as keyof typeof parts])
                  .join(" · ")}
              </p>
            ))}
          </details>
          <Form id={id} op="draft" title="محاسبه پیش‌نویس">
            <Input type="month" name="month" label="ماه میلادی" />
          </Form>
        </>
      )}
      {p.payroll.map((r) => {
        const lines: string[] = r.snapshot
          ? [
              ...JSON.parse(r.snapshot.content),
              r.paidDate
                ? "پرداخت شده در " + r.paidDate + " محل " + r.location
                : "در انتظار پرداخت",
            ]
          : [];
        const draft = r.status === "DRAFT";
        return (
          <article key={r.id} className="border-t py-4">
            <h3 className="font-bold">
              {r.month} · {statuses[r.status]}
            </h3>
            {r.snapshot ? (
              <>
                <div className="grid sm:grid-cols-2 gap-2 my-3">
                  {lines.map((l, i) => (
                    <p key={i}>{l}</p>
                  ))}
                </div>
                <Slip month={r.month} lines={lines} />
              </>
            ) : (
              <p>
                ناخالص {String(r.gross)} · مساعده {String(r.advances)} · اقساط{" "}
                {String(r.loans)} · کسورات دیگر{" "}
                {String(r.gross - r.net - r.advances - r.loans)} · خالص{" "}
                {String(r.net)}
              </p>
            )}
            {admin && !r.snapshot && (
              <>
                <Form
                  id={id}
                  op="refresh"
                  title="محاسبه مجدد پیش‌نویس"
                  target={r.id}
                />
                <Form
                  id={id}
                  op={draft ? "review" : "finalize"}
                  title={draft ? "تأیید بررسی" : "ثبت نهایی"}
                  target={r.id}
                />
              </>
            )}
            {admin && r.status === "FINALIZED" && (
              <Form id={id} op="settle" target={r.id} title="ثبت پرداخت حقوق">
                <Input name="paidDate" label="تاریخ پرداخت" type="date" />
                <Input name="location" label="محل پرداخت" />
              </Form>
            )}
          </article>
        );
      })}
    </section>
  );
}
