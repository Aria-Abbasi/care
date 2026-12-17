import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { GET, PUT, DELETE } from "../src/app/api/admin/meal-slots/route";

async function run() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests."));
  const user = await prisma.user.create({data:{role:"ADMIN",username:"test",fullName:"مدیر",passwordHash:"test"}});
  const token=await signToken({...user,role:"ADMIN"},user.updatedAt);
  const request=(method:string, path="", body?:unknown)=>new NextRequest("http://localhost/api/admin/meal-slots"+path,{
    method,headers:{Authorization:"Bearer "+token},body:JSON.stringify(body)
  });
  const a=await prisma.mealTimeSlot.create({data:{name:"A",labelFa:"الف",defaultTime:"00:20"}});
  const b=await prisma.mealTimeSlot.create({data:{name:"B",labelFa:"ب",defaultTime:"12:15"}});
  const rulesJson=JSON.stringify({timingMode:"MEAL_RELATIVE",mealSlot:"A",relation:"BEFORE",offsetMinutes:30});
  for(const isActive of [true,false]) await prisma.schedule.create({
    data:{title:"test",category:"routine",itemType:"routine_task",targetTime:"23:50",rulesJson,isActive}
  });
  const all=()=>prisma.schedule.findMany();
  const slots=async()=> (await (await GET(request("GET"))).json()).slots;
  assert.equal((await slots()).find((s:any)=>s.id===a.id).dependencyCount,2);
  assert.equal((await DELETE(request("DELETE","?id="+a.id))).status,409);
  assert.equal((await PUT(request("PUT","",{id:a.id,isActive:false}))).status,409);
  assert.equal((await PUT(request("PUT","",{slots:[{...a,defaultTime:"13:30"},{...b,defaultTime:"25:15"}]}))).status,400);
  assert.equal((await all())[0].targetTime,"23:50");
  assert.equal((await slots()).find((s:any)=>s.id===a.id).defaultTime,"00:20");
  assert.equal((await DELETE(request("DELETE","?id="+a.id+"&replacementId="+b.id))).status,200);
  assert.deepEqual((await all()).map(r=>r.targetTime),["11:45","11:45"]);
  assert((await all()).every(r=>JSON.parse(r.rulesJson!).mealSlot==="B"));
  assert.equal((await DELETE(request("DELETE","?id="+b.id+"&detach=true"))).status,200);
  assert.deepEqual(await slots(),[]);
  assert.deepEqual((await all()).map(r=>r.rulesJson),[null,null]);
  assert.deepEqual((await all()).map(r=>r.targetTime),["11:45","11:45"]);
  console.log("Meal dependencies passed (13 assertions)");
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
