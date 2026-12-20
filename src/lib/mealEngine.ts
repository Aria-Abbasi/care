import type { MealTimeSlot, Prisma } from "@prisma/client";
import {
  normalizeDaysOfWeekKey, timingSignature, type TimingSignatureInput, SCHEDULE_WEEK_DAY_IDS, loadSelectedWeekDays,
  computeMealRelativeTargetTime, findMealSlot, MEAL_RELATION_DIRECTIONS,
  SCHEDULE_TIME_REGEX, type MealTimingRules, readMealTimingRules,
} from "./scheduleForm";

export class MealTimingError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

type Slot = Pick<MealTimeSlot, "name" | "labelFa" | "defaultTime" | "isActive">;
type Timing = { rulesJson?: string | null; targetTime?: string; daysOfWeek?: string | null; intervalUnit?: string | null; intervalValue?: number | null };

function parseRules(raw: string): MealTimingRules | null {
  let rules;
  try { rules = JSON.parse(raw); } catch { throw new MealTimingError("قواعد زمان‌بندی نامعتبر است."); }
  if (!rules || typeof rules !== "object" || Array.isArray(rules))
    throw new MealTimingError("قواعد زمان‌بندی باید یک شیء باشد.");
  if (!rules.timingMode || rules.timingMode === "FIXED") return null;
  if (rules.timingMode !== "MEAL_RELATIVE" || typeof rules.mealSlot !== "string" || !rules.mealSlot.trim())
    throw new MealTimingError("وعده غذایی معتبر را انتخاب کنید.");
  if (!MEAL_RELATION_DIRECTIONS.includes(rules.relation))
    throw new MealTimingError("رابطه با وعده غذایی نامعتبر است.");
  const offset = rules.offsetMinutes ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset >= 1440)
    throw new MealTimingError("فاصله از وعده باید بین صفر و ۱۴۳۹ دقیقه باشد.");
  return { ...rules, offsetMinutes: rules.relation === "WITH" ? 0 : offset };
}

// Always resolve against a real slot. Never substitute another meal for a missing one.
export function resolveMeal(raw: string | null | undefined, slots: Slot[]) {
  if (!raw) return null;
  const rules = parseRules(raw);
  if (!rules) return null;
  const slot = findMealSlot(rules.mealSlot, slots) as Slot | undefined;
  if (!slot?.isActive || !SCHEDULE_TIME_REGEX.test(slot.defaultTime))
    throw new MealTimingError("وعده انتخاب‌شده حذف یا غیرفعال شده است. وعده دیگری انتخاب کنید.");
  const { time, label } = computeMealRelativeTargetTime(
    slot.name, rules.relation, Math.floor(rules.offsetMinutes / 60), rules.offsetMinutes % 60, [slot]
  );
  return {
    targetTime: time,
    label,
    rulesJson: JSON.stringify({ ...rules, mealSlot: slot.name, label }),
  };
}

export function displayMeal(row: Timing, slots: Slot[]) {
  try { return resolveMeal(row.rulesJson, slots); }
  catch (err) {
    if (!(err instanceof MealTimingError)) throw err;
    return { targetTime: row.targetTime, rulesJson: row.rulesJson, label: "زمان ذخیره‌شده • نیازمند بررسی وعده" };
  }
}

export async function resolveScheduleTimings(tx: Prisma.TransactionClient, rows: Timing[], requireSingleMode = false) {
  const slots = rows.some(row => row.rulesJson) ? await tx.mealTimeSlot.findMany() : [];
  let mealCount = 0;
  for (const row of rows) {
    if (row.daysOfWeek != null) {
      const days = loadSelectedWeekDays(row.daysOfWeek);
      if (!days.length || days.some(day => !SCHEDULE_WEEK_DAY_IDS.includes(day)))
        throw new MealTimingError("روزهای هفته نامعتبر هستند.");
      row.daysOfWeek = normalizeDaysOfWeekKey(row.daysOfWeek);
    }
    const meal = resolveMeal(row.rulesJson, slots);
    if (!meal) continue;
    if ((row.intervalUnit || "DAYS") !== "DAYS" || (row.intervalValue ?? 1) !== 1)
      throw new MealTimingError("زمان‌بندی وعده‌محور فقط با فاصله روزانه مجاز است.");
    row.targetTime = meal.targetTime;
    row.rulesJson = meal.rulesJson;
    mealCount++;
  }
  if (requireSingleMode && mealCount && mealCount !== rows.length)
    throw new MealTimingError("برای همه نوبت‌های فعالیت یک نوع زمان‌بندی انتخاب کنید.");
}

type DatedTiming = TimingSignatureInput & {
  startDate?: Date | null;
  endDate?: Date | null;
  rulesJson?: string | null;
};

function sameTiming(a: DatedTiming, b: DatedTiming) {
  if (a.endDate && b.startDate && a.endDate < b.startDate) return false;
  if (b.endDate && a.startDate && b.endDate < a.startDate) return false;
  return timingSignature(a) === timingSignature(b);
}

export async function assertMedicationTimings(
  tx: Prisma.TransactionClient, medicationId: string, rows: DatedTiming[], excludeIds: string[] = [],
) {
  if (!rows.length) return;
  const existing = await tx.schedule.findMany({
    where: { medicationId, isActive: true, id: { notIn: excludeIds },
      OR: [{endDate: null}, {endDate: {gte: new Date()}}] },
  });
  for (const row of rows) {
    if (existing.some(peer => sameTiming(peer, row)))
      throw new MealTimingError("این زمان‌بندی برای دارو از قبل فعال است.", 409);
  }
}

export async function mealDependencies(tx: Prisma.TransactionClient) {
  const rows = await tx.schedule.findMany({
    where: { rulesJson: { not: null } },
    select: { id: true, title: true, isActive: true, targetTime: true, rulesJson: true, groupId: true },
  });
  const byName = new Map<string, typeof rows>();
  for (const row of rows) {
    let rules;
    try { rules = JSON.parse(row.rulesJson!); } catch { continue; }
    if (rules?.timingMode !== "MEAL_RELATIVE" || typeof rules.mealSlot !== "string") continue;
    const key = rules.mealSlot.trim().toLowerCase();
    const bucket = byName.get(key) || [];
    bucket.push(row);
    byName.set(key, bucket);
  }
  return byName;
}

// Recompute persisted times and labels together with the reference change.
// A detach freezes the time calculated from the last valid meal definition.
export async function syncMeal(
  tx: Prisma.TransactionClient, slot: Slot,
  action: "update" | "delete" | "detach" | Slot = "update",
  batch?: Set<string>
) {
  const rows = (await mealDependencies(tx)).get(slot.name.toLowerCase()) || [];
  if (!rows.length) return 0;
  if (action === "delete" || (action === "update" && !slot.isActive))
    throw new MealTimingError(`این وعده به ${rows.length} فعالیت متصل است. ابتدا وابستگی‌ها را تعیین تکلیف کنید.`, 409);
  if (action === "detach") {
    const groupIds = rows.flatMap(row => row.groupId ? [row.groupId] : []);
    const affectedIds = new Set(rows.map(row => row.id));
    const peers = await tx.schedule.findMany({
      where: { groupId: { in: groupIds }, rulesJson: { not: null } },
      select: { id: true, rulesJson: true },
    });
    if (peers.some(row => !affectedIds.has(row.id) && !!readMealTimingRules(row.rulesJson)))
      throw new MealTimingError("این فعالیت نوبت‌های وابسته به وعده‌های دیگر دارد؛ ابتدا نوع زمان‌بندی کل فعالیت را در فرم ویرایش به ساعت ثابت تبدیل کنید.", 409);
  }
  const destination = typeof action === "object" ? action : slot;
  for (const row of rows) {
    const raw = JSON.stringify({ ...JSON.parse(row.rulesJson!), mealSlot: destination.name });
    const meal = resolveMeal(raw, [{ ...destination, isActive: true }])!;
    await tx.schedule.update({
      where: { id: row.id },
      data: { targetTime: meal.targetTime, rulesJson: action === "detach" ? null : meal.rulesJson },
    });
  }
  const changed = batch ?? new Set<string>();
  for (const row of rows) changed.add(row.id);
  if (!batch) await assertMealChanges(tx, changed);
  return rows.length;
}

// Check the resulting state once per transaction so swapping two meals
// does not create a false conflict halfway through a bulk edit.
export async function assertMealChanges(tx: Prisma.TransactionClient, changed: Set<string>) {
  if (!changed.size) return;
  const active = await tx.schedule.findMany({
    where: { isActive: true, OR: [{endDate: null}, {endDate: {gte: new Date()}}] },
  });
  for (const row of active) {
    if (!changed.has(row.id)) continue;
    if (active.some(peer => peer.id !== row.id &&
        ((row.groupId && peer.groupId === row.groupId) ||
         (row.medicationId && row.medicationId === peer.medicationId)) &&
        sameTiming(row, peer)))
      throw new MealTimingError("این تغییر باعث تکرار نوبت در برنامه می‌شود. ابتدا زمان‌بندی فعالیت را بررسی کنید.", 409);
  }
}
