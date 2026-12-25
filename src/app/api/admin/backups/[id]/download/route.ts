import { NextRequest, NextResponse } from "next/server";
import { open } from "node:fs/promises";
import { authorize, archive, error } from "@/lib/backups";
import { prisma } from "@/lib/prisma";

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}) {
  const native=request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded");
  const password=native ? (await request.formData().catch(()=>null))?.get("password")
    : (await request.json().catch(()=>null))?.password;
  const user=await authorize(request,password);
  if(user instanceof NextResponse) return user;
  const {id}=await params;
  const job=await prisma.backupJob.findFirst({where:{id,ownerId:user.id,status:"ready",expiresAt:{gt:new Date()}}});
  if(!job) return error("نسخه در دسترس نیست.",404);
  const file=await open(archive(id),"r").catch(()=>null);
  if(!file) return error("فایل موجود نیست.",410);
  const source=file.createReadStream();
  const chunks=source[Symbol.asyncIterator]();
  let bytes=0;
  const stream=new ReadableStream<Uint8Array>({
    async pull(controller){
      const chunk=await chunks.next();
      if(!chunk.done){
        bytes+=chunk.value.length;
        controller.enqueue(chunk.value);
        return;
      }
      if(bytes!==job.bytes) throw Error("Incomplete file");
      if(!request.signal.aborted) {
        const downloadedAt = new Date();
        const audit=()=>prisma.$transaction([
          prisma.backupJob.update({where:{id},data:{downloadedAt}}),
          prisma.backupDownload.create({data:{jobId:id,ownerId:user.id,actor:user.fullName,downloadedAt}}),
          prisma.backupAudit.create({
            data:{
              jobId:id,
              ownerId:user.id,
              actor:user.fullName,
              action:"backup_downloaded",
              outcome:"ok",
              detail:job.kind,
              createdAt:downloadedAt,
            }
          }),
        ]);
        // Logging must not turn a complete file transfer into a stream error.
        try { await audit(); }
        catch { console.error("Backup download audit write failed"); }
      }
      controller.close();
    },
    cancel(){source.destroy();}
  });
  return new Response(stream,{headers:{"Content-Type":"application/octet-stream","Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Content-Length":String(job.bytes),"Content-Disposition":'attachment; filename="care-'+job.kind+'-'+id+'.carebak"'}});
}
