// Runs against the disposable, schema-initialized DB from test-isolated.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { hashPassword, signToken } from "../src/lib/auth";

async function run(work: string) {
  const db = process.env.DATABASE_URL || "";
  assert(db.startsWith("file:/tmp/") && realpathSync(db.slice(5)).startsWith("/tmp/"));
  const uploads = path.join(work, "uploads");
  mkdirSync(uploads);
  process.env.CARE_UPLOAD_DIR = uploads;
  process.env.CARE_MEDICAL_DOCS_DIR = path.join(uploads, "medical-documents");
  process.env.CARE_BACKUP_DIR = path.join(work, "backups");
  const { GET, POST, PATCH } = await import("../src/app/api/admin/backups/route");
  const { POST: download } = await import("../src/app/api/admin/backups/[id]/download/route");
  const password = "Local-Only-2026!";
  const passphrase = "portable file password 2026!";
  const passwordHash = await hashPassword(password);
  async function account(role: "NURSE" | "ADMIN" | "VIEWER") {
    const row = await prisma.user.create({
      data: { username: crypto.randomUUID(), fullName: "کاربر آزمایش", role, passwordHash },
    });
    return { id: row.id, token: await signToken({ ...row, role }, row.updatedAt) };
  }
  const admin = await account("ADMIN");
  const other = await account("ADMIN");
  const nurse = await account("NURSE");
  const viewer = await account("VIEWER");
  const endpoint = "http://localhost/api/admin/backups";
  const req = (token: string, method: string, body?: object, suffix = "") =>
    new NextRequest(endpoint + suffix, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", cookie: "care_token=" + token },
    });
  const credentials = { password, passphrase, kind: "full" };
  const read = async () => {
    const response = await GET(req(admin.token, "GET"));
    assert.equal(response.status, 200);
    const summary = await response.json();
    const json = JSON.stringify(summary);
    for (const secret of [passwordHash, passphrase, password, work]) assert(!json.includes(secret));
    return summary;
  };
  const fetchFile = (id: string, token: string, pass = password) =>
    download(req(token, "POST", { password: pass }, "/" + id + "/download"), { params: Promise.resolve({ id }) });
  for (const token of ["", nurse.token, viewer.token]) {
    const status = token ? 403 : 401;
    assert.equal((await GET(req(token, "GET"))).status, status);
    assert.equal((await PATCH(req(token, "PATCH", { reminderDays: 1 }))).status, status);
    assert.equal((await POST(req(token, "POST", credentials))).status, status);
    assert.equal((await fetchFile("missing", token)).status, status);
  }
  const initial = await read();
  assert(Array.isArray(initial.history));
  assert(initial.disk.total > 0 && initial.disk.free > 0 && initial.healthy);
  for (const reminderDays of [-1, 0.5, 91]) {
    assert.equal((await PATCH(req(admin.token, "PATCH", { reminderDays }))).status, 400);
  }
  for (const reminderDays of [0, 14]) {
    assert((await PATCH(req(admin.token, "PATCH", { reminderDays }))).ok);
    assert.equal((await read()).reminderDays, reminderDays);
  }
  for (const invalid of [{ kind: "invalid" }, { passphrase: "a".repeat(11) },
                          { passphrase: "a".repeat(129) }, { passphrase: password }]) {
    assert.equal((await POST(req(admin.token, "POST", { ...credentials, ...invalid }))).status, 400);
  }
  const failedAuth = await POST(req(admin.token, "POST", { ...credentials, password: "incorrect" }));
  assert([401, 403].includes(failedAuth.status));
  assert.equal((await read()).history.length, initial.history.length);

  const filename = crypto.randomUUID() + ".jpg";
  const photo = Buffer.from("synthetic clinical photo");
  writeFileSync(path.join(uploads, filename), photo);
  await prisma.clinicalNote.create({ data: {
    nurseId: nurse.id, noteText: "عکس آزمایشی", category: "general", photoUrl: "/api/photos/" + filename,
  } });
  const { storage, cleanup } = await import("../src/lib/backups");
  assert((await storage()).disk.required >= (await storage("database")).disk.required + 2*photo.length);
  const stalled = await prisma.backupJob.create({data:{ownerId:admin.id, actor:"test", lock:"active", kind:"full",
    status:"running", createdAt:new Date(Date.now()-15*60000), expiresAt:new Date(Date.now()+3600000)}});
  await cleanup();
  const afterCleanup=await prisma.backupJob.findUniqueOrThrow({where:{id:stalled.id}});
  assert.equal(afterCleanup.status,"failed");
  assert.equal(afterCleanup.lock,null);
  const started = await POST(req(admin.token, "POST", credentials));
  assert.equal(started.status, 202);
  const deadline = Date.now() + 45_000;
  let job;
  do {
    await delay(150);
    job = (await read()).history[0];
    assert(job && job.kind === "full" && job.progress >= 0 && job.progress <= 100);
  } while (job.status === "running" && Date.now() < deadline);
  assert.equal(job.status, "ready", job.error);
  assert(job.bytes > 0);
  assert([401, 403].includes((await fetchFile(job.id, admin.token, "incorrect")).status));
  assert.equal((await fetchFile(job.id, viewer.token)).status, 403);
  assert([403, 404].includes((await fetchFile(job.id, other.token)).status));
  const file = await fetchFile(job.id, admin.token);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition") || "", /attachment/i);
  assert.match(file.headers.get("cache-control") || "", /no-store/i);
  assert.equal(file.headers.get("x-content-type-options"),"nosniff");
  const native = await download(new NextRequest(endpoint+"/"+job.id+"/download",{
    method:"POST",headers:{cookie:"care_token="+admin.token},body:new URLSearchParams({password:"wrong"})}),
    {params:Promise.resolve({id:job.id})});
  assert.equal(native.status,403);
  const ciphertext = Buffer.from(await file.arrayBuffer());
  assert.equal(ciphertext.length, job.bytes);
  assert(!ciphertext.includes(photo));
  const archive = path.join(work, "download.carebak");
  const restored = path.join(work, "restore");
  writeFileSync(archive, ciphertext);
  execFileSync("python3", ["scripts/portable_backup.py", "restore", "--input", archive, "--destination", restored],
    { input: passphrase + "\n", timeout: 30_000 });
  assert.deepEqual(readFileSync(path.join(restored, "uploads", filename)), photo);
  assert(!readFileSync(path.join(restored, "care.db")).includes(passwordHash));
  assert((await read()).lastDownload);
  assert.equal(await prisma.backupDownload.count({where:{jobId:job.id,ownerId:admin.id}}),1);
  await prisma.backupJob.update({ where: { id: job.id }, data: { expiresAt: new Date(0) } });
  assert([404, 410].includes((await fetchFile(job.id, admin.token)).status));
  console.log("Backup API authorization, reminders, creation, download, restore and expiration passed");
}

const work = mkdtempSync("/tmp/care-portable-api-");
run(work).finally(async () => {
  await prisma.$disconnect();
  rmSync(work, { recursive: true, force: true });
});
