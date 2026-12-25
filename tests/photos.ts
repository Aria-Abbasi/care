import { strict as assert } from "node:assert";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import { GET, DELETE } from "../src/app/api/admin/clinical-photos/route";
import { GET as analytics } from "../src/app/api/admin/analytics/route";

async function run() {
  assert(process.env.DATABASE_URL?.startsWith("file:/tmp/"), "Only use an isolated test database");
  const makeUser = async (role: "NURSE" | "ADMIN" | "VIEWER") => {
    const row = await prisma.user.create({data: { role, username: crypto.randomUUID(), fullName: role, passwordHash: "test" }});
    return { ...row, token: await signToken({ ...row, role }, row.updatedAt) };
  };
  const admin = await makeUser("ADMIN");
  const nurse = await makeUser("NURSE");
  const viewer = await makeUser("VIEWER");
  const timer = await prisma.activeTimer.create({ data: { startTime: new Date(), timerType: "dvt_care" } });
  const note = await prisma.clinicalNote.create({ data: {
    nurseId: nurse.id, category: "dvt_leg", photoUrl: "/uploads/test.jpg", noteText: "test", timerId: timer.id, legSide: "left",
  }});
  await prisma.activeTimer.update({where:{id:timer.id}, data:{photoNoteId:note.id}});
  const req = (query = "", token = admin.token, reason?: string) => new NextRequest("http://localhost/api/admin/clinical-photos?" + query, {
    headers: { Authorization: "Bearer " + token }, method: reason === undefined ? "GET" : "DELETE",
    body: reason === undefined ? undefined : JSON.stringify({id: note.id, reason}),
  });
  const remove = (token = admin.token, reason = "duplicate") => DELETE(req("", token, reason));
  assert.equal((await remove("")).status, 401);
  assert.equal((await remove(nurse.token)).status, 403);
  assert.equal((await remove(viewer.token)).status, 403);
  assert.equal((await GET(req("", nurse.token))).status, 200);
  assert.equal((await GET(req("deleted=1", nurse.token))).status, 403);
  assert.equal((await GET(req("", viewer.token))).status, 200);
  assert.equal((await GET(req("deleted=1", viewer.token))).status, 403);
  const nurseAnalyticsRes = await analytics(req("report=1&range=30d", nurse.token));
  assert.equal(nurseAnalyticsRes.status, 200);
  const nurseAnalytics = await nurseAnalyticsRes.json();
  assert.equal(nurseAnalytics.canViewPurchases, false);
  assert.deepEqual(nurseAnalytics.medicationPurchases, []);
  assert.equal((await analytics(req("report=1&range=30d", viewer.token))).status, 200);
  assert.equal((await remove(admin.token, "   ")).status, 400);
  assert.equal((await remove(admin.token, "x".repeat(501))).status, 400);
  assert.equal((await remove()).status, 409);
  await prisma.activeTimer.delete({where:{id:timer.id}});
  const log = await prisma.taskLog.create({data: {
    taskTitle: "DVT", nurseId: admin.id, timerId: timer.id, durationSeconds: 99,
  }});
  await prisma.timerEvent.create({ data: {
    taskLogId: log.id,
    timerId: timer.id, photoNoteId: note.id, action: "STOP", actorId: admin.id, starterId: nurse.id, startedAt: timer.startTime,
    durationSeconds: 88, legSide: "left",
  }});
  const archive = async (query = "") => (await GET(req(query))).json();
  const report = async () => (await analytics(req("report=1&range=30d"))).json();
  const left = (await archive("legSide=left")).photos.find((n: any) => n.id === note.id);
  assert.equal(left.execution.starterName, "NURSE");
  assert.equal(left.execution.actorName, "ADMIN");
  assert.equal(left.execution.durationSeconds, 88);
  assert.equal(left.execution.currentSeconds, 99);
  assert.equal(left.execution.undone, false);
  await prisma.taskLog.delete({where:{id:log.id}});
  assert.equal((await report()).timerEvents.find((e:any) => e.timerId === timer.id).undone, true);
  assert(!(await archive("legSide=right")).photos.some((n:any) => n.id === note.id));
  assert.equal((await report()).timerEvents.find((e:any) => e.timerId === timer.id).photoUrl, note.photoUrl);
  assert.equal((await remove()).status, 200);
  assert.equal((await remove()).status, 404);
  assert(!(await archive()).photos.some((n:any) => n.id === note.id));
  const audit = (await archive("deleted=1")).deleted.find((n:any) => n.id === note.id);
  assert.equal(audit.deletedBy, "ADMIN");
  assert.equal(audit.deleteReason, "duplicate");
  assert(!("photoUrl" in audit));
  const after = await report();
  assert(!after.clinicalPhotos.some((n:any) => n.id === note.id));
  assert.equal(after.timerEvents.find((e:any) => e.timerId === timer.id).photoUrl, null);
  const saved = await prisma.clinicalNote.findUniqueOrThrow({where:{id:note.id}});
  assert.equal(saved.photoUrl, note.photoUrl);
  assert.equal(saved.deletedById, admin.id);
  console.log("Photo archive and report tests passed (23 assertions)");
}
run().finally(() => prisma.$disconnect());
