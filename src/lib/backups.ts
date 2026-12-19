import { spawn } from "node:child_process";
import { mkdir, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { NextRequest, NextResponse } from "next/server";
import { comparePassword, getUserFromRequest } from "./auth";
import { prisma } from "./prisma";
import pkg from "../../package.json";

export const error = (message:string, status=400) => NextResponse.json({error:message},{status});
export const hour = 3600000;
const attempts = new Map<string, {until:number; count:number}>();

export async function authorize(request:NextRequest, password:unknown) {
  const user = await getUserFromRequest(request);
  if (!user) return error("دوباره وارد شوید.",401);
  if (user.role !== "ADMIN") return error("فقط مدیر دسترسی دارد.",403);
  if (typeof password !== "string" || !password || password.length>512) return error("رمز ورود الزامی است.");
  let limit = attempts.get(user.id);
  if (!limit || limit.until <= Date.now()) {
    limit = {until: Date.now()+300000, count:0};
    attempts.set(user.id,limit);
  }
  if (++limit.count>5) return error("چند دقیقه دیگر دوباره تلاش کنید.",429);
  const account = await prisma.user.findUniqueOrThrow({where:{id:user.id}});
  if (!await comparePassword(password,account.passwordHash)) return error("رمز ورود نادرست است.",403);
  attempts.delete(user.id);
  return user;
}
function database() {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("file:")) throw Error("SQLite required");
  return path.resolve("prisma",url.slice(5).split("?")[0]);
}
function root() {
  return path.resolve(process.env.CARE_BACKUP_DIR || path.join(path.dirname(database()),".care-backups"));
}
function directory(id:string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid job");
  return path.join(root(),id);
}
export const archive = (id:string) => path.join(directory(id),"backup.carebak");

export async function storage() {
  await mkdir(root(),{recursive:true,mode:0o700});
  const {bsize,blocks,bavail} = await statfs(root());
  const free = bsize*bavail;
  return {disk:{total:bsize*blocks,free},healthy:free>Math.max(100*1024**2,3*(await stat(database())).size)};
}

export async function cleanup() {
  const stale = await prisma.backupJob.findMany({where:{OR:[
    {status:"ready",expiresAt:{lte:new Date()}},
    {status:"running",createdAt:{lt:new Date(Date.now()-2*hour)}},
  ]},select:{id:true,status:true}});
  for (const job of stale) {
    await rm(directory(job.id),{recursive:true,force:true});
    await prisma.backupJob.updateMany({where:job,data:{lock:null,status:job.status==="ready"?"expired":"failed"}});
  }
}

export async function runBackup(job:{id:string;kind:string}, passphrase:string) {
  const where = {id:job.id,status:"running"};
  try {
    await mkdir(directory(job.id),{mode:0o700});
    const child = spawn("python3",["-B","scripts/portable_backup.py","create","--db",database(),
      "--uploads",path.resolve(process.env.CARE_UPLOAD_DIR || "uploads"),"--kind",job.kind,"--output",archive(job.id)],
      {timeout:90*60000,env:{NODE_ENV:process.env.NODE_ENV,PATH:process.env.PATH,CARE_MEDICAL_DOCS_DIR:process.env.CARE_MEDICAL_DOCS_DIR,
        CARE_APP_VERSION:pkg.version,PYTHONUTF8:"1"},stdio:["pipe","pipe","ignore"]});
    const done = new Promise<boolean>(resolve=>{
      child.once("error",()=>resolve(false));
      child.once("close",code=>resolve(code===0));
    });
    child.stdin.on("error",()=>{});
    child.stdin.end(passphrase+"\n");
    for await (const line of createInterface({input:child.stdout})) {
      const progress=Number(line);
      if (Number.isInteger(progress) && progress>0 && progress<100)
        await prisma.backupJob.updateMany({where,data:{progress}}).catch(()=>{});
    }
    if (!await done) throw Error("Failed verification");
    const {size} = await stat(archive(job.id));
    await prisma.backupJob.updateMany({where,data:{status:"ready",bytes:size,progress:100,lock:null}});
  } catch {
    await rm(directory(job.id),{recursive:true,force:true});
    await prisma.backupJob.updateMany({where,data:{status:"failed",lock:null,error:"ساخت یا بررسی فایل ناموفق بود. فضای دیسک و پیوست‌ها را بررسی کنید."}});
  }
}
