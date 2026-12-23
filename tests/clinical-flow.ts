import assert from "node:assert/strict";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { POST as upload } from "../src/app/api/nurse/notes/route";
import { GET as view } from "../src/app/api/photos/[filename]/route";
import { POST as timer } from "../src/app/api/nurse/dvt-timer/route";
import { DELETE as remove } from "../src/app/api/admin/clinical-photos/route";
import { GET as timeline } from "../src/app/api/nurse/timeline/route";

async function run() {
  assert(process.env.CARE_UPLOAD_DIR?.startsWith("/tmp/care-tests.") && process.env.DATABASE_URL?.startsWith("file:/tmp/care-tests."));
  async function account(role:"ADMIN"|"VIEWER") {
    const user = await prisma.user.create({data:{role,username:role,fullName:role,passwordHash:"test"}});
    return {user,token:await signToken({...user,role},user.updatedAt)};
  }
  const admin=await account("ADMIN"), viewer=await account("VIEWER");
  function req(token:string, body?:unknown, method="POST") {
    return new NextRequest("http://localhost/api", {method,headers:{Authorization:"Bearer "+token},
      body:body instanceof FormData?body:JSON.stringify(body)});
  }
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:"blue"}}).png().toBuffer();
  const photo=new FormData();
  photo.append("legSide","left");
  photo.append("dvtStart","1");
  photo.append("category","dvt_leg");
  photo.append("photo",new Blob([new Uint8Array(bytes)],{type:"image/png"}),"test.png");
  for (const request of [{action:"START",legSide:"left"},{action:"START",legSide:"left",emergencyReason:"test"}])
    assert.equal((await timer(req(viewer.token,request))).status,400);
  const invalid=new FormData();
  invalid.set("category","dvt_leg");
  invalid.set("dvtStart","1");
  invalid.set("photo",new Blob(["truncated"],{type:"image/png"}),"bad.png");
  assert.equal((await upload(req(viewer.token,invalid))).status,400);
  const broken=await prisma.clinicalNote.create({data:{category:"dvt_leg",pendingDvtStart:true,
    legSide:"left",nurseId:viewer.user.id,photoUrl:"/api/photos/missing.jpg",noteText:"test"}});
  assert.equal((await timer(req(viewer.token,{action:"START",legSide:"left",photoNoteId:broken.id}))).status,409);
  assert.equal(await prisma.activeTimer.count(),0);
  assert.equal(await prisma.dvtSession.count(),0);
  assert.equal((await prisma.clinicalNote.findUniqueOrThrow({where:{id:broken.id}})).timerId,null);
  const res=await upload(req(viewer.token,photo));
  assert.equal(res.status,200);
  const {note}=await res.json();
  const image=(token:string)=>view(req(token,undefined,"GET"),{params:Promise.resolve({filename:note.photoUrl.split("/").pop()})});
  assert.equal((await image("")).status,401);
  assert.equal((await image(admin.token)).status,200);
  const start={action:"START",photoNoteId:note.id,legSide:"left"};
  assert.equal((await timer(req(viewer.token,{...start,legSide:"right"}))).status,409);
  const active=await timer(req(viewer.token,start));
  assert.equal(active.status,200);
  const {timer:row}=await active.json();
  const del=()=>remove(req(admin.token,{id:note.id,reason:"آزمایش"},"DELETE"));
  assert.equal((await del()).status,409);
  const stop=await timer(req(admin.token,{action:"STOP",timerId:row.id}));
  assert.equal(stop.status,200);
  const today=async()=> (await (await timeline(req(viewer.token,undefined,"GET"))).json()).schedules;
  const items=await today();
  assert.equal(items.length,1);
  assert.equal(items[0].photoUrl,note.photoUrl);
  assert.equal(items[0].starterName,"VIEWER");
  assert.equal(items[0].completedBy,"ADMIN");
  assert.equal(items[0].legSide,"left");
  assert.equal((await del()).status,200);
  assert.equal((await image(viewer.token)).status,404);
  assert.equal((await today())[0].photoUrl,null);
  await prisma.user.update({where:{id:viewer.user.id},data:{isActive:false}});
  assert.equal((await image(viewer.token)).status,401);
  console.log("Clinical image lifecycle passed (17 assertions)");
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
