import { prisma as db } from "../src/lib/prisma";
import { change } from "../src/lib/hr";
import type { AuthUser } from "../src/lib/session";
import assert from "node:assert/strict";
export { db, assert };
export async function fixture() {
  assert.match(
    process.env.DATABASE_URL || "",
    /^file:\/tmp\/care-tests\.[\w]+\/hr25\d.ts.db$/,
  );
  async function account(username: string, role: AuthUser["role"]) {
    const { id } = await db.user.create({
      data: { username, fullName: username, passwordHash: "!", role },
    });
    return { id, username, fullName: username, role };
  }
  const admin = await account("adminHR", "ADMIN"),
    emp = await account("employee", "NURSE"),
    other = await account("other", "VIEWER");
  let personId = "";
  function run(
    action: string,
    values: Record<string, string> = {},
    user = admin,
  ) {
    const f = new FormData();
    for (const [k, v] of Object.entries({ action, personId, ...values }))
      f.set(k, v);
    return change(user, f);
  }
  const data = {
    firstName: "نام",
    lastName: "تست",
    birth: "1990-01-01",
    start: "2020-01-01",
    userId: emp.id,
  };
  personId = await run("create", data);
  return { admin, emp, other, run, personId, data };
}
