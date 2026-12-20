import { redirect } from "next/navigation";
import { Activity, Database, HardDrive, ShieldCheck } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { GET as readHealth } from "@/app/api/health/route";
import { toPersianDigits, formatJalaliDateTime } from "@/lib/jalali";

export const dynamic = "force-dynamic";

export default async function SystemHealthPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "ADMIN") redirect(user.role === "NURSE" ? "/nurse/timeline" : "/dashboard");

  const response = await readHealth();
  const health = await response.json();
  const checks = [
    { label: "وضعیت سامانه", ok: health.status === "ok", icon: Activity },
    { label: "پایگاه داده", ok: health.db?.status === "up", icon: Database },
    { label: "فضای فایل‌ها", ok: health.storage?.uploadsWritable, icon: HardDrive },
    { label: "ذخیرهٔ اسناد پزشکی", ok: health.storage?.documentsWritable, icon: HardDrive },
    { label: "ذخیرهٔ پشتیبان", ok: health.storage?.backupsWritable, icon: HardDrive },
    { label: "بیش از ۱۰۰ مگابایت فضای آزاد", ok: health.storage?.spaceAvailable, icon: HardDrive },
    { label: "پیکربندی ورود", ok: health.auth?.configured ?? (health.status === "ok" ? true : undefined), icon: ShieldCheck },
  ];

  return (
    <section className="space-y-5">
      <div>
        <h1 className="text-2xl font-black">سلامت سامانه</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">آخرین بررسی {formatJalaliDateTime(health.timestamp)}</p>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {checks.map(({ label, ok, icon: Icon }) => (
          <div key={label} className="min-w-0 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl">
            <Icon className="w-6 h-6 mb-3 text-slate-500" aria-hidden="true" />
            <h2 className="text-sm font-bold">{label}</h2>
            <p className={`mt-2 text-sm font-bold ${ok === true ? "text-emerald-700 dark:text-emerald-400" : ok === false ? "text-rose-700 dark:text-rose-400" : "text-slate-500"}`}>
              {ok === true ? "فعال" : ok === false ? "خطا" : "نامشخص"}
            </p>
          </div>
        ))}
      </div>
      <dl className="max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-sm divide-y divide-slate-200 dark:divide-slate-800">
        <div className="flex justify-between gap-3 py-3"><dt>نسخه برنامه</dt><dd dir="ltr" className="font-bold">{health.version}</dd></div>
        <div className="flex justify-between gap-3 py-3"><dt>زمان فعالیت</dt><dd className="font-bold">{toPersianDigits(Math.floor(health.uptimeSeconds / 60))} دقیقه</dd></div>
        {health.db?.latencyMs != null && <div className="flex justify-between gap-3 py-3"><dt>زمان پاسخ بررسی</dt><dd className="font-bold">{toPersianDigits(health.db.latencyMs)} میلی‌ثانیه</dd></div>}
      </dl>
    </section>
  );
}
