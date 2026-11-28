import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth";

/**
 * Staff account seeder.
 *
 * Run order: seed_users.ts FIRST (it owns the accounts), then optionally
 * seed_demo_data.ts for demonstration content. Both scripts target the same
 * admin/nurse usernames; seed_demo_data only refreshes demo profile text, and
 * this script never overwrites an existing account's password.
 *
 * Safety rules:
 *  - Refuses to run with NODE_ENV=production unless the --demo flag is passed.
 *  - Passwords come from SEED_*_PASSWORD env vars; the fallbacks below are
 *    local-only demo defaults and are never logged.
 *  - The update path only refreshes fullName. passwordHash, role and isActive of
 *    an existing account are deliberately left untouched, so re-seeding cannot
 *    reset credentials, silently promote/demote a role, or revive a disabled user.
 */

const DEMO_FLAG = process.argv.includes("--demo");
const IS_PRODUCTION = process.env.NODE_ENV === "production";

function assertSeedingAllowed() {
  if (IS_PRODUCTION && !DEMO_FLAG) {
    console.error(
      "✗ Refusing to seed user accounts while NODE_ENV=production. Re-run with --demo only if this is intentional."
    );
    process.exit(1);
  }
  if (IS_PRODUCTION && DEMO_FLAG) {
    console.warn("⚠ NODE_ENV=production + --demo: writing seed accounts into a production database.");
  }
}

async function main() {
  assertSeedingAllowed();
  console.log("Seeding / updating user accounts...");

  const adminPass = await hashPassword(process.env.SEED_ADMIN_PASSWORD || "Admin@Care2026!");
  const nurse1Pass = await hashPassword(process.env.SEED_NURSE1_PASSWORD || "Nurse1@Care2026!");
  const nurse2Pass = await hashPassword(process.env.SEED_NURSE2_PASSWORD || "Nurse2@Care2026!");
  const nursePass = await hashPassword(process.env.SEED_NURSE_PASSWORD || "Nurse@Care2026!");

  // 1. Admin
  await prisma.user.upsert({
    where: { username: "admin" },
    update: { fullName: "سرپرست خانواده" },
    create: { username: "admin", passwordHash: adminPass, fullName: "سرپرست خانواده", role: "ADMIN", isActive: true },
  });

  // 2. Nurse 1
  await prisma.user.upsert({
    where: { username: "nurse1" },
    update: { fullName: "پرستار ۱ (شیفت روز)" },
    create: { username: "nurse1", passwordHash: nurse1Pass, fullName: "پرستار ۱ (شیفت روز)", role: "NURSE", isActive: true },
  });

  // 3. Nurse 2
  await prisma.user.upsert({
    where: { username: "nurse2" },
    update: { fullName: "پرستار ۲ (شیفت شب)" },
    create: { username: "nurse2", passwordHash: nurse2Pass, fullName: "پرستار ۲ (شیفت شب)", role: "NURSE", isActive: true },
  });

  // 4. Default Nurse alias
  await prisma.user.upsert({
    where: { username: "nurse" },
    update: { fullName: "پرستار یزدانی" },
    create: { username: "nurse", passwordHash: nursePass, fullName: "پرستار یزدانی", role: "NURSE", isActive: true },
  });

  const allUsers = await prisma.user.findMany({ select: { username: true, fullName: true, role: true } });
  console.log("Users in DB successfully configured:");
  console.table(allUsers);
}

main()
  .catch((error) => {
    console.error("✗ User seeding failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
