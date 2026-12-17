import assert from "node:assert/strict";
import {
  activitySummary, changeActivityMode, computeMealRelativeTargetTime, createTimingBlock,
  resolveMealSlotName, timingBlockToPayload, timingBlockFromSchedule,
} from "../src/lib/scheduleForm";

const slots = [
  { name: "BREAKFAST", labelFa: "صبحانه", defaultTime: "07:00" },
  { name: "LUNCH", labelFa: "ناهار", defaultTime: "13:15" },
];
const defaults = { startDate: "2026-12-18" };
const originals = [
  createTimingBlock({ ...defaults, id: "1", repeatMode: "ONCE", targetTime: "11:00" }),
  createTimingBlock({ ...defaults, id: "2", selectedDays: ["شنبه"], targetTime: "14:20" }),
];
const meals = changeActivityMode(originals, "MEAL_RELATIVE", slots);
assert.deepEqual(meals.map(row => row.targetTime), ["08:00", "14:15"]);
assert.deepEqual(originals.map(row => row.targetTime), ["11:00", "14:20"]);
assert.ok(meals.every(row => row.timingMode === "MEAL_RELATIVE"));
assert.deepEqual(meals.map(row => row.id), ["1", "2"]);
const summary = activitySummary(meals, slots);
assert.equal(summary.length, 2);
assert.match(summary[0], /هر روز.*صبحانه.*۰۸:۰۰/);
assert.match(summary[1], /شنبه.*ناهار.*۱۴:۱۵/);
assert.match(activitySummary(originals, slots)[0], /یک‌باره.*۱۱:۰۰/);
const updated = [slots[0], { ...slots[1], defaultTime: "13:30" }];
const fixed = changeActivityMode(meals, "FIXED", updated);
assert.equal(fixed[1].targetTime, "14:30");
assert.equal(timingBlockToPayload(fixed[1], slots).rulesJson, null);
assert.equal(resolveMealSlotName("lunch", slots), "LUNCH");
assert.equal(resolveMealSlotName("deleted", slots), "deleted");
assert.match(activitySummary(meals, [slots[1]])[0], /در دسترس نیست/);
assert.equal(computeMealRelativeTargetTime("missing", "AFTER", 1, 0, slots).time, "");
assert.equal(computeMealRelativeTargetTime("LUNCH", "BEFORE", 14, 15, slots).time, "23:00");
const same = timingBlockToPayload({ ...meals[0], mealOffsetRelation: "WITH" }, slots);
assert.equal(same.targetTime, "07:00");
assert.equal(JSON.parse(same.rulesJson!).offsetMinutes, 0);
const mixed = [same, timingBlockToPayload(originals[1], slots)].map(timingBlockFromSchedule);
assert.deepEqual(mixed.map(row => row.timingMode), ["MEAL_RELATIVE", "FIXED"]);
assert.match(activitySummary([{ ...originals[0], endDate: "2026-12-17" }], slots)[0], /تاریخ/);
console.log("Schedule forms passed (19 assertions)");
