import type { profile } from "@/lib/hr";
import { Form, Input } from "./forms";
type Person = NonNullable<Awaited<ReturnType<typeof profile>>>;
const labels: Record<string, string> = {
  leave: "مرخصی",
  advance: "مساعده",
  loan: "وام",
  bonus: "پاداش",
  other: "سایر",
  PENDING: "در انتظار",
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
  function payment(kind: string, target = "", reverse = false) {
    return (
      <Form
        id={id}
        op={reverse ? "reverse" : "pay"}
        target={target}
        title={reverse ? "ثبت برگشت" : "ثبت پرداخت"}
      >
        {kind ? (
          <input type="hidden" name="kind" value={kind} />
        ) : (
          <select name="kind">
            <option value="bonus">پاداش</option>
            <option value="other">سایر</option>
          </select>
        )}
        {!reverse && <Input name="amount" label="مبلغ" />}
        <Input name="date" label="تاریخ" type="date" />
        <Input name="title" label="عنوان" />
        <Input name="location" label="محل پرداخت" />
        <Input name="reference" label="شناسه یکتای تراکنش" />
      </Form>
    );
  }
  return (
    <>
      <section>
        <h2>درخواست‌ها · ریال</h2>
        {own &&
          !p.terminated &&
          ["leave", "advance", "loan"].map((op) => (
            <details key={op}>
              <summary>درخواست {labels[op]}</summary>
              <Form id={id} op={op} title="ارسال">
                {op === "leave" ? (
                  <>
                    <Input name="start" type="date" label="از" />
                    <Input name="end" type="date" label="تا" />
                  </>
                ) : (
                  <Input name="amount" label="مبلغ" />
                )}
                {op === "loan" && (
                  <Input name="installment" label="قسط ماهانه" />
                )}
                <Input
                  name="explanation"
                  label="توضیح"
                  optional={op !== "leave"}
                />
              </Form>
            </details>
          ))}
        {p.requests.map((r) => {
          const limit = r.loan?.amount ?? r.advance?.amount,
            kind = r.leave ? "leave" : r.loan ? "loan" : "advance";
          return (
            <article className="border-t py-3 mt-3" key={r.id}>
              <strong>
                {labels[kind]} · {labels[r.status]}
              </strong>{" "}
              · {r.submitted.toLocaleString("fa-IR")}
              <p>
                {r.leave
                  ? r.leave.start + " تا " + r.leave.end
                  : limit &&
                    [
                      "مبلغ " + limit,
                      "پرداخت " + r.paid,
                      "مانده پرداخت " + (limit - r.paid),
                      "مانده بازپرداخت " +
                        (r.paid -
                          r.recoveries.reduce((sum, x) => sum + x.amount, 0n)),
                      r.loan ? "قسط " + r.loan.installment : "",
                    ].join(" · ")}
              </p>
              <p>
                {r.explanation} {r.note && " | نظر مدیر " + r.note}
              </p>
              {admin &&
                r.status === "PENDING" &&
                ["approve", "reject"].map((op) => (
                  <Form
                    key={op}
                    id={id}
                    op={op}
                    target={r.id}
                    title={op === "approve" ? "تأیید" : "رد"}
                  >
                    <Input name="note" label="نظر مدیر" optional />
                  </Form>
                ))}
              {admin && limit && r.status === "APPROVED" && payment(kind, r.id)}
            </article>
          );
        })}
      </section>
      <section>
        <h2>پرداخت‌ها · ریال</h2>
        {admin && payment("")}
        {p.payments.map((x) => (
          <article className="border-t py-3" key={x.id}>
            {x.date} · {labels[x.kind]} · {x.title} · {String(x.amount)} ·{" "}
            {x.location} · {x.reference} {x.reversal && " (برگشت خورده)"}
            {admin && !x.reversal && !x.reversalOf && (
              <details>
                <summary>برگشت تراکنش</summary>
                {payment(x.kind, x.id, true)}
              </details>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
