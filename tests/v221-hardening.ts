// Isolated V2.2.1 hardening tests: login rate limiting, encrypted backup/restore roundtrip,
// DVT consistency check script, and double-run migration idempotency.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth";
import { signToken } from "../src/lib/session";
import { POST as loginPost } from "../src/app/api/auth/login/route";
import { middleware } from "../src/middleware";

let checks = 0;
function eq(actual: unknown, expected: unknown, reason: string) {
  assert.deepEqual(actual, expected, reason);
  checks++;
}

async function main() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/") && realpathSync(url.slice(5)).startsWith("/tmp/"), "Requires disposable /tmp DB");
  const dbPath = url.slice(5);

  // 1. Login rate limiting (10 failed attempts -> 11th returns 429 with Retry-After)
  const suffix = crypto.randomUUID().slice(0, 8);
  const uname = `ratelimit_${suffix}`;
  const goodPass = "StrongPass!2026";
  await prisma.user.create({
    data: { username: uname, fullName: "کاربر تست", role: "NURSE", passwordHash: await hashPassword(goodPass) },
  });

  process.env.CARE_TRUST_PROXY = "1";
  const makeLogin = (ip: string, password: string) =>
    loginPost(
      new NextRequest("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": ip, "x-forwarded-for": crypto.randomUUID() },
        body: JSON.stringify({ username: uname, password }),
      })
    );

  for (let i = 0; i < 10; i++) {
    const r = await makeLogin("10.0.0.42", "wrong-pass");
    eq(r.status, 401, `attempt ${i + 1} returns 401`);
  }
  const blocked = await makeLogin("10.0.0.42", goodPass);
  eq(blocked.status, 429, "11th attempt returns 429 rate limit");
  assert(Number(blocked.headers.get("retry-after")) >= 1, "Retry-After header set");
  checks++;

  // Different IP is unaffected and succeeds
  const otherIp = await makeLogin("10.0.0.99", goodPass);
  eq(otherIp.status, 200, "different IP succeeds");

  // 2. Migration idempotency (migrate_v2.py twice on a copy via verify_migration.py)
  const migOut = execFileSync("python3", ["scripts/verify_migration.py", dbPath], { encoding: "utf-8" });
  assert(migOut.includes("rows unchanged"), "verify_migration passes twice cleanly");
  checks++;

  // 3. DVT consistency diagnostic script runs read-only cleanly
  const diag = JSON.parse(execFileSync("python3", ["scripts/dvt_consistency_check.py", dbPath], { encoding: "utf-8" }));
  eq(diag.integrityOk, true, "consistency diagnostic reports integrityOk");
  eq(diag.foreignKeyIssues, 0, "consistency diagnostic reports 0 FK issues");

  // 4. Encrypted backup & restore roundtrip in isolated /tmp workspace
  const sandbox = mkdtempSync("/tmp/care-enc-test.");
  try {
    const appDir = path.join(sandbox, "app");
    const backupRoot = path.join(sandbox, "backups");
    const keyFile = path.join(sandbox, "external.key");
    const restoreDir = path.join(sandbox, "restored");
    mkdirSync(path.join(appDir, "data"), { recursive: true });
    mkdirSync(path.join(appDir, "uploads", "medical-documents"), { recursive: true });
    // Copy test DB and synthetic attachments
    writeFileSync(path.join(appDir, "data", "care.db"), readFileSync(dbPath));
    writeFileSync(path.join(appDir, "uploads", "sample_photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    writeFileSync(path.join(appDir, "uploads", "medical-documents", "sample.pdf"), Buffer.from("%PDF-1.4\n%%EOF\n"));
    writeFileSync(path.join(appDir, ".env"), "JWT_SECRET=test_secret_at_least_32_characters_long\n");
    writeFileSync(keyFile, "synthetic-backup-encryption-key-material-not-in-backup\n", { mode: 0o600 });

    const encEnv = {
      ...process.env,
      CARE_APP_DIR: appDir,
      CARE_BACKUP_ROOT: backupRoot,
      CARE_BACKUP_KEY_FILE: keyFile,
    };
    const bOut = execFileSync("bash", ["scripts/backup_encrypted.sh"], { env: encEnv, encoding: "utf-8" });
    const match = bOut.match(/ENCRYPTED_BACKUP_VERIFIED=(.+)/);
    assert(match && match[1], "encrypted backup created and verified");
    checks++;
    const encFile = match[1].trim();
    assert(!encFile.includes("external.key"), "key not in backup filename");
    checks++;

    // Restore to target dir and confirm byte-for-byte attachment equality
    const rOut = execFileSync("bash", ["scripts/restore_encrypted.sh", encFile, "--target", restoreDir, "--key-file", keyFile], {
      encoding: "utf-8",
    });
    assert(rOut.includes(`RESTORE_VERIFIED_DIR=${restoreDir}`), "restore script verified archive");
    checks++;
    eq(
      readFileSync(path.join(restoreDir, "uploads", "medical-documents", "sample.pdf")).toString(),
      "%PDF-1.4\n%%EOF\n",
      "restored medical PDF matches byte-for-byte"
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }

  // 5. Middleware preserves client Host / X-Forwarded-Host on NURSE redirect from /medical-documents
  const nurseToken = await signToken({
    id: "nurse-redir-test",
    username: uname,
    fullName: "کاربر تست",
    role: "NURSE",
  });
  const mwReqLocal = new NextRequest("http://localhost:3099/medical-documents", {
    headers: {
      host: "127.0.0.1:3099",
      "x-forwarded-host": "localhost:3099",
      cookie: `care_token=${nurseToken}`,
    },
  });
  const mwResLocal = await middleware(mwReqLocal);
  eq(mwResLocal.status, 307, "NURSE /medical-documents returns 307 redirect");
  eq(
    mwResLocal.headers.get("location"),
    "http://127.0.0.1:3099/nurse/timeline",
    "redirect preserves 127.0.0.1:3099 Host header"
  );

  const mwReqProxy = new NextRequest("http://0.0.0.0:3000/medical-documents", {
    headers: {
      host: "care1.shop",
      "x-forwarded-host": "care1.shop",
      "x-forwarded-proto": "https",
      cookie: `care_token=${nurseToken}`,
    },
  });
  const mwResProxy = await middleware(mwReqProxy);
  eq(mwResProxy.status, 307, "proxied NURSE /medical-documents returns 307");
  eq(
    mwResProxy.headers.get("location"),
    "https://care1.shop/nurse/timeline",
    "redirect preserves X-Forwarded-Proto and X-Forwarded-Host"
  );

  console.log(`V2.2.1 hardening tests passed (${checks} checks)`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
