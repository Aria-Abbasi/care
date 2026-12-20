import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/session";
import { POST as complete } from "../src/app/api/nurse/tasks/complete/route";
import { POST as saveNote } from "../src/app/api/nurse/notes/route";
import { timerNote } from "../src/lib/vitalNotes";
import { POST } from "../src/app/api/nurse/vitals/route";
import { PUT } from "../src/app/api/nurse/tasks/edit-log/route";
import { POST as undo } from "../src/app/api/nurse/tasks/undo/route";
import { POST as purchase } from "../src/app/api/nurse/medications/restock/route";
import { GET } from "../src/app/api/nurse/timeline/route";
import { GET as analytics } from "../src/app/api/admin/analytics/route";

async function run() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/care-tests.") && realpathSync(url.slice(5)).startsWith("/tmp/care-tests."));
  const user = await prisma.user.create({data:{
    username:crypto.randomUUID(), fullName:"پرستار آزمایشی", role:"NURSE", passwordHash:"unused",
  }});
  const token = await signToken({...user, role:"NURSE"},user.updatedAt);
  const req = (method:string, body?:object) => new NextRequest("http://localhost/api/test",{
    method, headers:{cookie:"care_token="+token,"content-type":"application/json"},body:JSON.stringify(body),
  });
  async function card(id:string) {
    const response = await GET(req("GET"));
    assert.equal(response.status,200);
    const item = (await response.json()).schedules.find((s:{taskLogId:string})=>s.taskLogId===id);
    assert(item);
    return item;
  }
  const schedule = await prisma.schedule.create({data:{
    category:"vital",itemType:"routine_task",title:"داروی ملین",targetTime:"08:15",vitalType:"laxative",
  }});
  const noteRequest = (done:boolean) => {
    const fd = new FormData();
    fd.set("category", "general");
    fd.set("scheduleId", schedule.id);
    fd.set("noteText","فقط توضیح");
    if (done) fd.set("markDone","1");
    return new NextRequest("http://localhost/api/test", {method:"POST",headers:{cookie:"care_token="+token},body:fd});
  };
  assert.equal((await saveNote(noteRequest(false))).status,200);
  assert.equal((await saveNote(noteRequest(true))).status,409);
  assert.equal((await complete(req("POST",{scheduleId:schedule.id,taskTitle:schedule.title}))).status,409);
  assert.equal((await POST(req("POST",{scheduleId:schedule.id,type:"water_intake",valueNum:50}))).status,409);
  assert.equal(await prisma.taskLog.count({where:{scheduleId:schedule.id}}),0);
  for (const valueNum of [false, true, [], "  ", "0x10"]) {
    assert.equal((await POST(req("POST",{type:"water_intake",valueNum}))).status,400);
  }
  assert.equal(timerNote("مراقبت DVT: ۱۰ دقیقه بالا بردن پای راست - فشار خون: متن پرستار"), "فشار خون: متن پرستار");
  const routine = await complete(req("POST",{taskTitle:"آبرسانی پوست",notes:"اصل یادداشت"}));
  const routineId = (await routine.json()).log.id;
  assert.equal((await card(routineId)).vitalType,null);
  for (const notes of ["فشار خون: توضیح پرستار - ادامه", ""]) {
    assert.equal((await PUT(req("PUT",{taskLogId:routineId,notes}))).status,200);
    const linkedNote = await prisma.clinicalNote.findFirstOrThrow({where:{taskLogId:routineId}});
    assert.equal(linkedNote.noteText, "گزارش تسک: آبرسانی پوست" + (notes ? " - توضیحات: " + notes : ""));
  }
  const cancel = (taskLogId:string) => undo(req("POST",{taskLogId}));
  for (const [body,label] of [
    [{type:"laxative",laxativeGiven:"ملین نمونه",scheduleId:schedule.id,occurrenceTime:"08:15"},"ملین نمونه"],
    [{type:"bowel_movement",bowelGrade:"2_plus"},"۲ مثبت"],
    [{type:"laxative"},"نام ثبت نشده"],
  ] as const) {
    const note = "توضیح اصلی - بخش دوم\nمتن";
    const res = await POST(req("POST",{...body,extraData:{notes:note}}));
    assert.equal(res.status,200);
    const {taskLog,vital} = await res.json();
    assert(taskLog.notes.includes(note));
    const id = taskLog.id;
    assert((await card(id)).notes.includes(label));
    // Simulate the old writer which omitted the note from the completion.
    await prisma.taskLog.update({where:{id}, data:{notes:body.type==="laxative"?"مصرف ملین: ملین":"کارکرد روده: 2_plus"}});
    assert.equal((await card(id)).digestiveNote,note);
    for(const notes of ["مصرف ملین: توضیح جدید - متن",""]) {
      assert.equal((await PUT(req("PUT",{taskLogId:id,notes}))).status,200);
      const current = await card(id);
      assert.equal(current.digestiveNote,notes);
      assert(current.notes.includes(label) && !current.notes.includes(note));
      const saved = await prisma.vitalLog.findUniqueOrThrow({where:{id:vital.id}});
      assert.equal(saved.valueText,current.notes);
      assert.equal(JSON.parse(saved.extraData!).taskLogId,id);
      assert.equal(JSON.parse(saved.extraData!).notes??"",notes);
    }
    assert.equal((await cancel(id)).status,200);
    assert.equal(await prisma.vitalLog.findUnique({where:{id:vital.id}}),null);
    assert.equal(await prisma.taskLog.findUnique({where:{id}}),null);
  }
  for (const [body, expected] of [
    [{type:"urine_output", valueNum:210, extraData:{color:"کدر"},valueText:"تخلیه ادرار 210 سی سی - کدر"},"کدر"],
    [{type:"blood_sugar",valueNum:100,mealTag:"fasting"},"fasting"],
    [{type:"weight",valueNum:70},"70 kg"],
  ] as const) {
    const {taskLog} = await (await POST(req("POST",body))).json();
    assert.equal((await PUT(req("PUT",{taskLogId:taskLog.id,notes:"یادداشت جدید"}))).status,200);
    const item = await card(taskLog.id);
    assert(item.notes.includes(expected) && item.notes.includes("یادداشت جدید"));
  }
  const admin = await prisma.user.create({data:{ username:crypto.randomUUID(), fullName:"مدیر آزمایشی", role:"ADMIN", passwordHash:"unused" }});
  const adminToken = await signToken({...admin,role:"ADMIN"},admin.updatedAt);
  const description = "توضیح طولانی - متن دوم\nخط بعدی";
  for (const body of [
    {type:"water_intake",valueNum:0,extraData:{notes:description}},
    {type:"blood_pressure",systolic:120,diastolic:80,extraData:{notes:description}},
    {type:"blood_sugar",valueNum:120,valueText:description},
    {type:"urine_output",valueNum:100,extraData:{color:"روشن",notes:description}},
    {type:"food_log",extraData:{notes:description}},
  ]) {
    const response = await POST(req("POST",body));
    assert.equal(response.status,200);
    const {taskLog} = await response.json();
    const item = await card(taskLog.id);
    assert.equal(item.vitalNote,description);
    assert.equal(item.notes.split(description).length,2);
    assert.equal(item.measurement.valueNum,"valueNum" in body ? body.valueNum : null);
    const data = await (await analytics(new NextRequest("http://localhost/api/admin/analytics?range=today&report=1",{headers:{cookie:"care_token="+adminToken}}))).json();
    assert(data.activityLogs.some((log:{id:string;notes:string})=>log.id===taskLog.id && log.notes.includes(description)));
    assert.equal((await PUT(req("PUT",{taskLogId:taskLog.id,notes:""}))).status,200);
    assert.equal((await card(taskLog.id)).vitalNote,"");
    assert.equal((await cancel(taskLog.id)).status,200);
    const after = await (await analytics(new NextRequest("http://localhost/api/admin/analytics?range=today&report=1",{headers:{cookie:"care_token="+adminToken}}))).json();
    assert(!after.activityLogs.some((log:{id:string})=>log.id===taskLog.id));
  }
  const timerId = crypto.randomUUID();
  const task = await prisma.taskLog.create({data:{nurseId:user.id,taskTitle:"DVT",timerId, recoveryReason:"بازبینی"}});
  const photo = await prisma.clinicalNote.create({data:{category:"dvt_leg",timerId,nurseId:user.id,
    taskLogId:task.id,noteText:"تصویر پای چپ پیش از شروع مراقبت DVT\nشرح عکس",photoUrl:"/api/photos/test.jpg"}});
  assert.equal((await card(task.id)).startPhotoNote,"شرح عکس");
  assert.equal((await card(task.id)).recoveryReason,"بازبینی");
  await prisma.clinicalNote.update({where:{id:photo.id},data:{deletedAt:new Date()}});
  assert.equal((await card(task.id)).startPhotoNote,null);
  await prisma.clinicalNote.update({where:{id:photo.id},data:{deletedAt:null}});
  assert.equal((await cancel(task.id)).status,200);
  assert.equal((await prisma.clinicalNote.findUniqueOrThrow({where:{id:photo.id}})).taskLogId,null);

  const medication = await prisma.medication.create({data:{nameFa:"آزمایش خرید",stockCount:3}});
  const medicationId = medication.id;
  const stock = async () => (await prisma.medication.findUniqueOrThrow({where:{id:medicationId}})).stockCount;
  const buy = async () => (await (await purchase(req("POST",{medicationId,amount:12}))).json()).taskLog;
  const tpl = await prisma.adhocSuggestion.create({data:{title:"داروی نمونه",category:"medication",medicationId}});
  for (const id of [undefined,"wrong"]) {
    assert.equal((await complete(req("POST",{taskTitle:tpl.title,templateId:tpl.id,medicationId:id}))).status,409);
    assert.equal(await stock(),3);
  }
  const bought = await buy();
  assert.equal(await stock(),15);
  assert.equal((await card(bought.id)).isRestock,true);
  assert.equal((await PUT(req("PUT",{taskLogId:bought.id,notes:"توضیح خرید اصلاح شد"}))).status,200);
  assert.equal((await cancel(bought.id)).status,200);
  assert.equal(await stock(),3);
  const history = await prisma.medicationHistory.findUniqueOrThrow({where:{id:bought.restockHistoryId}});
  assert.equal(history.actionType,"RESTOCK_CANCELLED");
  assert.equal(JSON.parse(history.detailsJson!).amount,12);
  assert.equal((await cancel(bought.id)).status,404);
  assert.equal(await stock(),3);
  const second = await buy();
  await prisma.medication.update({where:{id:medicationId},data:{stockCount:4}});
  assert.equal((await cancel(second.id)).status,409);
  assert.equal(await stock(),4);
  assert(await prisma.taskLog.findUnique({where:{id:second.id}}));
  const old = await prisma.taskLog.create({data:{nurseId:user.id,medicationId,taskTitle:"خرید داروی قدیمی"}});
  assert.equal((await cancel(old.id)).status,409);
  assert.equal(await stock(),4);
  console.log("Edited vital undo, purchase reversal, repeated request and insufficient stock checks passed");
  console.log("Nurse completion notes, legacy links, edit/clear and DVT photo checks passed");
}
run().finally(()=>prisma.$disconnect());
