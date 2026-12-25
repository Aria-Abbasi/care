import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { age, isoToJalaliDisplay, profile } from "@/lib/hr";
import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";
import { prisma } from "@/lib/prisma";
import BankReveal from "./BankReveal";
import { Form, Input, JalaliDateField } from "./forms";
import Payroll from "./Payroll";
import Settlement from "./Settlement";
import Workflow from "./Workflow";

export default async function HR({
  searchParams,
}: {
  searchParams: Promise<{
    id?: string;
    q?: string;
    status?: string;
    previewMonth?: string;
    error?: string;
    msg?: string;
  }>;
}) {
  const u = await getCurrentUser();
  if (!u) redirect("/login?expired=1");
  if (u.role === "VIEWER") redirect("/dashboard");

  const admin = u.role === "ADMIN";
  const s = await searchParams;
  const p = await profile(u, s.id || "", s.previewMonth);
  const q = s.q || "";

  const users = admin
    ? await prisma.user.findMany({
        where: {
          isActive: true,
          role: { in: ["ADMIN", "NURSE"] },
          personnel: null,
        },
        select: { id: true, username: true, fullName: true, role: true },
        orderBy: { fullName: "asc" },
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
          user: { select: { username: true, isActive: true, role: true } },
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
        <JalaliDateField
          name="birth"
          label="تاریخ تولد"
          value={v?.birth || ""}
          placeholder="1369/01/01"
        />
        <JalaliDateField
          name="start"
          label="تاریخ شروع همکاری"
          value={v?.start || ""}
          placeholder="1403/01/01"
        />
      </>
    );
  }

  return (
    <div
      dir="rtl"
      className="mx-auto max-w-5xl p-2 sm:p-3 space-y-4 text-[13px] sm:text-sm break-words [overflow-wrap:anywhere] [&_section]:border [&_section]:border-slate-200 dark:[&_section]:border-slate-800 [&_section]:bg-white dark:[&_section]:bg-slate-900 [&_section]:rounded-2xl [&_section]:p-3.5 sm:[&_section]:p-4 [&_h2]:font-bold [&_h2]:text-[15px] sm:[&_h2]:text-base [&_select]:min-h-11 [&_select]:px-3 [&_select]:py-2 [&_select]:rounded-xl [&_select]:border [&_select]:border-slate-300 dark:[&_select]:border-slate-700 [&_select]:text-slate-900 dark:[&_select]:text-slate-100 [&_select]:bg-white dark:[&_select]:bg-slate-900 [&_summary]:min-h-11 [&_summary]:cursor-pointer [&_summary]:font-bold"
    >
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg sm:text-[21px] font-black text-slate-900 dark:text-slate-100">
          پرسنل و حقوق
        </h1>
        <span className="text-xs font-bold px-3 py-1 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
          واحد مبالغ: تومان · تقویم شمسی
        </span>
      </div>

      {s.error && (
        <p
          role="alert"
          className="no-print rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-bold text-rose-700 dark:text-rose-300"
        >
          {s.msg || "ثبت نشد. اطلاعات، دسترسی و وضعیت پرونده را بررسی کنید."}
        </p>
      )}

      {admin && (
        <section className="no-print">
          <details>
            <summary>افزودن پرسنل از کاربران مجاز سامانه (مدیر / پرستار)</summary>
            <Form op="create" title="افزودن پرسنل">
              <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200">
                <span>کاربر سامانه</span>
                <select name="userId" required>
                  <option value="">انتخاب کاربر</option>
                  {users.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.fullName} ({x.username}) · {x.role === "ADMIN" ? "مدیر" : "پرستار"}
                    </option>
                  ))}
                </select>
              </label>
              {fields()}
            </Form>
          </details>

          <form className="my-4 flex gap-3 items-end flex-wrap">
            <Input name="q" label="جستجو (نام یا نام کاربری)" optional value={q} />
            <label className="grid gap-1 text-xs font-bold text-slate-700 dark:text-slate-200">
              <span>وضعیت همکاری</span>
              <select name="status" defaultValue={s.status}>
                <option value="">همه</option>
                <option value="active">فعال</option>
                <option value="ended">خاتمه یافته</option>
              </select>
            </label>
            <button className="min-h-11 rounded-xl bg-teal-700 hover:bg-teal-800 text-white px-4 py-2 text-xs font-bold">
              جستجو
            </button>
          </form>

          <div className="max-h-56 overflow-auto divide-y divide-slate-200 dark:divide-slate-800">
            {people.map((x) => (
              <a
                className={`flex flex-wrap items-center justify-between gap-2 py-2.5 px-2 rounded-lg transition ${
                  p?.id === x.id
                    ? "bg-teal-50 dark:bg-teal-950/50 text-teal-900 dark:text-teal-200"
                    : "text-teal-700 dark:text-teal-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                }`}
                key={x.id}
                href={"/hr?id=" + x.id}
              >
                <span className="font-bold">
                  {x.firstName} {x.lastName} ({x.user.username})
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  {!x.user.isActive && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                      ورود غیرفعال
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.5 rounded-full ${
                      x.terminated
                        ? "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                        : "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300"
                    }`}
                  >
                    {x.terminated ? "خاتمه یافته" : "شاغل"}
                  </span>
                  {x._count.requests > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                      {toPersianDigits(x._count.requests)} درخواست
                    </span>
                  )}
                </span>
              </a>
            ))}
          </div>
        </section>
      )}

      {p ? (
        <>
          <nav
            aria-label="بخش‌های پرونده پرسنلی"
            className="no-print flex flex-wrap gap-2 text-xs font-bold"
          >
            <a href="#hr-profile" className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500">
              مشخصات
            </a>
            {admin && (
              <a href="#hr-bank" className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500">
                حساب بانکی
              </a>
            )}
            <a href="#hr-payroll" className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500">
              حقوق و فیش‌ها
            </a>
            {admin && p.terminated && (
              <a href="#hr-settlement" className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300">
                تسویه نهایی
              </a>
            )}
          </nav>

          <section id="hr-profile" className="no-print">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2>
                {p.firstName} {p.lastName} · {p.user.username}
              </h2>
              <div className="flex flex-wrap gap-2 text-xs font-bold">
                <span
                  className={`px-2.5 py-1 rounded-full ${
                    p.user.isActive
                      ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300"
                      : "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300"
                  }`}
                >
                  {p.user.isActive ? "ورود: فعال" : "ورود: غیرفعال"}
                </span>
                <span
                  className={`px-2.5 py-1 rounded-full ${
                    p.terminated
                      ? "bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300"
                      : "bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300"
                  }`}
                >
                  {p.terminated
                    ? `پایان همکاری: ${isoToJalaliDisplay(p.terminated)}`
                    : "اشتغال: فعال"}
                </span>
              </div>
            </div>

            <p className="my-3 text-slate-600 dark:text-slate-300">
              تولد: {isoToJalaliDisplay(p.birth)} ({toPersianDigits(age(p.birth))} سال) · شروع همکاری:{" "}
              {isoToJalaliDisplay(p.start)}
            </p>

            {admin && (
              <div className="space-y-2 mt-3">
                <details>
                  <summary>ویرایش مشخصات پرونده</summary>
                  <Form id={p.id} op="edit" title="ذخیره تغییرات">
                    {fields(true)}
                  </Form>
                </details>
                {!p.terminated && (
                  <details>
                    <summary>ثبت پایان همکاری</summary>
                    <Form
                      id={p.id}
                      op="terminate"
                      title="ثبت پایان همکاری"
                      danger
                      confirmMessage="آیا از ثبت پایان همکاری برای این کارمند اطمینان دارید؟"
                    >
                      <JalaliDateField name="effective" label="آخرین روز کاری" />
                      <Input name="explanation" label="توضیح پایان همکاری" />
                    </Form>
                  </details>
                )}
              </div>
            )}

            <details className="mt-3">
              <summary>سوابق همکاری</summary>
              <div className="mt-2 space-y-1.5 text-xs">
                {p.events.map((e) => (
                  <p className="py-1 border-b border-slate-100 dark:border-slate-800" key={e.id}>
                    <strong>
                      {e.action === "terminate"
                        ? "پایان همکاری"
                        : e.action === "create"
                          ? "شروع همکاری"
                          : "ویرایش"}
                    </strong>{" "}
                    · تاریخ مؤثر: {isoToJalaliDisplay(e.effective)} · {e.explanation} · ثبت:{" "}
                    {formatJalaliDateTime(e.submitted)} · {e.actorName}
                  </p>
                ))}
              </div>
            </details>
          </section>

          {admin && (
            <section id="hr-bank" className="no-print">
              <h2>حساب‌های بانکی (محرمانه — فقط مدیر)</h2>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-2">
                {p.accounts.length === 0 && (
                  <p className="py-2 text-xs text-slate-500">حساب بانکی ثبت نشده است.</p>
                )}
                {p.accounts.map((a) => (
                  <div className="py-3 break-words" key={a.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold">{a.bank}</span>
                      <span>·</span>
                      {a.unavailable ? (
                        <span className="text-amber-600 dark:text-amber-400 text-xs">
                          {a.masked}
                        </span>
                      ) : (
                        <bdi dir="ltr" className="font-mono text-xs">
                          {a.masked}
                        </bdi>
                      )}
                      {a.isDefault && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300">
                          ★ پیش‌فرض
                        </span>
                      )}
                    </div>
                    {!a.unavailable && (
                      <BankReveal personId={p.id} accountId={a.id} />
                    )}
                    {!a.isDefault && (
                      <Form
                        id={p.id}
                        target={a.id}
                        op="default"
                        title="انتخاب به عنوان پیش‌فرض"
                      />
                    )}
                  </div>
                ))}
              </div>

              <details className="mt-3">
                <summary>افزودن حساب بانکی جدید</summary>
                <Form id={p.id} op="bank" title="افزودن و انتخاب پیش‌فرض">
                  <Input name="bank" label="نام بانک" placeholder="مثلاً ملت" />
                  <Input name="number" label="شماره حساب" dir="ltr" inputMode="numeric" />
                  <Input name="iban" label="شماره شبا (IR)" dir="ltr" placeholder="IR..." />
                  <Input name="card" label="شماره کارت ۱۶ رقمی" dir="ltr" inputMode="numeric" />
                </Form>
              </details>
            </section>
          )}

          {admin && <Settlement p={p} />}
          <Workflow p={p} admin={admin} own={p.userId === u.id} />
          <Payroll p={p} admin={admin} selectedPreviewMonth={s.previewMonth} />
        </>
      ) : (
        <p className="text-slate-600 dark:text-slate-400">
          {admin ? "برای مشاهده جزئیات، یک پرونده پرسنلی را انتخاب کنید." : "پرونده پرسنلی برای حساب شما ثبت نشده است."}
        </p>
      )}
    </div>
  );
}
