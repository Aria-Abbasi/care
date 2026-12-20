import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { GET } from "../src/app/api/admin/performance/route";
import { PUT,POST } from "../src/app/api/admin/users/route";
import { performancePageSize, type PerformanceData } from "../src/lib/performance";

async function main(){
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests."));
  const makeUser=async(role:"ADMIN"|"NURSE"|"VIEWER")=>{
    const user=await prisma.user.create({data:{role,fullName:role,username:role,passwordHash:"unused"}});
    return {...user,token:await signToken({...user,role},user.updatedAt)};
  };
  const admin=await makeUser("ADMIN"), nurse=await makeUser("NURSE"), viewer=await makeUser("VIEWER");
  function req(query="",token=admin.token,q="",body?:object){
    return new NextRequest("http://localhost/api/admin/performance?"+query,{
      headers:{cookie:"care_token="+token,"x-activity-search":encodeURIComponent(q)},
      ...(body?{method:"PUT",body:JSON.stringify(body)}:{})
    });
  }
  for(const actor of [nurse,viewer]) assert.equal((await GET(req("",actor.token))).status,403);
  assert.equal((await GET(req("range=custom&from=2026-02-31&to=2026-03-05"))).status,400);
  assert.equal((await PUT(req("",admin.token,"",{id:admin.id,isActive:false}))).status,409);
  assert.equal((await PUT(req("",admin.token,"",{id:admin.id,role:"NURSE"}))).status,409);
  assert.equal((await POST(req("",admin.token,"",{username:"new",fullName:"User",password:"123"}))).status,400);
  const nurseId=nurse.id, at=new Date("2025-01-01T20:30:00Z");
  const task=await prisma.taskLog.create({data:{taskTitle:"فشار خون",nurseId,notes:"بعد از استراحت",completedAt:at}});
  await prisma.vitalLog.create({data:{nurseId,type:"blood_pressure",systolic:120,diastolic:80,extraData:JSON.stringify({taskLogId:task.id}),recordedAt:at}});
  await prisma.clinicalNote.create({data:{taskLogId:task.id,nurseId,category:"general",noteText:"بعد از استراحت"}});
  await prisma.taskLog.create({data:{taskTitle:"انجام نشده",nurseId,status:"SKIPPED"}});
  await prisma.vitalLog.create({data:{nurseId,type:"water_intake",valueNum:0,extraData:"legacy"}});
  await prisma.vitalLog.create({data:{nurseId,type:"blood_sugar",valueNum:122,extraData:JSON.stringify({notes:"ناشتا"})}});
  await prisma.clinicalNote.create({data:{nurseId,category:"general",noteText:"توضیح مستقل"}});
  await prisma.dvtSession.create({data:{finisherId:admin.id,startedAt:at,endedAt:new Date(at.getTime()+60000),durationSeconds:60,status:"COMPLETED"}});
  const read=async(query="range=all",q=""):Promise<PerformanceData>=>{
    const res=await GET(req(query,admin.token,q));assert.equal(res.status,200);return res.json();
  };
  const data=await read();
  assert.equal(data.total,5);
  assert.equal((await read("range=all&actor="+admin.id)).total,1);
  assert.equal((await read("range=all&kind=water_intake")).rows[0].value,"0 mL");
  assert.equal((await read("range=all&kind=blood_sugar","ناشتا")).rows[0].value,"122 mg/dL");
  const pair="&kind=blood_sugar&kind=blood_pressure";
  const combined=await read("range=all"+pair);
  assert.deepEqual(combined.rows.map(r=>r.kind).sort(),["blood_pressure","blood_sugar"]);
  assert.equal((await read("range=all"+pair+"&kind=blood_sugar")).total,2);
  assert.equal((await read("range=all"+pair+"&actor="+admin.id)).total,0);
  assert.equal((await read("range=custom&from=2025-01-02&to=2025-01-02"+pair+"&actor="+nurseId,"استراحت")).total,1);
  assert.equal((await GET(req("range=all"+pair+"&kind=invalid"))).status,400);
  assert.equal((await read("range=all&kind=")).total,data.total);
  const row=(await read("range=custom&from=2025-01-02&to=2025-01-02&kind=blood_pressure","استراحت")).rows[0];
  assert.equal(row.at,at.getTime());
  assert.equal(row.value,"120/80 mmHg");
  assert.equal(row.actor,"NURSE");
  assert.equal((await read("range=custom&from=2025-01-01&to=2025-01-01")).total,0);
  await prisma.taskLog.createMany({data:Array.from({length:performancePageSize},()=>({nurseId,taskTitle:"فعالیت"}))});
  const first=await read(), second=await read("range=all&page=2");
  assert.equal(first.total,performancePageSize+5);
  assert.equal(new Set([...first.rows,...second.rows].map(r=>r.id)).size,first.total);
  const mixed="range=all&kind=other&kind=blood_pressure";
  assert.equal((await read(mixed)).total,performancePageSize+1);
  assert.equal((await read(mixed+"&page=2")).rows.length,1);

  // Additional v2.4.0 integrity & edge-case checks
  // 1) Unlinked MedicationHistory RESTOCKED (admin/legacy purchase) appears once;
  //    nurse-linked RESTOCKED appears once; STOCK_ADJUSTED/RESTOCK_CANCELLED/negative excluded.
  const med = await prisma.medication.create({data:{nameFa:"داروی گزارش",dosage:"50mg",unit:"قرص",stockCount:20,isActive:true}});
  const adminBuy = await prisma.medicationHistory.create({data:{
    medicationId:med.id, medicationName:"داروی گزارش", actionType:"RESTOCKED",
    description:"خرید مدیر ۱۰ عدد", performedBy:"ADMIN", detailsJson:JSON.stringify({amount:10}),
  }});
  await prisma.medicationHistory.create({data:{
    medicationId:med.id, medicationName:"داروی گزارش", actionType:"STOCK_ADJUSTED",
    description:"اصلاح موجودی", performedBy:"ADMIN", detailsJson:JSON.stringify({amount:5}),
  }});
  await prisma.medicationHistory.create({data:{
    medicationId:med.id, medicationName:"داروی گزارش", actionType:"RESTOCK_CANCELLED",
    description:"لغو خرید", performedBy:"NURSE", detailsJson:JSON.stringify({amount:3}),
  }});
  await prisma.medicationHistory.create({data:{
    medicationId:med.id, medicationName:"داروی گزارش", actionType:"RESTOCKED",
    description:"تنظیم منفی قدیمی", performedBy:"ADMIN", detailsJson:JSON.stringify({amount:-2}),
  }});
  const nurseBuyHist = await prisma.medicationHistory.create({data:{
    medicationId:med.id, medicationName:"داروی گزارش", actionType:"RESTOCKED",
    description:"خرید پرستار ۶ عدد", performedBy:"NURSE", detailsJson:JSON.stringify({amount:6,source:"NURSE_PURCHASE_TASK"}),
  }});
  await prisma.taskLog.create({data:{
    taskTitle:"خرید داروی گزارش", nurseId, medicationId:med.id, stockDeducted:false, restockHistoryId:nurseBuyHist.id,
    notes:"خرید پرستار", status:"DONE",
  }});
  const purchases = await read("range=all&kind=purchase");
  assert.equal(purchases.total, 2, "Only valid nurse + admin RESTOCKED purchases appear (no dupes, no adjustments/cancelled/negative)");
  assert(purchases.rows.some(r=>r.id==="h:"+adminBuy.id && r.value==="10 عدد" && r.actor==="ADMIN"));
  assert(purchases.rows.some(r=>r.value==="6 عدد" && r.actor==="NURSE"));
  assert.equal((await read("range=all&kind=purchase&actor="+admin.id)).total, 1, "Unique fullName links unlinked purchase to admin actor");

  // 2) Medication completion never guesses historical dosage from current Medication/Prescription
  await prisma.taskLog.create({data:{taskTitle:"داروی گزارش",nurseId,medicationId:med.id,stockDeducted:true,status:"DONE"}});
  const medRows = await read("range=all&kind=medication");
  assert.equal(medRows.total, 1);
  assert.equal(medRows.rows[0].value, "", "Medication dose must never be guessed from current catalog");

  // 3) Dual VitalLog on DvtSession (d.vitalLogId = V1, extraData.taskLogId = t.id on V2) preserves V2
  const dvtVital1 = await prisma.vitalLog.create({data:{nurseId,type:"dvt_timer",valueNum:600,recordedAt:at}});
  const dvtTask = await prisma.taskLog.create({data:{taskTitle:"DVT دوم",nurseId,timerId:"tmr-dual",durationSeconds:600,status:"DONE",completedAt:at}});
  await prisma.dvtSession.create({data:{timerId:"tmr-dual",taskLogId:dvtTask.id,vitalLogId:dvtVital1.id,finisherId:nurseId,startedAt:new Date(at.getTime()-600000),endedAt:at,durationSeconds:600,status:"COMPLETED"}});
  await prisma.vitalLog.create({data:{nurseId,type:"blood_sugar",valueNum:98,extraData:JSON.stringify({taskLogId:dvtTask.id}),recordedAt:at}});
  assert.equal((await read("range=all&kind=blood_sugar")).total, 2, "Second vital linked to DVT task must not be dropped");

  // 4) SKIPPED task must not suppress a linked VitalLog or ClinicalNote
  const skipped = await prisma.taskLog.create({data:{taskTitle:"رد شده",nurseId,status:"SKIPPED",completedAt:at}});
  await prisma.vitalLog.create({data:{nurseId,type:"weight",valueNum:72,extraData:JSON.stringify({taskLogId:skipped.id}),recordedAt:at}});
  await prisma.clinicalNote.create({data:{nurseId,taskLogId:skipped.id,category:"general",noteText:"یادداشت مستقل کنار رد شده"}});
  assert.equal((await read("range=all&kind=weight")).total, 1);
  assert.equal((await read("range=all&kind=note","مستقل کنار")).total, 1);

  // 5) Label search matches standalone VitalLog rows whose raw SQL title is NULL
  assert.equal((await read("range=all&kind=blood_sugar","قند خون")).total, 2);

  // 6) Two unlinked records at the exact same timestamp remain separate
  const sameTs = new Date("2025-05-05T10:00:00Z");
  await prisma.vitalLog.create({data:{nurseId,type:"urine_output",valueNum:250,recordedAt:sameTs}});
  await prisma.vitalLog.create({data:{nurseId,type:"urine_output",valueNum:300,recordedAt:sameTs}});
  assert.equal((await read("range=all&kind=urine_output")).total, 2);

  // 7) High-volume query timing check (5000 TaskLogs + extra vitals)
  const bulk = Array.from({length:5000},(_,i)=>({nurseId,taskTitle:"فعالیت حجم بالا "+i,completedAt:new Date(at.getTime()-i*60000),status:"DONE"}));
  await prisma.taskLog.createMany({data:bulk});
  const t0 = performance.now();
  const big = await read("range=all");
  const elapsedMs = Math.round(performance.now()-t0);
  assert(big.total >= 5000 && big.rows.length === performancePageSize);
  assert(elapsedMs < 3000, `High-volume performance query too slow: ${elapsedMs}ms`);

  console.log(`Performance report, filters, role restrictions, linked records, purchases, Tehran dates, pagination and 5k-row query (${elapsedMs}ms) passed`);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
