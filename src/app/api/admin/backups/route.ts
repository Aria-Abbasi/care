import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { authorize, cleanup, error, hour, runBackup, storage } from "@/lib/backups";
import { prisma } from "@/lib/prisma";

export async function GET(request:NextRequest) {
  const user=await getUserFromRequest(request);
  if (user?.role!=="ADMIN") return error("فقط مدیر دسترسی دارد.",user?403:401);
  const ownerId=user.id;
  const [preference,latest]=await Promise.all([
    prisma.backupPreference.findUnique({where:{ownerId}}),
    prisma.backupJob.findFirst({where:{ownerId,kind:"full",downloadedAt:{not:null}},orderBy:{downloadedAt:"desc"}})
  ]);
  const summary={reminderDays:preference?.reminderDays??7,lastDownload:latest?.downloadedAt??null};
  if(request.nextUrl.searchParams.get("summary")==="1") return NextResponse.json(summary);
  await cleanup();
  const history=await prisma.backupJob.findMany({where:{ownerId},orderBy:{createdAt:"desc"},take:100,
    select:{id:true,actor:true,kind:true,status:true,progress:true,bytes:true,createdAt:true,expiresAt:true,downloadedAt:true,error:true}});
  return NextResponse.json({...summary,history,...await storage()});
}

export async function PATCH(request:NextRequest) {
  const user=await getUserFromRequest(request);
  if(user?.role!=="ADMIN") return error("فقط مدیر دسترسی دارد.",user?403:401);
  const reminderDays=(await request.json().catch(()=>null))?.reminderDays;
  if(!Number.isInteger(reminderDays)||reminderDays<0||reminderDays>90) return error("بازهٔ یادآوری نامعتبر است.");
  const ownerId=user.id;
  await prisma.backupPreference.upsert({where:{ownerId},create:{ownerId,reminderDays},update:{reminderDays}});
  return NextResponse.json({reminderDays});
}

export async function POST(request:NextRequest) {
  const {password,passphrase,kind}=await request.json().catch(()=>null)??{};
  const user=await authorize(request,password);
  if(user instanceof NextResponse) return user;
  if(!["full","database"].includes(kind)||typeof passphrase!=="string"||passphrase===password||
    [...passphrase.trim()].length<12||passphrase.length>128||/[\r\n\0]/.test(passphrase)) return error("نوع نسخه یا رمز فایل نامعتبر است.");
  await cleanup();
  if(!(await storage(kind)).healthy) return error("فضای دیسک کافی نیست.",507);
  try {
    const job=await prisma.backupJob.create({data:{ownerId:user.id,actor:user.fullName,kind,lock:"active",
      status:"running",expiresAt:new Date(Date.now()+23*hour)}});
    void runBackup(job,passphrase).catch(()=>console.error("Backup cleanup failed"));
    return NextResponse.json({id:job.id,status:job.status},{status:202});
  } catch(e) {
    if((e as {code?:string}).code==="P2002") return error("یک نسخه در حال ساخت است.",409);
    throw e;
  }
}
