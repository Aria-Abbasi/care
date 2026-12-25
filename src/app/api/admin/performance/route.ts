import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getUserFromRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveTehranDateRange } from "@/lib/dvt";
import { formatTimerClockFa } from "@/lib/duration";
import { formatLaxativeAmount } from "@/lib/digestiveNotes";
import { toPersianDigits } from "@/lib/jalali";
import {
  activityLabels,
  computePerformanceTiming,
  MEAL_SLOT_LABELS,
  MEAL_TAG_LABELS,
  NOTE_CATEGORY_LABELS,
  performancePageSize,
  type PerformanceData,
  type PerformanceRow,
} from "@/lib/performance";

// Only explicit links merge bedside events. A measurement or note without a
// matching task remains visible in its own right, even in older records.
const events = Prisma.sql`
WITH vitals AS (
 SELECT v.*, CASE WHEN json_valid(v.extraData) THEN json_extract(v.extraData,'$.taskLogId') END taskRef,
 CASE WHEN json_valid(v.extraData) THEN
   CASE WHEN json_type(v.extraData,'$.notes')='text' THEN trim(json_extract(v.extraData,'$.notes')) END
 END metaNote
 FROM VitalLog v
),
unique_users AS (
 SELECT fullName, min(id) id FROM User GROUP BY fullName HAVING count(*)=1
),
linked AS (
 SELECT taskRef,nurseId,min(id) vitalId FROM vitals WHERE taskRef IS NOT NULL GROUP BY taskRef,nurseId
), base(id,stamp,actorId,kind,title,notes,vital,session,purchase) AS (
 SELECT 't:'||t.id,t.completedAt,t.nurseId,
 CASE WHEN t.restockHistoryId IS NOT NULL THEN 'purchase'
      WHEN d.id IS NOT NULL OR t.timerId IS NOT NULL THEN 'dvt_timer'
      WHEN t.medicationId IS NOT NULL THEN 'medication'
      WHEN v.type IS NOT NULL THEN v.type
      WHEN coalesce(s.category,a.category)='meal' OR s.itemType='meal' THEN 'food_log'
      WHEN coalesce(s.category,a.category) IN ('medical_care','medical','پزشکی','مراقبت‌های پزشکی') THEN 'medical_care'
      WHEN coalesce(s.category,a.category) IN ('hygiene_care','hygiene','بهداشتی','مراقبت‌های بهداشتی') THEN 'hygiene_care'
      WHEN coalesce(s.category,a.category) IN ('routine','مراقبتی','فوریت') THEN 'routine'
      WHEN EXISTS (SELECT 1 FROM ClinicalNote c WHERE c.taskLogId=t.id AND c.deletedAt IS NULL AND c.photoUrl IS NOT NULL) THEN 'photo'
      WHEN EXISTS (SELECT 1 FROM ClinicalNote c WHERE c.taskLogId=t.id AND c.deletedAt IS NULL) THEN 'note'
      ELSE 'other' END,
 CASE WHEN s.category='meal' AND t.taskTitle='ثبت نیجه غدا' THEN 'ثبت نتیجه غذا' ELSE t.taskTitle END,
 coalesce(v.metaNote,nullif(trim(t.notes),''),v.valueText),v.id,d.id,t.restockHistoryId
 FROM TaskLog t
 LEFT JOIN Schedule s ON s.id=t.scheduleId
 LEFT JOIN AdhocSuggestion a ON a.id=t.templateId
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
), details AS (
 SELECT b.*,v.recordedAt measuredAt,coalesce(t.medicationId,h.medicationId) drug,
   m.boxNumber medBoxNumber,
   (coalesce(t.scheduleId,d.scheduleId,t.occurrenceTime,d.occurrenceTime) IS NOT NULL) scheduled,
   coalesce(t.isOffSchedule,0) offSchedule,
   coalesce(d.occurrenceTime,t.occurrenceTime) occurrenceTime,
   t.occurrenceKey occurrenceKey,
   CAST(coalesce(d.startedAt,t.startedAt) AS INTEGER) startedAt,
   t.offScheduleMinutes offScheduleMinutes,
   v.mealTag mealTag,
   v.extraData vitalExtraData,
   s.mealRelation scheduleMealRelation,
   s.rulesJson scheduleRulesJson,
   a.title templateTitle,
   cn.category noteCategory,
   cn.legSide noteLegSide,
   (b.kind='photo' OR EXISTS (
     SELECT 1 FROM ClinicalNote c WHERE c.deletedAt IS NULL AND c.photoUrl IS NOT NULL
       AND (c.taskLogId=t.id OR c.id=d.photoNoteId OR c.timerId=coalesce(d.timerId,t.timerId))
   )) hasPhoto,
   (SELECT group_concat(n.noteText,char(10)) FROM ClinicalNote n
      WHERE n.deletedAt IS NULL AND (n.taskLogId=t.id OR n.id=d.photoNoteId OR n.timerId=coalesce(d.timerId,t.timerId))
      AND trim(n.noteText) NOT IN ('','ثبت تصویر','ثبت تصویر بالینی','یادداشت بالینی')
      AND trim(n.noteText)<>trim(coalesce(b.notes,''))
      AND NOT (length(trim(coalesce(b.notes,'')))>0 AND
        substr(trim(n.noteText),-length(' - توضیحات: '||trim(b.notes)))=' - توضیحات: '||trim(b.notes))
   ) attached,
   coalesce(d.durationSeconds,t.durationSeconds) seconds,d.status,
   v.systolic,v.diastolic,v.bowelGrade,v.laxativeGiven,v.valueNum,v.valueText,
   coalesce(d.legSide,t.legSide,CASE WHEN json_valid(v.extraData) THEN json_extract(v.extraData,'$.legSide') END) side,
   CASE WHEN json_valid(h.detailsJson) THEN json_extract(h.detailsJson,'$.amount') END amount,
   coalesce(u.fullName,h.performedBy) actor
 FROM base b
 LEFT JOIN TaskLog t ON t.id=CASE WHEN b.id LIKE 't:%' THEN substr(b.id,3) END
 LEFT JOIN Schedule s ON s.id=coalesce(t.scheduleId,(SELECT d2.scheduleId FROM DvtSession d2 WHERE d2.id=b.session))
 LEFT JOIN AdhocSuggestion a ON a.id=t.templateId
 LEFT JOIN User u ON u.id=b.actorId
 LEFT JOIN VitalLog v ON v.id=b.vital
 LEFT JOIN DvtSession d ON d.id=b.session
 LEFT JOIN MedicationHistory h ON h.id=b.purchase
 LEFT JOIN Medication m ON m.id=coalesce(t.medicationId,h.medicationId)
 LEFT JOIN ClinicalNote cn ON cn.id=CASE WHEN b.id LIKE 'n:%' THEN substr(b.id,3) END
), events AS (
 SELECT *,trim(coalesce(CASE
   WHEN trim(notes) IN ('ثبت تصویر','ثبت تصویر بالینی','یادداشت بالینی') THEN ''
   WHEN kind='dvt_timer' AND trim(notes)='مراقبت DVT: مدت ثبت نشده' THEN ''
   WHEN kind='dvt_timer' AND notes LIKE 'مراقبت DVT: %بالا بردن پا%' THEN
     CASE WHEN instr(notes,' - ')>0 THEN substr(notes,instr(notes,' - ')+3) ELSE '' END
   WHEN (kind='laxative' AND notes LIKE 'مصرف ملین: %') OR (kind='bowel_movement' AND notes LIKE 'کارکرد روده: %') THEN
     CASE WHEN instr(notes,' - توضیحات: ')>0 THEN substr(notes,instr(notes,' - توضیحات: ')+length(' - توضیحات: ')) ELSE '' END
   WHEN (kind='blood_sugar' AND notes LIKE 'قند خون: % mg/dL%')
     OR (kind='blood_pressure' AND notes LIKE 'فشار خون: % mmHg%')
     OR (kind='water_intake' AND notes LIKE 'مصرف مایعات: % cc%')
     OR (kind='urine_output' AND notes LIKE 'تخلیه ادرار: % cc%')
     OR (kind='weight' AND notes LIKE 'وزن: % kg%') THEN
     CASE WHEN instr(notes,' - ')>0 THEN substr(notes,instr(notes,' - ')+3) ELSE '' END
   ELSE notes END,'')||char(10)||coalesce(attached,''),char(10)||' ') description
 FROM details
)
`;

type Raw = {
  hasPhoto: bigint;
  offSchedule: bigint;
  scheduled: bigint;
  description: string;
  id: string;
  stamp: bigint;
  actor: string | null;
  kind: string;
  title: string | null;
  valueNum: number | null;
  systolic: bigint | null;
  diastolic: bigint | null;
  bowelGrade: string | null;
  laxativeGiven: string | null;
  seconds: bigint | null;
  side: string | null;
  status: string | null;
  amount: bigint | number | string | null;
  medBoxNumber: string | null;
  occurrenceTime: string | null;
  occurrenceKey: string | null;
  startedAt: bigint | null;
  offScheduleMinutes: bigint | null;
  mealTag: string | null;
  vitalExtraData: string | null;
  scheduleMealRelation: string | null;
  scheduleRulesJson: string | null;
  templateTitle: string | null;
  noteCategory: string | null;
  noteLegSide: string | null;
};

const units: Record<string, string> = {
  blood_sugar: "mg/dL",
  water_intake: "میلی‌لیتر",
  urine_output: "میلی‌لیتر",
  weight: "kg",
  dvt_measurement: "cm",
};

const grades: Record<string, string> = {
  partial: "جزئی",
  normal: "طبیعی",
  "1_plus": "۱ مثبت",
  "2_plus": "۲ مثبت",
  "3_plus": "۳ مثبت",
};

const labelCase = Prisma.sql`CASE e.kind ${Prisma.join(
  Object.entries(activityLabels).map(([k, v]) => Prisma.sql`WHEN ${k} THEN ${v}`),
  " "
)} ELSE ${activityLabels.other} END`;

function parseJsonObj(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // ignore malformed json
  }
  return {};
}

function stripAdhocPrefix(raw: string): string {
  return raw.replace(/^\[موردی\]\s*/, "").trim();
}

function normalizeCompare(raw: string): string {
  return raw
    .replace(/[\u200B-\u200F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function resolveMealSubgroup(r: Raw): string {
  const rules = parseJsonObj(r.scheduleRulesJson);
  const mealSlot = typeof rules.mealSlot === "string" ? rules.mealSlot.trim().toUpperCase() : "";
  if (mealSlot && MEAL_SLOT_LABELS[mealSlot]) {
    return MEAL_SLOT_LABELS[mealSlot];
  }
  const rel = (r.scheduleMealRelation || "").trim().toUpperCase();
  if (rel && MEAL_SLOT_LABELS[rel]) {
    return MEAL_SLOT_LABELS[rel];
  }
  return "";
}

function stripMedicationCodePrefix(title: string, boxNumber: string): string {
  const escapedEn = boxNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedFa = toPersianDigits(boxNumber).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^کد\\s*(?:${escapedEn}|${escapedFa})\\s*[-–—·:]+\\s*`);
  return title.replace(re, "").trim();
}

function present(r: Raw): PerformanceRow {
  const kind = Object.hasOwn(activityLabels, r.kind) ? r.kind : "other";
  const label = activityLabels[kind];
  const scheduled = Boolean(r.scheduled);
  let result = r.id.startsWith("t:") ? "انجام شد" : "ثبت شد";
  let value = "";
  let valueDir: "ltr" | "rtl" = "rtl";

  const vitalMeta = parseJsonObj(r.vitalExtraData);

  if (kind === "blood_pressure") {
    if (r.systolic != null || r.diastolic != null) {
      value = `${r.systolic ?? "—"}/${r.diastolic ?? "—"} mmHg`;
      valueDir = "ltr";
    }
  } else if (kind === "dvt_timer") {
    result = r.status === "RECOVERED" ? "بازیابی شد" : "انجام شد";
    const duration = r.seconds ?? r.valueNum;
    if (duration != null) {
      value = formatTimerClockFa(Number(duration));
      valueDir = "ltr";
    }
  } else if (kind === "purchase" && r.amount != null && r.amount !== "") {
    const parsedAmount = Number(r.amount);
    value = Number.isFinite(parsedAmount) ? `${parsedAmount} عدد` : String(r.amount);
    valueDir = "rtl";
  } else if (kind === "bowel_movement") {
    if (r.bowelGrade) result = grades[r.bowelGrade] ?? r.bowelGrade;
  } else if (kind === "laxative") {
    const laxAmount = formatLaxativeAmount(vitalMeta);
    if (laxAmount) {
      value = laxAmount;
      valueDir = "rtl";
    }
  } else if (r.valueNum != null) {
    value = [r.valueNum, units[kind]].filter((x) => x != null && x !== "").join(" ");
    valueDir = ["blood_sugar", "weight", "dvt_measurement"].includes(kind) ? "ltr" : "rtl";
  }

  const side = r.side === "left" ? "پای چپ" : r.side === "right" ? "پای راست" : "";
  const rawTitle = (r.title || label).trim();
  const legacyTitle = side && !rawTitle.includes(side) ? `${rawTitle} · ${side}` : rawTitle;

  // Group & subgroup from structured stored data (never free-text guessing)
  let group = label;
  let subgroup = "";
  let displayTitle = stripAdhocPrefix(rawTitle);

  if (kind === "medication") {
    group = "دارو";
    const code = r.medBoxNumber?.trim() || "";
    if (code) {
      subgroup = `کد ${toPersianDigits(code)}`;
      displayTitle = stripMedicationCodePrefix(displayTitle, code);
    }
  } else if (kind === "purchase") {
    group = "خرید دارو";
    displayTitle = displayTitle.replace(/^خرید داروی\s+/, "").trim();
    const code = r.medBoxNumber?.trim() || "";
    if (code) {
      subgroup = `کد ${toPersianDigits(code)}`;
      displayTitle = stripMedicationCodePrefix(displayTitle, code);
    }
  } else if (kind === "dvt_timer") {
    group = "DVT";
    subgroup = side;
    if (side) {
      displayTitle = displayTitle
        .replace(new RegExp(`\\s*[·\\-–—]?\\s*${side}\\s*$`), "")
        .trim();
    }
    if (!displayTitle) displayTitle = "مراقبت DVT";
  } else if (kind === "blood_sugar") {
    group = "سنجش بالینی";
    subgroup = "قند خون";
  } else if (kind === "blood_pressure") {
    group = "سنجش بالینی";
    subgroup = "فشار خون";
  } else if (kind === "weight") {
    group = "سنجش بالینی";
    subgroup = "وزن";
  } else if (kind === "dvt_measurement") {
    group = "سنجش بالینی";
    subgroup = "اندازه‌گیری دور پا";
    if (side && !displayTitle.includes(side)) {
      displayTitle = side;
    }
  } else if (kind === "food_log") {
    group = "تغذیه";
    subgroup = resolveMealSubgroup(r);
  } else if (kind === "medical_care") {
    group = "مراقبت پزشکی";
    const sub = r.templateTitle ? stripAdhocPrefix(r.templateTitle) : "";
    if (sub && normalizeCompare(sub) !== normalizeCompare(displayTitle)) {
      subgroup = sub;
    }
  } else if (kind === "hygiene_care") {
    group = "مراقبت بهداشتی";
    const sub = r.templateTitle ? stripAdhocPrefix(r.templateTitle) : "";
    if (sub && normalizeCompare(sub) !== normalizeCompare(displayTitle)) {
      subgroup = sub;
    }
  } else if (kind === "laxative") {
    group = "ملین";
    subgroup = r.laxativeGiven?.trim() || "";
  } else if (kind === "note" || kind === "photo") {
    group = kind === "photo" ? "عکس بالینی" : "یادداشت بالینی";
    const noteSide =
      r.noteLegSide === "left" ? "پای چپ" : r.noteLegSide === "right" ? "پای راست" : side;
    if (noteSide) {
      subgroup = noteSide;
    } else if (r.noteCategory && NOTE_CATEGORY_LABELS[r.noteCategory]) {
      subgroup = NOTE_CATEGORY_LABELS[r.noteCategory];
    }
  }

  // Deduplicate displayTitle when it repeats group or subgroup verbatim (or generic "ثبت <subgroup>")
  const genericTitles = new Set(
    [
      group,
      subgroup,
      subgroup ? `ثبت ${subgroup}` : "",
      group ? `ثبت ${group}` : "",
      kind === "water_intake" ? "مصرف آب و مایعات" : "",
      kind === "urine_output" ? "تخلیه ادرار" : "",
      kind === "bowel_movement" ? "کنترل اجابت مزاج (کارکرد روده)" : "",
      kind === "bowel_movement" ? "ثبت کارکرد شکم" : "",
      kind === "laxative" ? "مصرف داروی ملین" : "",
      kind === "laxative" ? "ثبت داروی ملین" : "",
    ]
      .filter(Boolean)
      .map(normalizeCompare)
  );
  if (genericTitles.has(normalizeCompare(displayTitle))) {
    displayTitle = "";
  }

  // Include structured blood sugar mealTag (e.g. "ناشتا") in displayNote without polluting SQL note=1 filter
  let displayNote = r.description;
  if (kind === "blood_sugar" && r.mealTag) {
    const tagFa = MEAL_TAG_LABELS[r.mealTag] || "";
    if (tagFa && !displayNote.includes(tagFa)) {
      displayNote = displayNote ? `${tagFa} — ${displayNote}` : tagFa;
    }
  }

  const timing = computePerformanceTiming({
    scheduled,
    kind,
    occurrenceTime: r.occurrenceTime,
    occurrenceKey: r.occurrenceKey,
    startedAt: r.startedAt != null ? Number(r.startedAt) : null,
    completedAt: Number(r.stamp),
    storedOffScheduleMinutes:
      r.offScheduleMinutes != null ? Number(r.offScheduleMinutes) : null,
  });

  return {
    id: r.id,
    at: Number(r.stamp),
    actor: r.actor ?? "نامشخص",
    kind,
    group,
    subgroup,
    title: legacyTitle,
    displayTitle,
    note: r.description,
    displayNote,
    result,
    value,
    valueDir,
    hasPhoto: Boolean(r.hasPhoto),
    offSchedule: Boolean(r.offSchedule),
    scheduled,
    timingMinutes: timing.minutes,
    timingStatus: timing.status,
    timingLabel: timing.label,
  };
}

export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "دسترسی مجاز نیست" }, { status: 401 });
  }
  if (user.role !== "ADMIN" && user.role !== "NURSE") {
    return NextResponse.json({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }
  const canViewPurchases = user.role === "ADMIN";

  const p = request.nextUrl.searchParams;
  const range = p.get("range") || "today",
    from = p.get("from"),
    to = p.get("to"),
    actor = p.get("actor");
  const selected = new Set(p.getAll("kind").filter(Boolean));
  const page = Number(p.get("page") || 1);
  const mode = p.get("mode") || "",
    drug = p.get("drug");
  let q: string, title: string;
  try {
    title = decodeURIComponent(request.headers.get("X-Activity-Title") || "");
    q = decodeURIComponent(request.headers.get("X-Activity-Search") || "").trim();
  } catch {
    return NextResponse.json({ error: "جست‌وجو نامعتبر است" }, { status: 400 });
  }
  const dates = resolveTehranDateRange(range, from, to, "today");
  if (
    !["", "scheduled", "adhoc"].includes(mode) ||
    dates.range !== range ||
    (range === "custom" && (!from || !to || dates.fromIso !== from || dates.toIso !== to)) ||
    [...selected].some((kind) => !Object.hasOwn(activityLabels, kind)) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1000000 ||
    q.length > 120 ||
    title.length > 300
  ) {
    return NextResponse.json({ error: "تاریخ یا فیلتر نامعتبر است" }, { status: 400 });
  }

  // Strictly block non-admin roles from querying purchase data
  if (!canViewPurchases && selected.has("purchase")) {
    return NextResponse.json(
      { error: "دسترسی به اطلاعات خرید دارو برای این نقش مجاز نیست" },
      { status: 403 }
    );
  }

  // Server-side exclusion of all purchase / restock events for non-ADMIN users
  const purchaseGuard = canViewPurchases
    ? Prisma.empty
    : Prisma.sql`AND e.kind <> 'purchase' AND e.purchase IS NULL AND ltrim(coalesce(e.title,'')) NOT LIKE 'خرید داروی%' AND ltrim(coalesce(e.title,'')) NOT LIKE '[موردی] خرید داروی%' AND ltrim(coalesce(e.notes,'')) NOT LIKE 'خرید و شارژ موجودی دارو%'`;

  // "Other" also covers legacy types that have no named category.
  const includeOther = selected.has("other");
  const excluded = Object.keys(activityLabels).filter((k) => !selected.has(k));
  const categoryFilter = includeOther
    ? excluded.length
      ? Prisma.sql`AND e.kind NOT IN (${Prisma.join(excluded)})`
      : Prisma.empty
    : selected.size
      ? Prisma.sql`AND e.kind IN (${Prisma.join([...selected])})`
      : Prisma.empty;
  const dateFilter = Prisma.sql`WHERE e.stamp BETWEEN ${
    range === "all" ? -8640000000000000 : dates.startDate.getTime()
  } AND ${dates.endDate.getTime()}`;
  const where = Prisma.sql`${dateFilter}
    ${purchaseGuard}
    ${actor ? Prisma.sql`AND e.actorId=${actor}` : Prisma.empty}
    ${drug ? Prisma.sql`AND e.drug=${drug}` : Prisma.empty}
    ${mode ? Prisma.sql`AND e.scheduled=${mode === "scheduled" ? 1 : 0}` : Prisma.empty}
    ${p.get("off") === "1" ? Prisma.sql`AND e.offSchedule=1` : Prisma.empty}
    ${p.get("photo") === "1" ? Prisma.sql`AND e.hasPhoto=1` : Prisma.empty}
    ${p.get("note") === "1" ? Prisma.sql`AND length(e.description)>0` : Prisma.empty}
    ${
      p.get("value") === "1"
        ? Prisma.sql`AND ((e.valueNum IS NOT NULL AND e.bowelGrade IS NULL AND e.laxativeGiven IS NULL) OR (e.kind='laxative' AND json_valid(e.vitalExtraData) AND json_extract(e.vitalExtraData,'$.amount') IS NOT NULL AND trim(CAST(json_extract(e.vitalExtraData,'$.amount') AS TEXT))<>'') OR e.systolic IS NOT NULL OR e.diastolic IS NOT NULL OR e.seconds IS NOT NULL OR length(trim(e.amount))>0)`
        : Prisma.empty
    }
    ${title ? Prisma.sql`AND coalesce(e.title,${labelCase})=${title}` : Prisma.empty}
    ${
      q
        ? Prisma.sql`AND instr(lower(coalesce(e.title,${labelCase}) || ' ' || e.description || ' ' || coalesce(e.medBoxNumber,'')),lower(${q}))>0`
        : Prisma.empty
    }`;
  // Counts ignore the selected categories only, so adding another category stays possible.
  const charts = [...selected].filter((k) => k === "blood_sugar" || k === "blood_pressure");
  type Reading = Pick<Raw, "id" | "stamp" | "kind" | "systolic" | "diastolic" | "valueNum">;
  const [groups, records, users, medications, options, points] = await prisma.$transaction([
    prisma.$queryRaw<{ kind: string; n: bigint }[]>`${events} SELECT e.kind,count(*) n FROM events e ${where} GROUP BY e.kind`,
    prisma.$queryRaw<Raw[]>`${events}
      SELECT e.id,CAST(e.stamp AS INTEGER) stamp,e.actor,e.kind,e.title,e.description,e.valueNum,
        e.systolic,e.diastolic,e.bowelGrade,e.laxativeGiven,e.seconds,e.status,e.side,e.amount,
        e.medBoxNumber,e.occurrenceTime,e.occurrenceKey,e.startedAt,e.offScheduleMinutes,
        e.mealTag,e.vitalExtraData,e.scheduleMealRelation,e.scheduleRulesJson,e.templateTitle,
        e.noteCategory,e.noteLegSide,
        e.hasPhoto,e.offSchedule,e.scheduled
      FROM events e ${where} ${categoryFilter}
      ORDER BY e.stamp DESC,e.id DESC LIMIT ${performancePageSize} OFFSET ${(page - 1) * performancePageSize}`,
    prisma.user.findMany({ select: { id: true, fullName: true }, orderBy: { fullName: "asc" } }),
    prisma.medication.findMany({
      select: { id: true, nameFa: true, dosage: true, boxNumber: true },
      orderBy: { nameFa: "asc" },
    }),
    prisma.$queryRaw<{ title: string }[]>`${events} SELECT DISTINCT coalesce(e.title,${labelCase}) title FROM base e ${dateFilter} ${purchaseGuard} ORDER BY 1`,
    prisma.$queryRaw<Reading[]>(
      charts.length
        ? Prisma.sql`${events}
      SELECT e.id,CAST(e.measuredAt AS INTEGER) stamp,e.kind,e.valueNum,e.systolic,e.diastolic
      FROM events e ${where} AND e.kind IN (${Prisma.join(charts)})
      AND e.measuredAt IS NOT NULL AND ((e.kind='blood_sugar' AND e.valueNum IS NOT NULL)
        OR (e.kind='blood_pressure' AND (e.systolic IS NOT NULL OR e.diastolic IS NOT NULL)))
      ORDER BY e.measuredAt,e.id`
        : Prisma.sql`SELECT 1 WHERE 0`
    ),
  ]);
  const counts: Record<string, number> = {};
  let total = 0;
  for (const group of groups) {
    if (!canViewPurchases && group.kind === "purchase") continue;
    const key = Object.hasOwn(activityLabels, group.kind) ? group.kind : "other";
    counts[key] = (counts[key] ?? 0) + Number(group.n);
    if (!selected.size || selected.has(key)) total += Number(group.n);
  }
  const readings = points.map((r) => ({
    id: r.id,
    kind: r.kind,
    at: Number(r.stamp),
    values:
      r.kind === "blood_sugar"
        ? [r.valueNum]
        : [r.systolic, r.diastolic].map((x) => (x == null ? null : Number(x))),
  }));
  return NextResponse.json(
    {
      canViewPurchases,
      readings,
      total,
      counts,
      titles: options.map((o) => o.title),
      medications,
      rows: records.map(present),
      users,
    } satisfies PerformanceData,
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
