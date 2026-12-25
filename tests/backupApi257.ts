// End-to-end API, audit, role-privacy, and real-application recovery tests for CARE v2.5.7.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { hashPassword, signToken } from "../src/lib/auth";
import { bankFingerprint, sealBankPayload, unsealBankPayload, verifyBankKeyReadiness } from "../src/lib/hrBank";
import { getAdminSystemHealth } from "../src/lib/systemHealth";

function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

const syntheticBank1 = {
  iban: "IR062960000000100324200001",
  card: "6037991122334452",
  number: "0102030405001",
};
const syntheticBank2 = {
  iban: "IR820540102680020817909002",
  card: "6104331122334459",
  number: "0203040506002",
};

async function runRecoveredChildVerification() {
  const { GET: healthGet } = await import("../src/app/api/health/route");
  const { GET: hrGet, POST: hrPost } = await import("../src/app/api/hr/route");

  const h = await healthGet();
  assert.equal(h.status, 200);
  const hj = await h.json();
  assert.equal(hj.status, "ok");
  assert.equal(hj.hr.ready, true);
  assert.equal(hj.hr.bankKeyVerified, true);

  const admin = await prisma.user.findUniqueOrThrow({ where: { username: "admin_257" } });
  const nurse = await prisma.user.findUniqueOrThrow({ where: { username: "nurse_257" } });
  const person = await prisma.personnel.findFirstOrThrow({ where: { userId: nurse.id } });
  const adminTok = await signToken({ ...admin, role: "ADMIN" }, admin.updatedAt);
  const nurseTok = await signToken({ ...nurse, role: "NURSE" }, nurse.updatedAt);

  const reveal = (tok: string, target: string) => {
    const fd = new FormData();
    fd.set("action", "revealBank");
    fd.set("personId", person.id);
    fd.set("target", target);
    return hrPost(
      new NextRequest("http://localhost/api/hr", {
        method: "POST",
        body: fd,
        headers: { origin: "http://localhost", cookie: "care_token=" + tok },
      }),
    );
  };

  const ok1 = await reveal(adminTok, "ba_api_257_1");
  assert.equal(ok1.status, 200);
  const b1 = await ok1.json();
  assert.equal(b1.iban, syntheticBank1.iban);
  assert.equal(b1.card, syntheticBank1.card);
  assert.equal(b1.number, syntheticBank1.number);

  const ok2 = await reveal(adminTok, "ba_api_257_2");
  assert.equal(ok2.status, 200);
  const b2 = await ok2.json();
  assert.equal(b2.iban, syntheticBank2.iban);

  // NURSE cannot reveal bank details AND GET /api/hr hides bank accounts from NURSE
  assert.equal((await reveal(nurseTok, "ba_api_257_1")).status, 403);
  const nurseProfile = await hrGet(
    new NextRequest("http://localhost/api/hr?id=" + person.id, {
      headers: { cookie: "care_token=" + nurseTok },
    }),
  );
  const nurseProfileText = await nurseProfile.text();
  assert(!nurseProfileText.includes(syntheticBank1.iban));
  assert(!nurseProfileText.includes(syntheticBank1.card));
}

async function run(work: string) {
  const db = process.env.DATABASE_URL || "";
  assert(db.startsWith("file:/tmp/") && realpathSync(db.slice(5)).startsWith("/tmp/"));
  const originalBankKey = process.env.CARE_BANK_KEY || "";
  assert.match(originalBankKey, /^[a-fA-F0-9]{64}$/);

  const uploads = path.join(work, "uploads");
  const docs = path.join(uploads, "medical-documents");
  mkdirSync(docs, { recursive: true });
  process.env.CARE_UPLOAD_DIR = uploads;
  process.env.CARE_MEDICAL_DOCS_DIR = docs;
  process.env.CARE_BACKUP_DIR = path.join(work, "backups");

  const { GET, POST } = await import("../src/app/api/admin/backups/route");
  const { POST: download } = await import("../src/app/api/admin/backups/[id]/download/route");
  const { POST: hrPost } = await import("../src/app/api/hr/route");

  const password = "Admin-Pass-257-Only!";
  const passphrase = "رمز-پشتیبان-کامل-API-257-قوی!";
  const passwordHash = await hashPassword(password);

  async function createUser(role: "ADMIN" | "NURSE" | "VIEWER", username: string, fullName: string) {
    const row = await prisma.user.create({ data: { username, fullName, role, passwordHash } });
    return { row, token: await signToken({ ...row, role }, row.updatedAt) };
  }

  const admin = await createUser("ADMIN", "admin_257", "مدیر ۲.۵.۷");
  const nurse = await createUser("NURSE", "nurse_257", "پرستار ۲.۵.۷");
  const viewer = await createUser("VIEWER", "viewer_257", "بازدیدکننده ۲.۵.۷");

  // Seed synthetic personnel + 2 encrypted BankAccounts + clinical photo
  const person = await prisma.personnel.create({
    data: {
      userId: nurse.row.id,
      firstName: "نازنین",
      lastName: "آزمایشی",
      birth: "1993-02-14",
      start: "2024-03-21",
    },
  });
  for (const [idx, spec] of [
    [1, syntheticBank1],
    [2, syntheticBank2],
  ] as const) {
    const accId = `ba_api_257_${idx}`;
    await prisma.bankAccount.create({
      data: {
        id: accId,
        personId: person.id,
        bank: idx === 1 ? "بانک ملی آزمایشی" : "بانک ملت آزمایشی",
        priority: idx,
        sealed: sealBankPayload(spec, `${person.id}/${accId}`),
        fingerprint: bankFingerprint(person.id, spec),
      },
    });
  }

  const photoName = "api_257_photo.jpg";
  const photoBytes = Buffer.from("synthetic-api-257-clinical-photo");
  writeFileSync(path.join(uploads, photoName), photoBytes);
  await prisma.clinicalNote.create({
    data: { nurseId: nurse.row.id, category: "dvt_leg", noteText: "یادداشت آزمایشی ۲۵۷", photoUrl: "/api/photos/" + photoName },
  });

  const req = (token: string, method: string, url: string, body?: object) =>
    new NextRequest(url, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { cookie: "care_token=" + token } : {}),
      },
    });

  // 1. Role enforcement on backups & bank reveal
  for (const [tok, expected] of [
    ["", 401],
    [nurse.token, 403],
    [viewer.token, 403],
  ] as const) {
    assert.equal((await GET(req(tok, "GET", "http://localhost/api/admin/backups"))).status, expected);
    assert.equal(
      (await POST(req(tok, "POST", "http://localhost/api/admin/backups", { password, passphrase, kind: "full" }))).status,
      expected,
    );
  }
  // NURSE cannot reveal bank details via /api/hr
  const nurseRevealForm = new FormData();
  nurseRevealForm.set("action", "revealBank");
  nurseRevealForm.set("personId", person.id);
  nurseRevealForm.set("target", "ba_api_257_1");
  assert.equal(
    (
      await hrPost(
        new NextRequest("http://localhost/api/hr", {
          method: "POST",
          body: nurseRevealForm,
          headers: { origin: "http://localhost", cookie: "care_token=" + nurse.token },
        }),
      )
    ).status,
    403,
  );

  // 2. Wrong CARE_BANK_KEY must block backup creation cleanly with 503 + audit event
  process.env.CARE_BANK_KEY = randomBytes(32).toString("hex");
  try {
    const blocked = await POST(
      req(admin.token, "POST", "http://localhost/api/admin/backups", { password, passphrase, kind: "full" }),
    );
    assert.equal(blocked.status, 503);
    const getBlocked = await GET(req(admin.token, "GET", "http://localhost/api/admin/backups"));
    const getBlockedJson = await getBlocked.json();
    assert.equal(getBlockedJson.bankKeyReady, false);
  } finally {
    process.env.CARE_BANK_KEY = originalBankKey;
  }

  // 3. Create full self-contained v2 backup through API
  const started = await POST(
    req(admin.token, "POST", "http://localhost/api/admin/backups", { password, passphrase, kind: "full" }),
  );
  assert.equal(started.status, 202);
  assert.match(started.headers.get("cache-control") || "", /private.*no-store/i);

  const deadline = Date.now() + 45_000;
  let job: Record<string, unknown> | undefined;
  let listText = "";
  do {
    await delay(150);
    const res = await GET(req(admin.token, "GET", "http://localhost/api/admin/backups"));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control") || "", /private.*no-store/i);
    listText = await res.text();
    const parsed = JSON.parse(listText);
    assert.equal(parsed.bankKeyReady, true);
    job = parsed.history[0];
  } while (job?.status === "running" && Date.now() < deadline);

  assert(job && job.status === "ready", `Expected ready job, got ${JSON.stringify(job)}`);
  assert.equal(job.formatVersion, 2);
  assert.equal(job.selfContained, true);
  assert.equal(job.includesBankRecovery, true);
  assert.equal(job.verificationStatus, "full_verified");
  assert(typeof job.verifiedAt === "string" && job.verifiedAt.length > 10);

  // Privacy check on GET response
  for (const secret of [originalBankKey, passphrase, password, syntheticBank1.iban, syntheticBank1.card, work]) {
    assert(!listText.includes(secret), `Secret leaked in GET /api/admin/backups: ${secret.slice(0, 8)}`);
  }

  // System health now truthfully reflects lastRestoreVerifiedAt
  const sysHealth = await getAdminSystemHealth(admin.row.id);
  assert(sysHealth.backups.lastRestoreVerifiedAt !== null, "Expected verified timestamp in admin system health");

  // 4. Download archive and verify BackupAudit records (zero secret leakage)
  const dlResp = await download(
    req(admin.token, "POST", `http://localhost/api/admin/backups/${job.id}/download`, { password }),
    { params: Promise.resolve({ id: String(job.id) }) },
  );
  assert.equal(dlResp.status, 200);
  const archiveBytes = Buffer.from(await dlResp.arrayBuffer());
  assert.equal(archiveBytes.length, job.bytes);

  const audits = await prisma.backupAudit.findMany({ where: { ownerId: admin.row.id }, orderBy: { createdAt: "asc" } });
  const actions = new Set(audits.map((a) => a.action));
  for (const expectedAction of ["backup_failed", "backup_requested", "verification_succeeded", "backup_succeeded", "backup_downloaded"]) {
    assert(actions.has(expectedAction), `Missing BackupAudit action: ${expectedAction}`);
  }
  const auditsJson = JSON.stringify(audits);
  for (const secret of [originalBankKey, passphrase, password, syntheticBank1.iban, syntheticBank1.card]) {
    assert(!auditsJson.includes(secret), "Secret leaked into BackupAudit!");
  }

  // 5. Real disaster recovery into completely empty target with ONLY archiveBytes + passphrase
  const recoveredTarget = path.join(work, "recovered_app_server");
  const downloadedFile = path.join(work, "downloaded.carebak");
  writeFileSync(downloadedFile, archiveBytes);
  const restoreOut = execFileSync(
    "python3",
    ["-B", "scripts/restore_server.py", "--input", downloadedFile, "--app-dir", recoveredTarget, "--json"],
    {
      input: passphrase + "\n",
      encoding: "utf8",
      env: { PATH: process.env.PATH || "", PYTHONUTF8: "1", NODE_ENV: "test" }, // ZERO original keys!
      timeout: 60_000,
    },
  );
  const restoreSummary = JSON.parse(restoreOut);
  assert.equal(restoreSummary.scenario, "CASE_B_NEW_SERVER");
  assert.equal(restoreSummary.restored, true);
  assert.equal(restoreSummary.bankAccountCount, 2);
  assert.equal(restoreSummary.bankRecoveryVerified, true);

  const recEnv = parseEnvFile(path.join(recoveredTarget, ".env"));
  assert.equal(recEnv.CARE_BANK_KEY, originalBankKey);
  assert(recEnv.JWT_SECRET && recEnv.JWT_SECRET !== originalBankKey);

  // Boot an independent child Node process pointed ONLY at the recovered DB + recovered .env
  // checking /api/health (hr.ready=true), ADMIN bank reveal, and NURSE bank denial!
  execFileSync("node", ["--import", "tsx", "tests/backupApi257.ts"], {
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CARE_VERIFY_RECOVERED_MODE: "1",
      DATABASE_URL: "file:" + path.join(recoveredTarget, "data", "care.db"),
      CARE_UPLOAD_DIR: path.join(recoveredTarget, "uploads"),
      CARE_MEDICAL_DOCS_DIR: path.join(recoveredTarget, "uploads", "medical-documents"),
      CARE_BACKUP_DIR: path.join(recoveredTarget, "data", ".care-backups"),
      CARE_BANK_KEY: recEnv.CARE_BANK_KEY,
      JWT_SECRET: recEnv.JWT_SECRET,
    },
    stdio: "inherit",
    timeout: 30_000,
  });

  // Also sanity-check direct unsealBankPayload on current DB
  const rows = await prisma.bankAccount.findMany({ where: { personId: person.id } });
  assert.equal(rows.length, 2);
  assert.equal((await verifyBankKeyReadiness()).ready, true);
  assert.equal(unsealBankPayload(rows[0]).iban.startsWith("IR"), true);

  console.log("PASS: backupApi257 (API key fd handoff, verification, audit, role privacy, and recovered-app hr.ready + bank reveal)");
}

if (process.env.CARE_VERIFY_RECOVERED_MODE === "1") {
  runRecoveredChildVerification().finally(async () => {
    await prisma.$disconnect();
  });
} else {
  const work = mkdtempSync("/tmp/care-backup-api-257-");
  run(work).finally(async () => {
    await prisma.$disconnect();
    rmSync(work, { recursive: true, force: true });
  });
}
