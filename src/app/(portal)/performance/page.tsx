"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RefreshCw,
  Search,
  Stethoscope,
} from "lucide-react";
import { usePortalRole } from "@/components/admin/PortalRole";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import {
  formatJalaliDate,
  formatJalaliTime,
  tehranTodayISO,
  toPersianDigits as fa,
} from "@/lib/jalali";
import {
  activityLabels,
  performancePageSize,
  type PerformanceData,
  type PerformanceRow,
} from "@/lib/performance";

const periods = {
  today: "امروز",
  yesterday: "دیروز",
  "7d": "۷ روز",
  "30d": "۳۰ روز",
  day: "روز مشخص",
  custom: "بازه دلخواه",
  all: "کل دوره",
};

type FilterState = {
  range: string;
  from: string;
  to: string;
  kinds: string[];
  actor: string;
  q: string;
  drug: string;
  title: string;
  mode: string;
  photo: boolean;
  note: boolean;
  value: boolean;
  off: boolean;
};

const initial: FilterState = {
  range: "today",
  from: "",
  to: "",
  kinds: [],
  actor: "",
  q: "",
  drug: "",
  title: "",
  mode: "",
  photo: false,
  note: false,
  value: false,
  off: false,
};

const field =
  "block w-full min-h-10 mt-1 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-sm sm:text-[13px] font-medium";
const button =
  "inline-flex items-center justify-center gap-1.5 min-h-10 px-3 rounded-xl text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition";

const groupTones: Record<string, string> = {
  medication: "bg-violet-100 text-violet-900 dark:bg-violet-900/50 dark:text-violet-200",
  purchase: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200",
  blood_pressure: "bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200",
  blood_sugar: "bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200",
  dvt_timer: "bg-teal-100 text-teal-900 dark:bg-teal-900/50 dark:text-teal-200",
  dvt_measurement: "bg-cyan-100 text-cyan-900 dark:bg-cyan-900/50 dark:text-cyan-200",
  water_intake: "bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-200",
  urine_output: "bg-orange-100 text-orange-900 dark:bg-orange-900/50 dark:text-orange-200",
  food_log: "bg-lime-100 text-lime-900 dark:bg-lime-900/50 dark:text-lime-200",
  medical_care: "bg-indigo-100 text-indigo-900 dark:bg-indigo-900/50 dark:text-indigo-200",
  hygiene_care: "bg-fuchsia-100 text-fuchsia-900 dark:bg-fuchsia-900/50 dark:text-fuchsia-200",
};

const timingTones: Record<string, string> = {
  on_time: "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  early: "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  late: "bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
};

function readInitialFiltersFromUrl(): { filters: FilterState; page: number } {
  if (typeof window === "undefined") return { filters: initial, page: 1 };
  const sp = new URLSearchParams(window.location.search);
  const rawRange = (sp.get("range") || "").trim();
  const from = (sp.get("from") || "").trim();
  const to = (sp.get("to") || "").trim();
  const isoOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  let range = Object.hasOwn(periods, rawRange) ? rawRange : "today";
  if (range === "custom" && isoOk(from) && isoOk(to) && from === to && sp.get("pickDay") === "1") {
    range = "day";
  } else if (!rawRange && (isoOk(from) || isoOk(to))) {
    range = from && to && from === to ? "day" : "custom";
  }
  const kinds = sp.getAll("kind").filter((k) => Object.hasOwn(activityLabels, k));
  const pageNum = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
  return {
    filters: {
      ...initial,
      range,
      from: isoOk(from) ? from : "",
      to: isoOk(to) ? to : "",
      kinds,
      actor: sp.get("actor") || "",
      drug: sp.get("drug") || "",
      mode: ["scheduled", "adhoc"].includes(sp.get("mode") || "") ? sp.get("mode")! : "",
      photo: sp.get("photo") === "1",
      note: sp.get("note") === "1",
      value: sp.get("value") === "1",
      off: sp.get("off") === "1",
    },
    page: pageNum,
  };
}

function syncFiltersToUrl(filters: FilterState, page: number) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const sp = new URLSearchParams();
  if (filters.range !== "today") sp.set("range", filters.range);
  if ((filters.range === "day" || filters.range === "custom") && filters.from) {
    sp.set("from", filters.from);
  }
  if (filters.range === "custom" && filters.to) {
    sp.set("to", filters.to);
  }
  for (const kind of filters.kinds) sp.append("kind", kind);
  if (filters.actor) sp.set("actor", filters.actor);
  if (filters.drug) sp.set("drug", filters.drug);
  if (filters.mode) sp.set("mode", filters.mode);
  if (filters.photo) sp.set("photo", "1");
  if (filters.note) sp.set("note", "1");
  if (filters.value) sp.set("value", "1");
  if (filters.off) sp.set("off", "1");
  if (page > 1) sp.set("page", String(page));
  const qs = sp.toString();
  const next = url.pathname + (qs ? "?" + qs : "") + url.hash;
  const cur = window.location.pathname + window.location.search + window.location.hash;
  if (next !== cur) window.history.replaceState({}, "", next);
}

function PerformanceRowItem({ row }: { row: PerformanceRow }) {
  // Exact approved 11-field order:
  // 1. ساعت  2. تاریخ  3. تأخیر/تعجیل  4. گروه  5. زیرگروه
  // 6. نام فعالیت  7. توضیحات  8. مقدار  9. نوع ثبت  10. نتیجه  11. ثبت‌کننده
  const segments: Array<{ key: string; node: React.ReactNode }> = [
    {
      key: "time",
      node: (
        <time
          dateTime={new Date(row.at).toISOString()}
          dir="ltr"
          className="font-bold text-slate-900 dark:text-slate-100 tabular-nums shrink-0"
        >
          {formatJalaliTime(row.at)}
        </time>
      ),
    },
    {
      key: "date",
      node: (
        <span dir="ltr" className="text-slate-600 dark:text-slate-400 tabular-nums shrink-0">
          {formatJalaliDate(row.at)}
        </span>
      ),
    },
  ];

  if (row.timingLabel) {
    segments.push({
      key: "timing",
      node: (
        <span
          className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[11px] font-bold shrink-0 ${
            timingTones[row.timingStatus || ""] ||
            "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700"
          }`}
        >
          {row.timingLabel}
        </span>
      ),
    });
  }

  segments.push({
    key: "group",
    node: (
      <strong
        className={`rounded-md px-1.5 py-0.5 text-xs font-bold shrink-0 ${
          groupTones[row.kind] ||
          "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200"
        }`}
      >
        {row.group}
      </strong>
    ),
  });

  if (row.subgroup) {
    segments.push({
      key: "subgroup",
      node: (
        <span className="font-bold text-slate-800 dark:text-slate-200">
          <bdi>{row.subgroup}</bdi>
        </span>
      ),
    });
  }

  if (row.displayTitle) {
    segments.push({
      key: "title",
      node: (
        <span className="font-semibold text-slate-900 dark:text-slate-100">
          <bdi>{row.displayTitle}</bdi>
        </span>
      ),
    });
  }

  if (row.displayNote) {
    segments.push({
      key: "note",
      node: (
        <span className="text-slate-700 dark:text-slate-300">
          <bdi>{row.displayNote}</bdi>
        </span>
      ),
    });
  }

  if (row.value) {
    segments.push({
      key: "value",
      node: (
        <span className="font-black text-slate-900 dark:text-white tabular-nums">
          <bdi dir={row.valueDir}>{fa(row.value)}</bdi>
        </span>
      ),
    });
  }

  segments.push({
    key: "mode",
    node: (
      <span className="text-slate-600 dark:text-slate-400">
        {row.scheduled ? "زمان‌بندی‌شده" : "موردی"}
      </span>
    ),
  });

  if (row.result) {
    segments.push({
      key: "result",
      node: (
        <span className="font-semibold text-emerald-800 dark:text-emerald-300">
          <bdi>{row.result}</bdi>
        </span>
      ),
    });
  }

  if (row.actor) {
    segments.push({
      key: "actor",
      node: (
        <span className="text-slate-500 dark:text-slate-400">
          <bdi>{row.actor}</bdi>
        </span>
      ),
    });
  }

  return (
    <li
      data-testid="performance-row"
      className="px-3.5 py-2 text-[13px] leading-6 [overflow-wrap:anywhere] hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
    >
      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
        {segments.map((seg, idx) => (
          <span key={seg.key} className="inline-flex items-baseline gap-x-1.5 min-w-0">
            {idx > 0 && (
              <span
                aria-hidden="true"
                className="text-slate-300 dark:text-slate-600 select-none"
              >
                ·
              </span>
            )}
            {seg.node}
          </span>
        ))}
        {row.hasPhoto && (
          <span
            title="دارای تصویر بالینی"
            aria-label="دارای تصویر بالینی"
            className="inline-flex items-center text-emerald-600 dark:text-emerald-400 mr-1"
          >
            <Camera className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
        )}
      </div>
    </li>
  );
}

export default function Performance() {
  const userRole = usePortalRole();
  const [filters, setFilters] = useState<FilterState>(initial);
  const [urlHydrated, setUrlHydrated] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<PerformanceData | null>(null);
  const [state, setState] = useState("loading");
  const [tehranDay, setTehranDay] = useState<string>(() => tehranTodayISO());

  // Hydrate explicit URL query parameters on mount (deep links & refresh persistence)
  useEffect(() => {
    const hydrated = readInitialFiltersFromUrl();
    setFilters(hydrated.filters);
    setPage(hydrated.page);
    setUrlHydrated(true);
  }, []);

  // Keep URL synced with active filters & pagination
  useEffect(() => {
    if (!urlHydrated) return;
    syncFiltersToUrl(filters, page);
  }, [filters, page, urlHydrated]);

  // Automatic Tehran midnight rollover when range === "today"
  useEffect(() => {
    const checkDay = () => {
      const current = tehranTodayISO();
      if (current !== tehranDay) {
        setTehranDay(current);
        if (filters.range === "today") {
          refresh((v) => v + 1);
        }
      }
    };
    const interval = window.setInterval(checkDay, 30000);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, [tehranDay, filters.range]);

  const { range, from, to, kinds, actor, q, drug, title, mode, photo, note, value, off } =
    filters;
  const pickDay = range === "day",
    custom = range === "custom";
  const incomplete = (pickDay && !from) || (custom && (!from || !to || from > to));
  const canViewPurchases = data ? data.canViewPurchases : userRole === "ADMIN";

  const update = (patch: Partial<FilterState>) => {
    if (
      Object.keys(patch).every((key) => {
        const k = key as keyof FilterState;
        if (Array.isArray(patch[k]) && Array.isArray(filters[k])) {
          const a = patch[k] as string[],
            b = filters[k] as string[];
          return a.length === b.length && a.every((v, i) => v === b[i]);
        }
        return filters[k] === patch[k];
      })
    ) {
      return;
    }
    setPage(1);
    setFilters((old) => ({ ...old, ...patch }));
    setState("loading");
  };

  // Use a functional updater so rapid taps or batched clicks never drop a category.
  const toggleKind = (key: string) => {
    setPage(1);
    setFilters((old) => {
      if (!key) return old.kinds.length ? { ...old, kinds: [] } : old;
      const next = old.kinds.includes(key)
        ? old.kinds.filter((k) => k !== key)
        : [...old.kinds, key];
      return { ...old, kinds: next };
    });
  };

  useEffect(() => {
    if (!urlHydrated || incomplete) return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      range: pickDay ? "custom" : range,
      actor,
      drug,
      mode,
      page: String(page),
    });
    for (const [key, on] of Object.entries({ photo, note, value, off })) {
      if (on) query.set(key, "1");
    }
    for (const kind of kinds) {
      if (kind === "purchase" && userRole !== "ADMIN") continue;
      query.append("kind", kind);
    }
    if (custom || pickDay) {
      query.set("from", from);
      query.set("to", pickDay ? from : to);
    }
    setState("loading");
    const timer = setTimeout(async () => {
      try {
        // Free text may contain clinical information. Keep it out of URL logs.
        const res = await fetch("/api/admin/performance?" + query, {
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "X-Activity-Title": encodeURIComponent(title),
            "X-Activity-Search": encodeURIComponent(q.trim()),
          },
        });
        if (res.status === 401 || res.status === 403) {
          if (!controller.signal.aborted) {
            setData(null);
            setState("forbidden");
          }
          return;
        }
        if (!res.ok) throw new Error();
        const payload: PerformanceData = await res.json();
        if (controller.signal.aborted) return;
        setData(payload);
        setState("ready");
        if (page > 1 && !payload.rows.length) setPage(1);
      } catch {
        if (!controller.signal.aborted) setState("error");
      }
    }, q ? 280 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    urlHydrated,
    range,
    from,
    to,
    kinds,
    actor,
    q,
    drug,
    title,
    mode,
    photo,
    note,
    value,
    off,
    custom,
    pickDay,
    incomplete,
    page,
    revision,
    userRole,
  ]);

  const pages = Math.max(1, Math.ceil((data?.total || 0) / performancePageSize));
  const categoryTotal = Object.values(data?.counts ?? {}).reduce((sum, n) => sum + n, 0);
  const ready = !incomplete && state === "ready" && data;

  return (
    <div className="space-y-4 text-slate-900 dark:text-slate-100">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <span className="p-2.5 bg-emerald-700 text-white rounded-xl">
            <ListChecks className="w-5 h-5" />
          </span>
          <div>
            <h1 className="text-lg sm:text-[21px] font-black leading-tight">گزارش عملکرد</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              فعالیت‌های انجام‌شده و ثبت‌های بالینی
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <Link href="/dashboard" className={button}>
            <ArrowRight size={15} />
            <span>داشبورد</span>
          </Link>
          {userRole === "NURSE" && (
            <Link
              href="/nurse/timeline"
              className={
                button +
                " bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/70"
              }
            >
              <Stethoscope size={15} />
              <span>بازگشت به صفحه پرستار</span>
            </Link>
          )}
        </div>
      </div>

      <details className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-3.5">
        <summary className="cursor-pointer text-[13px] leading-6 [overflow-wrap:anywhere]">
          <strong>فیلترها</strong> ·{" "}
          {[
            periods[range as keyof typeof periods],
            (custom || pickDay) && from,
            custom && to,
            ...kinds.map((k) => activityLabels[k]),
            data?.users.find((u) => u.id === actor)?.fullName,
            data?.medications.find((m) => m.id === drug)?.nameFa,
            title,
            q,
            mode && (mode === "scheduled" ? "زمان‌بندی‌شده" : "موردی"),
            photo && "دارای عکس",
            note && "دارای توضیحات",
            value && "دارای مقدار عددی",
            off && "خارج از ساعت مقرر",
          ]
            .filter(Boolean)
            .join(" · ")}
        </summary>

        <div className="flex gap-1 flex-wrap">
          {Object.entries(periods).map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={range === key}
              className={
                button +
                (range === key ? " text-white bg-emerald-700 hover:!bg-emerald-800" : "")
              }
              onClick={() => update({ range: key })}
            >
              {label}
            </button>
          ))}
        </div>

        {(pickDay || custom) && (
          <div className="grid sm:grid-cols-2 gap-3 max-w-xl">
            <JalaliDatePicker
              value={from}
              onChange={(v) => update({ from: v })}
              ariaLabel={pickDay ? "تاریخ" : "از تاریخ"}
              placeholder={pickDay ? "انتخاب روز" : "از تاریخ"}
            />
            {custom && (
              <JalaliDatePicker
                value={to}
                onChange={(v) => update({ to: v })}
                ariaLabel="تا تاریخ"
                placeholder="تا تاریخ"
              />
            )}
          </div>
        )}

        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-xs font-bold">
            دسته‌بندی بالینی
            <span
              className="mr-2 font-normal text-slate-500 dark:text-slate-400"
              aria-live="polite"
            >
              {kinds.length
                ? fa(kinds.length) + " دسته انتخاب شده"
                : "می‌توانید چند دسته را انتخاب کنید"}
            </span>
          </legend>
          <label className="mb-2 inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="accent-emerald-700 size-4"
              checked={showEmpty}
              onChange={(e) => setShowEmpty(e.target.checked)}
            />
            نمایش دسته‌های بدون ثبت
          </label>
          <div className="flex flex-wrap gap-1.5">
            {[["", "همه دسته‌ها"], ...Object.entries(activityLabels)].map(([key, label]) => {
              if (key === "weight" || key === "mobility") return null;
              if (key === "purchase" && !canViewPurchases) return null;
              const count = key ? (data?.counts[key] ?? 0) : categoryTotal;
              if (key && !showEmpty && !count && !kinds.includes(key)) return null;
              const selected = key ? kinds.includes(key) : !kinds.length;
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={selected}
                  onClick={() => toggleKind(key)}
                  className={
                    "inline-flex min-h-10 items-center gap-1 rounded-full border px-3 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-emerald-500 " +
                    (selected
                      ? "border-emerald-700 bg-emerald-700 text-white"
                      : "border-slate-200 hover:border-emerald-500 dark:border-slate-700 dark:hover:border-emerald-400")
                  }
                >
                  {selected && <Check size={14} aria-hidden />}
                  {label}
                  <span
                    className={
                      "rounded-full px-1.5 text-[11px] tabular-nums " +
                      (selected ? "bg-white/20" : "bg-black/10 dark:bg-white/10")
                    }
                  >
                    {ready ? fa(count) : "…"}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-2.5 text-xs font-bold [&>label]:min-w-0">
          <label>
            ثبت‌کننده
            <select
              className={field}
              value={actor}
              onChange={(e) => update({ actor: e.target.value })}
            >
              <option value="">همه کاربران</option>
              {data?.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName}
                </option>
              ))}
            </select>
          </label>
          <label>
            نوع ثبت
            <select
              className={field}
              value={mode}
              onChange={(e) => update({ mode: e.target.value })}
            >
              <option value="">همه ثبت‌ها</option>
              <option value="scheduled">زمان‌بندی‌شده</option>
              <option value="adhoc">موردی</option>
            </select>
          </label>
          <label>
            نام دارو
            <select
              className={field}
              value={drug}
              onChange={(e) => update({ drug: e.target.value })}
            >
              <option value="">بدون محدودیت دارو</option>
              {data?.medications.map((m) => (
                <option key={m.id} value={m.id}>
                  {[m.boxNumber ? `کد ${fa(m.boxNumber)}` : "", m.nameFa, m.dosage]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            عنوان فعالیت
            <select
              className={field}
              value={title}
              onChange={(e) => update({ title: e.target.value })}
            >
              <option value="">همه عنوان‌ها</option>
              {title && !data?.titles.includes(title) && (
                <option value={title}>{title}</option>
              )}
              {data?.titles.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs font-bold">
          {(
            [
              ["photo", "دارای عکس"],
              ["note", "دارای توضیحات"],
              ["value", "دارای مقدار عددی"],
              ["off", "خارج از ساعت مقرر"],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="inline-flex min-h-10 items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                className="accent-emerald-700 size-4"
                checked={filters[key]}
                onChange={(e) => update({ [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>

        <div className="grid sm:grid-cols-[1fr_auto] gap-3 items-end text-xs font-bold">
          <label className="relative">
            جست‌وجو
            <Search size={16} className="absolute right-3 bottom-2.5 text-slate-400" />
            <input
              type="search"
              value={q}
              maxLength={120}
              onChange={(e) => update({ q: e.target.value })}
              placeholder="عنوان فعالیت، کد دارو یا توضیحات"
              className={field + " pr-9"}
            />
          </label>
          <button
            type="button"
            className={button + " text-emerald-700 dark:text-emerald-300"}
            onClick={() => {
              setShowEmpty(false);
              update(initial);
            }}
          >
            پاک کردن فیلترها
          </button>
        </div>
      </details>

      {ready && (
        <div className="grid gap-3 lg:grid-cols-2">
          {kinds
            .filter((k) => k === "blood_sugar" || k === "blood_pressure")
            .map((kind) => (
              <MeasurementChart
                key={kind}
                kind={kind}
                points={data.readings.filter((r) => r.kind === kind)}
              />
            ))}
        </div>
      )}

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 py-2.5 px-3.5 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-sm font-bold" aria-live="polite">
            {ready ? fa(data.total) + " ثبت" : "نتایج"}{" "}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
              · جدیدترین ابتدا
            </span>
          </h2>
          <button type="button" onClick={() => refresh((v) => v + 1)} className={button}>
            <RefreshCw size={14} />
            <span>به‌روزرسانی</span>
          </button>
        </div>

        {!ready || !data.rows.length ? (
          <p role="status" className="p-8 text-[13px] text-center text-slate-500 dark:text-slate-400">
            {incomplete
              ? custom && from && to
                ? "تاریخ پایان باید بعد از شروع یا برابر با آن باشد."
                : "تاریخ را انتخاب کنید."
              : state === "forbidden"
                ? "دسترسی به گزارش عملکرد برای حساب شما مجاز نیست."
                : state === "error"
                  ? "دریافت گزارش ناموفق بود. دوباره به‌روزرسانی کنید."
                  : state === "loading"
                    ? "در حال دریافت گزارش…"
                    : "برای این فیلترها فعالیتی ثبت نشده است."}
          </p>
        ) : (
          <>
            <ol
              dir="rtl"
              aria-label="فعالیت‌ها"
              className="divide-y divide-slate-100 dark:divide-slate-800"
            >
              {data.rows.map((r) => (
                <PerformanceRowItem key={r.id} row={r} />
              ))}
            </ol>
            <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 px-3 py-2 text-xs">
              <button
                type="button"
                className={button}
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronRight size={15} />
                <span>قبلی</span>
              </button>
              <span className="tabular-nums">
                صفحه {fa(page)} از {fa(pages)}
              </span>
              <button
                type="button"
                className={button}
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                <span>بعدی</span>
                <ChevronLeft size={15} />
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function MeasurementChart({
  kind,
  points,
}: {
  kind: string;
  points: PerformanceData["readings"];
}) {
  const pressure = kind === "blood_pressure";
  const max = points.reduce((m, p) => Math.max(m, ...p.values.map((v) => v ?? 0)), 1);
  const [limit, show] = useState(12);
  return (
    <figure className="min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white p-3.5 dark:bg-slate-900">
      <figcaption className="text-sm font-bold mb-2">
        {activityLabels[kind]} · {pressure ? "سیستول / دیاستول (mmHg)" : "mg/dL"}
      </figcaption>
      {!points.length && <p className="text-xs text-slate-500">اندازه‌گیری ثبت نشده است.</p>}
      <ol className="space-y-1.5 text-xs tabular-nums">
        {points.slice(0, limit).map((p) => (
          <li key={p.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
            <time dir="ltr" dateTime={new Date(p.at).toISOString()}>
              {formatJalaliDate(p.at)} {formatJalaliTime(p.at)}
            </time>
            <div dir="ltr" aria-hidden className="space-y-1">
              {p.values.map((v, i) => (
                <div key={i} className="h-2 rounded bg-slate-100 dark:bg-slate-800">
                  {v !== null && (
                    <div
                      className={"h-full rounded " + (i ? "bg-amber-500" : "bg-teal-600")}
                      style={{ width: (100 * v) / max + "%" }}
                    />
                  )}
                </div>
              ))}
            </div>
            <bdi dir="ltr">{fa(p.values.map((v) => v ?? "—").join("/"))}</bdi>
          </li>
        ))}
      </ol>
      {points.length > limit && (
        <button type="button" className={button + " mt-2"} onClick={() => show(limit + 12)}>
          نمایش بیشتر
        </button>
      )}
    </figure>
  );
}
