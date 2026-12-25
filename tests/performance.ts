import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { POST as complete } from "../src/app/api/nurse/tasks/complete/route";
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
  function req(query="",token=admin.token,q="",body?:object,title=""){
    return new NextRequest("http://localhost/api/admin/performance?"+query,{
      headers:{"x-activity-title":encodeURIComponent(title),cookie:"care_token="+token,"x-activity-search":encodeURIComponent(q)},
      ...(body?{method:"PUT",body:JSON.stringify(body)}:{})
    });
  }
  assert.equal((await GET(req("", viewer.token))).status, 403);
  assert.equal((await GET(req("", nurse.token))).status, 200);
  assert.equal((await GET(req("kind=purchase", nurse.token))).status, 403);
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
  assert.equal((await read("range=all&kind=water_intake")).rows[0].value,"0 میلی‌لیتر");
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

  // Clinical categories come from the saved source even if titles are misleading.
  const meal=await prisma.schedule.create({data:{category:"meal",title:"ثبت نیجه غدا",targetTime:"08:00",itemType:"routine_task"}});
  const care=await prisma.adhocSuggestion.create({data:{category:"routine",title:"مراقبت"}});
  const food=await prisma.taskLog.create({data:{nurseId,scheduleId:meal.id,taskTitle:meal.title}});
  await prisma.clinicalNote.create({data:{taskLogId:food.id,nurseId,category:"meal",noteText:"کامل"}});
  await prisma.taskLog.create({data:{nurseId,templateId:care.id,taskTitle:"غذا"}});
  const filtered=await read("range=all&kind=food_log&mode=scheduled&note=1","کامل");
  assert.equal(filtered.total,1);
  assert.equal(filtered.rows[0].title,"ثبت نتیجه غذا");
  assert.equal(filtered.rows[0].note,"کامل");
  assert.equal(filtered.counts.food_log,1);
  const exact=await GET(req("range=all",admin.token,"",undefined,"ثبت نتیجه غذا"));
  assert.equal((await exact.json()).total,1);
  const routine=await read("range=all&kind=routine");
  assert.equal(routine.total,1);
  assert.equal(routine.counts.food_log,1);
  assert.equal((await read("range=all&mode=adhoc&kind=food_log")).total,0);
  assert.equal((await read("range=all&value=1&kind=water_intake")).total,1);
  assert.equal((await read("range=all&drug="+med.id)).total,3);
  await prisma.taskLog.create({data:{nurseId,taskTitle:"تأخیر",isOffSchedule:true,scheduleId:meal.id}});
  assert.equal((await read("range=all&off=1")).total,1);
  const pic=await prisma.clinicalNote.create({data:{nurseId,taskLogId:dvtTask.id,category:"dvt_leg",photoUrl:"/test",noteText:"شرح تصویر"}});
  const photos=await read("range=all&photo=1&kind=dvt_timer");
  assert.equal(photos.total,1);
  assert.equal(photos.rows[0].hasPhoto,true);
  assert.equal(photos.rows[0].note,"شرح تصویر");
  await prisma.clinicalNote.update({where:{id:pic.id},data:{deletedAt:new Date()}});
  assert.equal((await read("range=all&photo=1")).total,0);

  const mealTemplate=await prisma.adhocSuggestion.create({data:{title:"نتیجه غذا",category:"meal",requiresNote:true}});
  const submitMeal=(notes:string,key:string,token=nurse.token)=>complete(new NextRequest("http://localhost/api/nurse/tasks/complete",{
    method:"POST", headers:{cookie:"care_token="+token},
    body:JSON.stringify({isAdHoc:true,category:"meal",templateId:mealTemplate.id,taskTitle:mealTemplate.title,mealRequest:key,notes})
  }));
  const key=crypto.randomUUID();
  assert.equal((await submitMeal("ناهار","-".repeat(36))).status,400,"Malformed non-UUID mealRequest must be rejected");
  assert.equal((await submitMeal("ناهار",key)).status,200);
  assert.equal((await submitMeal("ناهار",key.toUpperCase())).status,200,"Case-insensitive UUID retry must be idempotent");
  assert.equal((await submitMeal("تغییر",key)).status,409);
  const one=await read("range=all&mode=adhoc&kind=food_log");
  assert.equal(one.total,1);
  assert.equal(one.rows[0].note,"ناهار");
  const raceKey=crypto.randomUUID();
  const raceRes=await Promise.all([submitMeal("شام",raceKey),submitMeal("شام",raceKey)]);
  assert.deepEqual(raceRes.map(r=>r.status),[200,200],"Simultaneous identical meal retries must both succeed without duplicating");
  const raceConflictKey=crypto.randomUUID();
  const raceConflict=await Promise.all([submitMeal("صبحانه الف",raceConflictKey),submitMeal("صبحانه ب",raceConflictKey)]);
  assert.deepEqual(raceConflict.map(r=>r.status).sort(),[200,409],"Simultaneous conflicting mealRequest must reject the second");
  assert.equal((await submitMeal("ناهار",key,admin.token)).status,200,"Different user with same mealRequest UUID creates separate entry");
  assert.equal((await submitMeal("ناهار",crypto.randomUUID())).status,200);
  assert.equal((await read("range=all&mode=adhoc&kind=food_log")).total,5);
  assert.equal((await read("range=all&kind=note","ناهار")).total,0);

  // Undo compatibility: deleting a meal log frees its occurrenceKey for resubmission.
  const undoKey=crypto.randomUUID();
  const firstUndo=await (await submitMeal("میان‌وعده",undoKey)).json();
  await prisma.clinicalNote.deleteMany({where:{taskLogId:firstUndo.log.id}});
  await prisma.taskLog.delete({where:{id:firstUndo.log.id}});
  assert.equal((await submitMeal("میان‌وعده",undoKey)).status,200,"Resubmission after undo must succeed");

  // Regression: auto-generated vital summaries and note placeholders must not count as human notes.
  const legacySugar=await prisma.taskLog.create({data:{nurseId,taskTitle:"قند قدیمی",notes:"قند خون: 110 mg/dL (fasting)"}});
  await prisma.vitalLog.create({data:{nurseId,type:"blood_sugar",valueNum:110,mealTag:"fasting",extraData:JSON.stringify({taskLogId:legacySugar.id})}});
  const legacySugarWithNote=await prisma.taskLog.create({data:{nurseId,taskTitle:"قند با توضیح",notes:"قند خون: 145 mg/dL (2h_lunch) - قبل از پیاده‌روی"}});
  await prisma.vitalLog.create({data:{nurseId,type:"blood_sugar",valueNum:145,mealTag:"2h_lunch",extraData:JSON.stringify({taskLogId:legacySugarWithNote.id})}});
  const placeholderNote=await prisma.taskLog.create({data:{nurseId,taskTitle:"یادداشت خالی",notes:"یادداشت بالینی"}});
  await prisma.clinicalNote.create({data:{nurseId,taskLogId:placeholderNote.id,category:"general",noteText:"یادداشت بالینی"}});
  const autoNotesSugar=await read("range=all&kind=blood_sugar&note=1");
  assert.equal(autoNotesSugar.total,2,"Only genuine human notes on blood_sugar should match note=1");
  assert(autoNotesSugar.rows.some(r=>r.note==="قبل از پیاده‌روی"));
  assert.equal((await read("range=all&note=1","یادداشت خالی")).total,0,"Placeholder 'یادداشت بالینی' must not count as human note");

  // Regression: legacy photo linked only via TaskLog.timerId (no DvtSession) still matches photo=1.
  const orphanTimerTask=await prisma.taskLog.create({data:{nurseId,taskTitle:"DVT قدیمی",timerId:"tmr-orphan-photo",status:"DONE"}});
  await prisma.clinicalNote.create({data:{nurseId,timerId:"tmr-orphan-photo",category:"dvt_leg",photoUrl:"/orphan",noteText:"ثبت تصویر"}});
  const orphanPhotos=await read("range=all&photo=1&kind=dvt_timer");
  assert.equal(orphanPhotos.total,1,"Photo linked via TaskLog.timerId without DvtSession must appear");
  assert.equal(orphanPhotos.rows[0].note,"","Default 'ثبت تصویر' must not count as human note");
  assert.equal((await read("range=all&photo=1&note=1&kind=dvt_timer")).total,0);
  await prisma.taskLog.delete({where:{id:orphanTimerTask.id}});

  // 7) High-volume query timing check (5000 TaskLogs + extra vitals)
  const bulk = Array.from({length:5000},(_,i)=>({nurseId,taskTitle:"فعالیت حجم بالا "+i,completedAt:new Date(at.getTime()-i*60000),status:"DONE"}));
  await prisma.taskLog.createMany({data:bulk});
  const t0 = performance.now();
  const big = await read("range=all");
  const elapsedMs = Math.round(performance.now()-t0);
  assert(big.total >= 5000 && big.rows.length === performancePageSize);
  assert(elapsedMs < 3000, `High-volume performance query too slow: ${elapsedMs}ms`);

  await prisma.vitalLog.create({data:{nurseId,type:"blood_sugar",valueNum:0,recordedAt:new Date("2024-01-01T21:00:00Z")}});
  const points=(await read("range=all"+pair)).readings;
  assert.deepEqual(points[0].values,[0]);
  assert(points.every((r,i)=>!i||r.at>=points[i-1].at));
  assert(points.some(r=>r.kind==="blood_pressure"&&r.values.join("/")==="120/80"));
  for (const category of ["بهداشتی","medical_care"]) {
    const a=await prisma.adhocSuggestion.create({data:{category,title:"same-"+category}});
    await prisma.taskLog.create({data:{nurseId,templateId:a.id,taskTitle:"same"}});
  }
  const categories=await read("range=all&kind=medical_care&kind=hygiene_care");
  assert.deepEqual(categories.rows.map(r=>r.kind).sort(),["hygiene_care","medical_care"]);
  console.log(`Performance report, filters, role restrictions, linked records, purchases, Tehran dates, pagination and 5k-row query (${elapsedMs}ms) passed`);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
