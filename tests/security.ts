import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { signToken, verifyToken } from "../src/lib/auth";
import { middleware } from "../src/middleware";
import { saveImage, isPhotoName } from "../src/lib/clinicalImages";

async function run() {
  assert(process.env.CARE_UPLOAD_DIR?.startsWith("/tmp/care-tests."));
  const user={role:"VIEWER" as const,username:"test",fullName:"test",id:"test"};
  const token=await signToken(user);
  assert.equal((await verifyToken(token))?.role,"VIEWER");
  assert.equal(await verifyToken(token+"a"),null);
  const req=(path:string,method="GET",auth=false,origin="same-origin")=>middleware(new NextRequest("http://localhost"+path,{
    method,headers:{"sec-fetch-site":origin,cookie:auth?"care_token="+token:""}
  }));
  assert.equal((await req("/uploads/photo.jpg")).status,401);
  assert.equal((await req("/%75ploads/photo.jpg")).status,401);
  assert.equal((await req("/api/photos/photo.jpg")).status,401);
  assert.equal((await req("/uploads/photo.jpg","GET",true)).headers.get("x-middleware-rewrite"),"http://localhost/api/photos/photo.jpg");
  assert.equal((await req("/api/nurse/dvt-timer","POST",true)).status,200);
  assert.equal((await req("/api/nurse/dvt-timer","POST",true,"cross-site")).status,403);
  assert.equal((await req("/api/nurse/tasks/complete","POST",true)).status,403);
  assert.equal(isPhotoName("../photo.jpg"),false);
  assert.equal(isPhotoName("file.svg"),false);
  assert.equal(await saveImage(new File(["not an image"],"file.png",{type:"image/png"})),null);
  process.env.JWT_SECRET="short";
  await assert.rejects(signToken(user));
  console.log("Session and upload security passed (13 assertions)");
}
run().catch(e=>{console.error(e);process.exitCode=1});
