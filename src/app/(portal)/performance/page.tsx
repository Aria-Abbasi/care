"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, ChevronLeft, ChevronRight, ListChecks, RefreshCw, Search } from "lucide-react";
import { JalaliDatePicker } from "@/components/JalaliDatePicker";
import { formatJalaliDate, formatJalaliTime, toPersianDigits as fa } from "@/lib/jalali";
import { activityLabels, performancePageSize, type PerformanceData } from "@/lib/performance";

const periods = {today:"امروز",yesterday:"دیروز","7d":"۷ روز","30d":"۳۰ روز",day:"روز مشخص",custom:"بازه دلخواه",all:"کل دوره"};
const initial = {range:"today",from:"",to:"",kinds:[] as string[],actor:"",q:""};
const field = "block w-full h-11 mt-1.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 px-3 text-sm font-medium";
const button = "inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-xl text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40";
const tones:Record<string,string> = {
  medication:"bg-violet-100 text-violet-900 dark:bg-violet-900/50 dark:text-violet-200",
  purchase:"bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200",
  blood_pressure:"bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200",
  blood_sugar:"bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200",
  dvt_timer:"bg-teal-100 text-teal-900 dark:bg-teal-900/50 dark:text-teal-200",
  dvt_measurement:"bg-cyan-100 text-cyan-900 dark:bg-cyan-900/50 dark:text-cyan-200",
  water_intake:"bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-200",
  urine_output:"bg-orange-100 text-orange-900 dark:bg-orange-900/50 dark:text-orange-200"
};

export default function Performance() {
  const [filters,setFilters]=useState(initial);
  const [page,setPage]=useState(1);
  const [revision,refresh]=useState(0);
  const [data,setData]=useState<PerformanceData|null>(null);
  const [state,setState]=useState("loading");
  const {range,from,to,kinds,actor,q}=filters;
  const pickDay=range==="day", custom=range==="custom";
  const incomplete=(pickDay&&!from)||(custom&&(!from||!to||from>to));
  const update=(patch:Partial<typeof initial>)=>{
    if (Object.keys(patch).every(key => {
      const k = key as keyof typeof initial;
      if (Array.isArray(patch[k]) && Array.isArray(filters[k])) {
        const a = patch[k] as string[], b = filters[k] as string[];
        return a.length === b.length && a.every((v, i) => v === b[i]);
      }
      return filters[k] === patch[k];
    })) return;
    setPage(1);
    setFilters(old=>({...old,...patch}));
    setState("loading");
  };
  // Use a functional updater so rapid taps or batched clicks never drop a category.
  const toggleKind=(key:string)=>{
    setPage(1);
    setFilters(old=>{
      if (!key) return old.kinds.length ? {...old,kinds:[]} : old;
      const next = old.kinds.includes(key) ? old.kinds.filter(k=>k!==key) : [...old.kinds,key];
      return {...old,kinds:next};
    });
  };
  useEffect(()=>{
    if(incomplete) return;
    const controller=new AbortController();
    const query=new URLSearchParams({range:pickDay?"custom":range,actor,page:String(page)});
    for (const kind of kinds) query.append("kind",kind);
    if(custom||pickDay) {query.set("from",from);query.set("to",pickDay?from:to);}
    setState("loading");
    const timer=setTimeout(async()=>{
      try {
        // Free text may contain clinical information. Keep it out of URL logs.
        const res=await fetch("/api/admin/performance?"+query,{cache:"no-store",signal:controller.signal,
          headers:{"X-Activity-Search":encodeURIComponent(q.trim())}});
        if(res.status===401||res.status===403) {
          if(!controller.signal.aborted) setState("forbidden");
          return;
        }
        if(!res.ok) throw new Error();
        const payload:PerformanceData=await res.json();
        if(controller.signal.aborted) return;
        setData(payload);
        setState("ready");
        if(page>1 && !payload.rows.length) setPage(1);
      } catch {if(!controller.signal.aborted)setState("error");}
    },q?280:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[range,from,to,kinds,actor,q,custom,pickDay,incomplete,page,revision]);
  const pages=Math.max(1,Math.ceil((data?.total||0)/performancePageSize));
  const ready=!incomplete && state==="ready" && data;
  return <div className="space-y-5 text-slate-900 dark:text-slate-100">
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <div className="flex items-center gap-3">
        <span className="p-3 bg-emerald-700 text-white rounded-2xl"><ListChecks /></span>
        <div><h1 className="text-xl font-black">گزارش عملکرد</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">فعالیت‌های انجام‌شده و ثبت‌های بالینی · به وقت ایران</p></div>
      </div>
      <Link href="/dashboard" className={button}><ArrowRight size={16}/>داشبورد</Link>
    </div>
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-4 sm:p-5 space-y-4">
      <div className="flex gap-1 flex-wrap">
        {Object.entries(periods).map(([key,label])=><button key={key} aria-pressed={range===key}
          className={button+(range===key?" text-white bg-emerald-700 hover:!bg-emerald-800":"")}
          onClick={()=>update({range:key})}>{label}</button>)}
      </div>
      {(pickDay||custom)&&<div className="grid sm:grid-cols-2 gap-3 max-w-xl">
        <JalaliDatePicker value={from} onChange={v=>update({from:v})} ariaLabel={pickDay?"تاریخ":"از تاریخ"} placeholder={pickDay?"انتخاب روز":"از تاریخ"}/>
        {custom&&<JalaliDatePicker value={to} onChange={v=>update({to:v})} ariaLabel="تا تاریخ" placeholder="تا تاریخ"/>}
      </div>}
      <fieldset className="min-w-0">
        <legend className="mb-2 text-xs font-bold">دسته‌بندی بالینی
          <span className="mr-2 font-normal text-slate-500 dark:text-slate-400" aria-live="polite">
            {kinds.length ? fa(kinds.length)+" دسته انتخاب شده" : "می‌توانید چند دسته را انتخاب کنید"}
          </span>
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {[["","همه دسته‌ها"], ...Object.entries(activityLabels)].map(([key,label])=>{
            const selected = key ? kinds.includes(key) : !kinds.length;
            return <button type="button" key={key} aria-pressed={selected}
              onClick={()=>toggleKind(key)}
              className={"inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-emerald-500 "+
                (selected ? "border-emerald-700 bg-emerald-700 text-white" :
                  "border-slate-200 hover:border-emerald-500 dark:border-slate-700 dark:hover:border-emerald-400")}>
              {selected && <Check size={14} aria-hidden/>}{label}
            </button>;
          })}
        </div>
      </fieldset>
      <div className="grid sm:grid-cols-2 lg:grid-cols-[1fr_1.5fr_auto] gap-3 items-end text-xs font-bold">
        <label>ثبت‌کننده<select className={field} value={actor} onChange={e=>update({actor:e.target.value})}>
          <option value="">همه کاربران</option>
          {data?.users.map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}
        </select></label>
        <label className="relative">جست‌وجو<Search size={17} className="absolute right-3 bottom-3 text-slate-400"/>
          <input type="search" value={q} maxLength={120} onChange={e=>update({q:e.target.value})} placeholder="عنوان فعالیت یا توضیحات" className={field+" pr-10"}/></label>
        <button className={button+" text-emerald-700 dark:text-emerald-300"} onClick={()=>update(initial)}>پاک کردن فیلترها</button>
      </div>
    </section>
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl overflow-hidden">
      <div className="flex items-center justify-between gap-2 py-3 px-4 border-b border-slate-100 dark:border-slate-800">
        <h2 className="text-sm font-bold" aria-live="polite">{ready?fa(data.total)+" ثبت":"نتایج"} <span className="text-xs font-normal text-slate-500 dark:text-slate-400"> · جدیدترین ابتدا</span></h2>
        <button onClick={()=>refresh(v=>v+1)} className={button}><RefreshCw size={15}/>به‌روزرسانی</button>
      </div>
      {!ready||!data.rows.length ? <p role="status" className="p-10 text-sm text-center">
        {incomplete?custom&&from&&to?"تاریخ پایان باید بعد از شروع یا برابر با آن باشد.":"تاریخ را انتخاب کنید.":state==="forbidden"?"دسترسی به گزارش عملکرد برای حساب شما مجاز نیست.":state==="error"?"دریافت گزارش ناموفق بود. دوباره به‌روزرسانی کنید.":state==="loading"?"در حال دریافت گزارش…":"برای این فیلترها فعالیتی ثبت نشده است."}
      </p> : <>
        <table className="block lg:table w-full table-fixed text-right text-sm">
          <thead className="hidden lg:table-header-group bg-slate-50 dark:bg-slate-800 text-xs text-slate-600 dark:text-slate-300">
            <tr>{["تاریخ شمسی و ساعت ایران","ثبت‌کننده","دسته‌بندی و فعالیت","توضیحات","نتیجه","مقدار و واحد"].map((h,i)=><th key={h} className="p-4" style={{width:["15%","13%","21%","25%","12%","14%"][i]}}>{h}</th>)}</tr>
          </thead>
          <tbody className="block lg:table-row-group divide-y divide-slate-100 dark:divide-slate-800">
            {data.rows.map(r=><tr key={r.id} className="grid grid-cols-2 gap-3 lg:table-row p-4 hover:bg-emerald-50/40 dark:hover:bg-slate-800/60 [&>td]:lg:p-4 [&>td]:align-top">
              <td className="text-xs font-bold tabular-nums"><span dir="ltr">{formatJalaliDate(r.at)}</span><span className="block mt-1 text-slate-500 dark:text-slate-400">{formatJalaliTime(r.at)}</span></td>
              <td className="font-bold text-xs break-words [overflow-wrap:anywhere]">{r.actor}</td>
              <td className="col-span-2 min-w-0"><span className={"inline-block text-[11px] font-bold rounded-lg px-2 py-1 "+(tones[r.kind]||"bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200")}>{activityLabels[r.kind]}</span>
                {r.title!==activityLabels[r.kind]&&<p className="mt-1 text-sm font-bold break-words [overflow-wrap:anywhere]">{r.title}</p>}</td>
              <td className="col-span-2 min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs leading-6 text-slate-600 dark:text-slate-300">{r.note||"—"}</td>
              <td className="text-xs text-emerald-700 dark:text-emerald-300 font-bold break-words [overflow-wrap:anywhere]"><span className="lg:hidden">نتیجه · </span>{r.result}</td>
              <td className="font-bold text-sm break-words [overflow-wrap:anywhere]"><span className="lg:hidden text-xs font-normal">مقدار · </span><bdi dir={r.kind==="dvt_timer"||r.kind==="purchase"?"rtl":"ltr"}>{r.value?fa(r.value):"—"}</bdi></td>
            </tr>)}
          </tbody>
        </table>
        <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 p-3 text-xs">
          <button className={button} disabled={page<=1} onClick={()=>setPage(page-1)}><ChevronRight size={16}/>قبلی</button>
          صفحه {fa(page)} از {fa(pages)}
          <button className={button} disabled={page>=pages} onClick={()=>setPage(page+1)}>بعدی<ChevronLeft size={16}/></button>
        </div>
      </>}
    </section>
  </div>;
}
