import { POST as stop } from "../src/app/api/admin/medications/stop/route";
import { DELETE as discard, GET as current } from "../src/app/api/admin/medications/activity/route";
import { PATCH as toggle, DELETE as remove } from "../src/app/api/admin/schedules/route";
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
  assert.equal(items[0].targetTime,"13:30");
  assert.equal(items[0].isCompleted,true);
  assert.equal((await prisma.taskLog.findFirstOrThrow()).occurrenceTime,"13:30");
  assert.equal((await prisma.medication.findFirstOrThrow()).stockCount,9);
  const list=async()=> (await (await current(request(undefined,"GET"))).json()).prescriptions;
  const history=await prisma.taskLog.findMany();
  assert.equal((await create([fixed])).status,200);
  const latest=(await list())[0];
  assert.equal((await list()).length,1);
  assert.notEqual(latest.id,schedule.prescriptionId);
  const setActive=(id:string,isActive:boolean)=>toggle(request({id,isActive},"PATCH"));
  assert.equal((await setActive(latest.schedules[0].id,false)).status,200);
  assert.equal((await list())[0].isActive,false);
  assert.equal((await setActive(schedule.id,true)).status,409);
  const del=new NextRequest("http://localhost/api?id="+latest.schedules[0].id,{method:"DELETE",headers:{Authorization:"Bearer "+token}});
  assert.equal((await remove(del)).status,200);
  assert.deepEqual(await list(),[]);
  assert.equal((await setActive(latest.schedules[0].id,true)).status,409);
  assert.equal(await prisma.prescription.count(),2);
  assert.equal((await create([fixed])).status,200);
  assert.notEqual((await list())[0].id,latest.id);
  assert.deepEqual(await prisma.taskLog.findMany(),history);
  assert.equal((await prisma.schedule.findUniqueOrThrow({where:{id:schedule.id}})).prescriptionId,schedule.prescriptionId);
  const newest=(await list())[0];
  const discardVersion=(id:string)=>discard(new NextRequest("http://localhost/api?id="+id,{method:"DELETE",headers:{Authorization:"Bearer "+token}}));
  assert.equal((await discardVersion(latest.id)).status,409);
  assert.equal((await discardVersion(newest.id)).status,200);
  assert.deepEqual(await list(),[]);
  await Promise.all([create([fixed]),create([after])]);
  assert.equal((await list()).length,1);
  assert.equal(await prisma.prescription.count({where:{isActive:true}}),1);
  assert.deepEqual(await prisma.taskLog.findMany(),history);
  const beforeRace=(await list())[0];
  const events=await prisma.medicationHistory.findMany({orderBy:{id:"asc"}});
  const outcomes=await Promise.all([
    create([fixed]), discardVersion(beforeRace.id),
    stop(request({id:med.id,doctorName:"آزمایش"}))
  ]);
  assert(outcomes.every(result=>[200,400,409].includes(result.status)));
  assert.equal((await prisma.medication.findUniqueOrThrow({where:{id:med.id}})).isActive,false);
  assert.equal(await prisma.schedule.count({where:{isActive:true}}),0);
  assert.equal(await prisma.prescription.count({where:{isActive:true}}),0);
  assert((await list()).length<=1);
  assert.deepEqual(await prisma.medicationHistory.findMany({
    where:{id:{in:events.map(e=>e.id)}},orderBy:{id:"asc"}
  }),events);
  assert.deepEqual(await prisma.taskLog.findMany(),history);
  console.log("Medication activity, concurrent changes, timeline and version integrity passed");
}
run().catch(e => { console.error(e); process.exitCode=1; }).finally(()=>prisma.$disconnect());
