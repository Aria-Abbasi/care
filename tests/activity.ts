import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { POST } from "../src/app/api/admin/medications/activity/route";
import { GET as timeline } from "../src/app/api/nurse/timeline/route";
import { PUT } from "../src/app/api/admin/meal-slots/route";
import { POST as complete } from "../src/app/api/nurse/tasks/complete/route";

async function run() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests."));
  const user = await prisma.user.create({data: {role: "ADMIN", fullName: "مدیر", username: "test", passwordHash: "test"}});
  const token = await signToken({...user, role:"ADMIN"}, user.updatedAt);
  const request = (body?: unknown, method = "POST") => new NextRequest("http://localhost/api", {
    method, headers: {Authorization: "Bearer " + token}, body: JSON.stringify(body),
  });
  const med = await prisma.medication.create({data:{nameFa: "آزمایشی", stockCount: 10}});
  const slot = await prisma.mealTimeSlot.create({data:{name:"LUNCH", labelFa:"ناهار", defaultTime:"13:00"}});
  const fixed = {startDate: new Date(Date.now() - 86400000).toISOString(), targetTime:"08:00", intervalUnit:"DAYS", intervalValue:1, daysOfWeek:"ALL"};
  const after = {...fixed, targetTime:"14:00", rulesJson:JSON.stringify({
    timingMode:"MEAL_RELATIVE", mealSlot:"LUNCH", relation:"AFTER", offsetMinutes:30,
  })};
  const create = (blocks: unknown[]) => POST(request({medicationId:med.id, blocks}));
  assert.equal((await create([fixed,after])).status,400);
  assert.equal(await prisma.prescription.count(),0);
  assert.equal((await create([after,{...after,targetTime:"12:00"}])).status,400);
  assert.equal((await create([after])).status,200);
  const schedule = await prisma.schedule.findFirstOrThrow();
  assert.equal(schedule.targetTime,"13:30");
  const done = await complete(request({scheduleId:schedule.id,taskTitle:schedule.title,occurrenceTime:"13:30"}));
  assert.equal(done.status,200);
  const update = await PUT(request({slots:[{...slot,defaultTime:"14:20"}]},"PUT"));
  assert.equal(update.status,200);
  const items = (await (await timeline(request(undefined,"GET"))).json()).schedules;
  assert.equal(items.length,1);
  assert.equal(items[0].targetTime,"14:50");
  assert.equal(items[0].isCompleted,true);
  assert.equal((await prisma.taskLog.findFirstOrThrow()).occurrenceTime,"13:30");
  assert.equal((await prisma.medication.findFirstOrThrow()).stockCount,9);
  console.log("Medication activity and timeline passed (12 assertions)");
}
run().catch(e => { console.error(e); process.exitCode=1; }).finally(()=>prisma.$disconnect());
