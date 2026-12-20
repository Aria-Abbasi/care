import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getUserFromRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveTehranDateRange } from "@/lib/dvt";
import { formatDurationFa } from "@/lib/duration";
import { activityLabels, performancePageSize, type PerformanceData } from "@/lib/performance";

// Only explicit links merge bedside events. A measurement or note without a
// matching task remains visible in its own right, even in older records.
const events = Prisma.sql`
WITH vitals AS (
 SELECT v.*, CASE WHEN json_valid(v.extraData) THEN json_extract(v.extraData,'$.taskLogId') END taskRef,
 CASE WHEN json_valid(v.extraData) THEN
   CASE WHEN json_type(v.extraData,'$.notes')='text' THEN nullif(trim(json_extract(v.extraData,'$.notes')),'') END
 END metaNote
 FROM VitalLog v
),
unique_users AS (
 SELECT fullName, min(id) id FROM User GROUP BY fullName HAVING count(*)=1
),
linked AS (
 SELECT taskRef,nurseId,min(id) vitalId FROM vitals WHERE taskRef IS NOT NULL GROUP BY taskRef,nurseId
), events(id,stamp,actorId,kind,title,notes,vital,session,purchase) AS (
 SELECT 't:'||t.id,t.completedAt,t.nurseId,
 CASE WHEN t.restockHistoryId IS NOT NULL THEN 'purchase'
      WHEN d.id IS NOT NULL OR t.timerId IS NOT NULL THEN 'dvt_timer'
      WHEN t.medicationId IS NOT NULL THEN 'medication'
      WHEN v.type IS NOT NULL THEN v.type
      WHEN EXISTS (SELECT 1 FROM ClinicalNote c WHERE c.taskLogId=t.id AND c.deletedAt IS NULL AND c.photoUrl IS NOT NULL) THEN 'photo'
      ELSE 'other' END,
 t.taskTitle,coalesce(v.metaNote,t.notes,v.valueText),v.id,d.id,t.restockHistoryId
 FROM TaskLog t
 LEFT JOIN DvtSession d ON d.taskLogId=t.id OR (d.taskLogId IS NULL AND d.timerId=t.timerId)
 LEFT JOIN linked l ON l.taskRef=t.id AND l.nurseId=t.nurseId
 LEFT JOIN vitals v ON v.id=COALESCE(d.vitalLogId,l.vitalId)
 WHERE t.status='DONE' AND (d.id IS NULL OR d.status IN ('COMPLETED','RECOVERED'))
 UNION ALL
 SELECT 'd:'||d.id,d.endedAt,d.finisherId,'dvt_timer',d.taskTitle,d.notes,d.vitalLogId,d.id,NULL
 FROM DvtSession d WHERE d.status IN ('COMPLETED','RECOVERED') AND d.endedAt IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM TaskLog t WHERE t.status='DONE' AND (t.id=d.taskLogId OR t.timerId=d.timerId))
 UNION ALL
 SELECT 'v:'||v.id,v.recordedAt,v.nurseId,v.type,NULL,coalesce(v.metaNote,v.valueText),v.id,NULL,NULL
 FROM vitals v WHERE NOT EXISTS (SELECT 1 FROM DvtSession d WHERE d.vitalLogId=v.id)
 AND NOT EXISTS (
   SELECT 1 FROM TaskLog t
   LEFT JOIN DvtSession d ON d.taskLogId=t.id OR (d.taskLogId IS NULL AND d.timerId=t.timerId)
   JOIN linked l ON l.taskRef=t.id AND l.nurseId=t.nurseId
   WHERE t.status='DONE' AND d.vitalLogId IS NULL
   AND (d.id IS NULL OR d.status IN ('COMPLETED','RECOVERED')) AND l.vitalId=v.id
 )
 UNION ALL
 SELECT 'n:'||c.id,c.createdAt,c.nurseId,CASE WHEN c.photoUrl IS NULL THEN 'note' ELSE 'photo' END,
 NULL,c.noteText,NULL,NULL,NULL FROM ClinicalNote c
 WHERE c.deletedAt IS NULL AND c.timerId IS NULL
 AND NOT EXISTS (SELECT 1 FROM DvtSession d WHERE d.photoNoteId=c.id)
 AND NOT EXISTS (SELECT 1 FROM TaskLog t WHERE t.id=c.taskLogId AND t.status='DONE')
 UNION ALL
 SELECT 'h:'||h.id,h.createdAt,uu.id,'purchase',h.medicationName,h.description,NULL,NULL,h.id
 FROM MedicationHistory h
 LEFT JOIN unique_users uu ON uu.fullName=h.performedBy
 WHERE h.actionType='RESTOCKED'
 AND NOT EXISTS (SELECT 1 FROM TaskLog t WHERE t.restockHistoryId=h.id AND t.status='DONE')
 AND (NOT json_valid(h.detailsJson) OR
   CASE WHEN json_type(h.detailsJson,'$.amount') IN ('integer','real') THEN json_extract(h.detailsJson,'$.amount')
        WHEN json_type(h.detailsJson,'$.amount')='text' THEN CASE WHEN trim(json_extract(h.detailsJson,'$.amount')) GLOB '-*' THEN -1 ELSE 1 END
        ELSE 1 END >= 0)
)
`;

type Raw = {
  id:string; stamp:bigint; actor:string|null; kind:string; title:string|null; notes:string|null;
  valueNum:number|null; systolic:bigint|null; diastolic:bigint|null; bowelGrade:string|null;
  laxativeGiven:string|null; seconds:bigint|null; side:string|null; status:string|null;
  amount:bigint|number|string|null; valueText:string|null;
};
const units:Record<string,string> = {blood_sugar:"mg/dL",water_intake:"mL",urine_output:"mL",weight:"kg",dvt_measurement:"cm"};
const grades:Record<string,string> = {partial:"جزئی",normal:"طبیعی","1_plus":"۱ مثبت","2_plus":"۲ مثبت","3_plus":"۳ مثبت"};
const labelCase = Prisma.sql`CASE e.kind ${Prisma.join(Object.entries(activityLabels).map(([k, v]) => Prisma.sql`WHEN ${k} THEN ${v}`), " ")} ELSE ${activityLabels.other} END`;

function present(r:Raw) {
  const kind = Object.hasOwn(activityLabels,r.kind) ? r.kind : "other";
  const label = activityLabels[kind];
  let result = r.id.startsWith("t:") ? "انجام شد" : "ثبت شد";
  let value = "";
  if (kind === "blood_pressure") {
    if (r.systolic != null || r.diastolic != null) value = (r.systolic ?? "—") + "/" + (r.diastolic ?? "—") + " mmHg";
  } else if (kind === "dvt_timer") {
    result = r.status === "RECOVERED" ? "بازیابی شد" : "تکمیل شد";
    const duration = r.seconds ?? r.valueNum;
    if (duration != null) value = formatDurationFa(Number(duration));
  } else if (kind === "purchase" && r.amount != null && r.amount !== "") {
    const parsedAmount = Number(r.amount);
    value = Number.isFinite(parsedAmount) ? `${parsedAmount} عدد` : String(r.amount);
  }
  else if (kind === "bowel_movement" && r.bowelGrade) result = grades[r.bowelGrade] ?? r.bowelGrade;
  else if (kind === "laxative" && r.laxativeGiven) result = r.laxativeGiven;
  else if (r.valueNum != null) value = [r.valueNum, units[kind]].filter(x=>x!=null).join(" ");
  const side = r.side === "left" ? "پای چپ" : r.side === "right" ? "پای راست" : "";
  const title = r.title || label;
  return {id:r.id,at:Number(r.stamp),actor:r.actor ?? "نامشخص",kind,title:side && !title.includes(side) ? title+" · "+side : title,
    note:r.notes || r.valueText || "",result,value};
}

export async function GET(request:NextRequest) {
  const user=await getUserFromRequest(request);
  if(user?.role!=="ADMIN") return NextResponse.json({error:"دسترسی مجاز نیست"},{status:user?403:401});
  const p=request.nextUrl.searchParams;
  const range=p.get("range")||"today", from=p.get("from"), to=p.get("to"), actor=p.get("actor");
  const selected=new Set(p.getAll("kind").filter(Boolean));
  const page=Number(p.get("page")||1);
  let q:string;
  try { q=decodeURIComponent(request.headers.get("X-Activity-Search") || "").trim(); }
  catch { return NextResponse.json({error:"جست‌وجو نامعتبر است"},{status:400}); }
  const dates=resolveTehranDateRange(range,from,to,"today");
  if (dates.range!==range || (range==="custom" && (!from||!to||dates.fromIso!==from||dates.toIso!==to)) ||
      [...selected].some(kind=>!Object.hasOwn(activityLabels,kind)) || !Number.isSafeInteger(page) || page<1 || page>1000000 || q.length>120)
    return NextResponse.json({error:"تاریخ یا فیلتر نامعتبر است"},{status:400});
  // "Other" also covers legacy types that have no named category.
  const includeOther=selected.has("other");
  const excluded=Object.keys(activityLabels).filter(k=>!selected.has(k));
  const categoryFilter=includeOther
    ? (excluded.length ? Prisma.sql`AND e.kind NOT IN (${Prisma.join(excluded)})` : Prisma.empty)
    : (selected.size ? Prisma.sql`AND e.kind IN (${Prisma.join([...selected])})` : Prisma.empty);
  const where=Prisma.sql`WHERE e.stamp BETWEEN ${range==="all"?-8640000000000000:dates.startDate.getTime()} AND ${dates.endDate.getTime()}
    ${actor?Prisma.sql`AND e.actorId=${actor}`:Prisma.empty}
    ${categoryFilter}
    ${q?Prisma.sql`AND instr(lower(coalesce(e.title,${labelCase}) || ' ' || coalesce(e.notes,'')),lower(${q}))>0`:Prisma.empty}`;
  const [counts,records,users]=await prisma.$transaction([
    prisma.$queryRaw<{n:bigint}[]>`${events} SELECT count(*) n FROM events e ${where}`,
    prisma.$queryRaw<Raw[]>`${events}
      SELECT e.id,CAST(e.stamp AS INTEGER) stamp,coalesce(u.fullName,h.performedBy) actor,e.kind,e.title,e.notes,v.valueNum,v.valueText,
      v.systolic,v.diastolic,v.bowelGrade,v.laxativeGiven,d.durationSeconds seconds,d.status,
      coalesce(d.legSide,CASE WHEN json_valid(v.extraData) THEN json_extract(v.extraData,'$.legSide') END) side,
      CASE WHEN json_valid(h.detailsJson) THEN json_extract(h.detailsJson,'$.amount') END amount
      FROM events e LEFT JOIN User u ON u.id=e.actorId LEFT JOIN VitalLog v ON v.id=e.vital
      LEFT JOIN DvtSession d ON d.id=e.session LEFT JOIN MedicationHistory h ON h.id=e.purchase
      ${where} ORDER BY e.stamp DESC,e.id DESC LIMIT ${performancePageSize} OFFSET ${(page-1)*performancePageSize}`,
    prisma.user.findMany({select:{id:true,fullName:true},orderBy:{fullName:"asc"}})
  ]);
  return NextResponse.json({total:Number(counts[0].n),rows:records.map(present),users} satisfies PerformanceData,
    {headers:{"Cache-Control":"private, no-store"}});
}
