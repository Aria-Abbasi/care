import Payroll from "./Payroll";
import Workflow from "./Workflow";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { profile, age } from "@/lib/hr";
import { Form, Input } from "./forms";
import { redirect } from "next/navigation";

export default async function HR({
  searchParams,
}: {
  searchParams: Promise<{
    id?: string;
    q?: string;
    status?: string;
    error?: string;
  }>;
}) {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  const admin = u.role === "ADMIN",
    s = await searchParams,
    p = await profile(u, s.id || ""),
    q = s.q || "";
  const users = admin
    ? await prisma.user.findMany({
        where: { isActive: true, personnel: null },
        select: { id: true, username: true, fullName: true },
      })
    : [];
  const people = admin
    ? await prisma.personnel.findMany({
        where: {
          terminated:
            s.status === "active"
              ? null
              : s.status === "ended"
                ? { not: null }
                : undefined,
          OR: [
            { firstName: { contains: q } },
            { lastName: { contains: q } },
            { user: { username: { contains: q } } },
          ],
        },
        include: {
          user: { select: { username: true } },
          _count: { select: { requests: { where: { status: "PENDING" } } } },
        },
        orderBy: { lastName: "asc" },
      })
    : [];
  function fields(edit = false) {
    const v = edit ? p : null;
    return (
      <>
        <Input name="firstName" label="نام" value={v?.firstName} />
        <Input name="lastName" label="نام خانوادگی" value={v?.lastName} />
        <Input name="birth" label="تولد" type="date" value={v?.birth} />
        <Input name="start" label="شروع همکاری" type="date" value={v?.start} />
      </>
    );
  }
  return (
    <main
      dir="rtl"
      className="mx-auto max-w-5xl p-4 space-y-5 text-sm [&_section]:border [&_section]:rounded-2xl [&_section]:p-5 [&_h2]:font-bold [&_h2]:text-lg [&_select]:p-2 [&_select]:rounded-lg [&_select]:text-slate-900 [&_select]:bg-slate-100 [&_summary]:cursor-pointer [&_summary]:font-bold"
    >
      <h1 className="text-2xl font-bold">پرسنل و حقوق</h1>
      {s.error && (
        <p role="alert" className="text-rose-600">
          ثبت نشد. اطلاعات، دسترسی و وضعیت پرونده را بررسی کنید.
        </p>
      )}
      {admin && (
        <section>
          <details>
            <summary>افزودن از کاربران سامانه</summary>
            <Form op="create" title="افزودن">
              <select name="userId" required>
                <option value="">انتخاب کاربر</option>
                {users.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.fullName} ({x.username})
                  </option>
                ))}
              </select>
              {fields()}
            </Form>
          </details>
          <form className="my-4 flex gap-3 items-end flex-wrap">
            <Input name="q" label="نام یا نام کاربری" optional value={q} />
            <select name="status" defaultValue={s.status}>
              <option value="">همه</option>
              <option value="active">فعال</option>
              <option value="ended">خاتمه یافته</option>
            </select>
            <button>جستجو</button>
          </form>
          <div className="max-h-52 overflow-auto divide-y">
            {people.map((x) => (
              <a
                className="block py-3 text-teal-600"
                key={x.id}
                href={"/hr?id=" + x.id}
              >
                {x.firstName} {x.lastName} ({x.user.username}){" "}
                {x._count.requests > 0 &&
                  " · درخواست جدید " + x._count.requests}{" "}
                · {x.terminated ? "خاتمه یافته" : "فعال"}
              </a>
            ))}
          </div>
        </section>
      )}
      {p ? (
        <>
          <section>
            <h2>
              {p.firstName} {p.lastName} · {p.user.username}{" "}
              {!p.user.isActive && " (حساب غیرفعال)"}
            </h2>
            <p className="my-3">
              تولد {p.birth} · {age(p.birth)} سال · شروع {p.start} ·{" "}
              {p.terminated ? "پایان " + p.terminated : "فعال"}
            </p>
            {admin && !p.terminated && (
              <>
                <details>
                  <summary>ویرایش مشخصات</summary>
                  <Form id={p.id} op="edit" title="ذخیره">
                    {fields(true)}
                  </Form>
                </details>
                <details>
                  <summary>پایان همکاری</summary>
                  <Form id={p.id} op="terminate" title="ثبت پایان همکاری">
                    <Input name="effective" label="تاریخ مؤثر" type="date" />
                    <Input name="explanation" label="توضیح" />
                  </Form>
                </details>
              </>
            )}
            <details>
              <summary>سوابق همکاری</summary>
              {p.events.map((e) => (
                <p className="my-2 break-words" key={e.id}>
                  {e.action === "terminate"
                    ? "پایان همکاری"
                    : e.action === "create"
                      ? "شروع همکاری"
                      : "ویرایش"}{" "}
                  · {e.effective} · {e.explanation} · ثبت{" "}
                  {e.submitted.toLocaleString("fa-IR")} · {e.actor}
                </p>
              ))}
            </details>
          </section>
          <section>
            <h2>حساب‌های بانکی</h2>
            {p.accounts.map((a, i) => (
              <div className="py-3 break-words" key={a.id}>
                {a.bank} · <bdi dir="ltr">{a.details}</bdi>
                {!i
                  ? " ★ پیش‌فرض"
                  : admin &&
                    !p.terminated && (
                      <Form
                        id={p.id}
                        target={a.id}
                        op="default"
                        title="قرار دادن به عنوان پیش‌فرض"
                      />
                    )}
              </div>
            ))}
            {admin && !p.terminated && p.user.isActive && (
              <Form id={p.id} op="bank" title="افزودن و انتخاب پیش‌فرض">
                <Input name="bank" label="بانک" />
                <Input name="number" label="شماره حساب" />
                <Input name="iban" label="شبا (IR)" />
                <Input name="card" label="شماره کارت" />
              </Form>
            )}
          </section>
          <Workflow p={p} admin={admin} own={p.userId === u.id} />
          <Payroll p={p} admin={admin} />
        </>
      ) : (
        <p>{admin ? "پرونده را انتخاب کنید." : "پرونده‌ای یافت نشد."}</p>
      )}
    </main>
  );
}
