import { prisma } from "../src/lib/prisma";
import { normalizeDigits, nextMedicationCode } from "../src/lib/medicationCode";

/**
 * One-off repair for the Medication.boxNumber duplicate blocker.
 *
 * prisma/schema.prisma declares Medication.boxNumber as @unique, and
 * "npx prisma db push" creates that index. The live database still contains:
 *   - exact duplicates, e.g. two rows with code "9", and
 *   - semantic duplicates, e.g. "1" vs "۱" (Persian digit), which SQLite stores
 *     as different strings even though caregivers read them as the same code.
 *
 * Usage:
 *   npx tsx scripts/dedupe_boxnumber.ts            # DRY RUN (default, no writes)
 *   npx tsx scripts/dedupe_boxnumber.ts --apply    # rewrite duplicates
 *
 * --apply keeps the row with the smallest id in every duplicate group and gives
 * every other row in that group the next free Latin code from nextMedicationCode().
 * All updates run inside one prisma.$transaction, so a failure leaves the
 * database exactly as it was.
 *
 * Safety: run the dry run first. For production data, point DATABASE_URL at a
 * copy and run --apply there, or take a backup before applying.
 */

type Row = { id: string; nameFa: string; boxNumber: string | null };

type Group = {
  /** normalized Latin value shared by every row in the group */
  code: string;
  /** duplicate rows, smallest id first */
  rows: Row[];
  /** true when all raw values are byte-identical (e.g. "9" and "9") */
  exact: boolean;
};

type Change = { id: string; nameFa: string; from: string | null; to: string };

const APPLY = process.argv.includes("--apply");

function maskUrl(url: string | undefined): string {
  if (!url) return "(DATABASE_URL is not set)";
  return url.replace(/:\/\/[^@/]*@/, "://***@");
}

/** Canonical comparison value: Persian/Arabic-Indic digits normalized to Latin. */
function normalizeCode(raw: string | null): string {
  return normalizeDigits(raw || "").trim();
}

function numericValue(code: string): number {
  const match = code.match(/^\d+/);
  if (!match) return Number.POSITIVE_INFINITY;
  const value = parseInt(match[0], 10);
  return Number.isNaN(value) ? Number.POSITIVE_INFINITY : value;
}

function byId(a: Row, b: Row): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function buildGroups(rows: Row[]): Group[] {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.boxNumber === null) continue;
    const key = normalizeCode(row.boxNumber);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }

  const groups: Group[] = [];
  for (const entry of buckets) {
    const code = entry[0];
    const list = entry[1];
    if (list.length < 2) continue;
    const rawValues = new Set(list.map((row) => (row.boxNumber || "").trim()));
    groups.push({ code, rows: list.slice().sort(byId), exact: rawValues.size === 1 });
  }

  groups.sort((a, b) => {
    const diff = numericValue(a.code) - numericValue(b.code);
    if (!Number.isNaN(diff) && diff !== 0) return diff;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  return groups;
}

/** Same ordering as nextMedicationCode(), used only to preview the dry run. */
function planNextCodes(codes: string[], count: number): number[] {
  const used = new Set<number>();
  let max = 0;
  for (const code of codes) {
    const match = code.match(/^\d+/);
    if (!match) continue;
    const value = parseInt(match[0], 10);
    if (Number.isNaN(value) || value <= 0) continue;
    used.add(value);
    if (value > max) max = value;
  }

  const planned: number[] = [];
  for (let i = 0; i < count; i++) {
    let next = max + 1;
    while (used.has(next)) next++;
    used.add(next);
    max = next;
    planned.push(next);
  }
  return planned;
}

function rawLabel(row: Row): string {
  return JSON.stringify((row.boxNumber || "").trim());
}

async function applyGroups(groups: Group[]): Promise<Change[]> {
  return prisma.$transaction(
    async (tx) => {
      const applied: Change[] = [];
      for (const group of groups) {
        // group.rows is sorted by id, so [0] is the keeper.
        for (const row of group.rows.slice(1)) {
          const next = await nextMedicationCode(tx as any);
          await tx.medication.update({ where: { id: row.id }, data: { boxNumber: next } });
          applied.push({ id: row.id, nameFa: row.nameFa, from: row.boxNumber, to: next });
        }
      }
      return applied;
    },
    { maxWait: 5000, timeout: 20000 }
  );
}

async function main() {
  const rows = await prisma.medication.findMany({
    select: { id: true, nameFa: true, boxNumber: true },
    orderBy: { id: "asc" },
  });

  const nullCount = rows.filter((row) => row.boxNumber === null).length;
  const emptyCount = rows.filter((row) => row.boxNumber !== null && normalizeCode(row.boxNumber) === "").length;
  const codedCount = rows.length - nullCount - emptyCount;
  const groups = buildGroups(rows);
  const exactCount = groups.filter((group) => group.exact).length;
  const moves = groups.reduce((total, group) => total + group.rows.length - 1, 0);

  console.log("Medication boxNumber dedupe - " + (APPLY ? "APPLY" : "DRY RUN"));
  console.log("Target DB: " + maskUrl(process.env.DATABASE_URL));
  console.log(
    "Scanned " + rows.length + " medications (" + codedCount + " coded, " + emptyCount + " empty-string codes, " + nullCount + " null codes)."
  );
  console.log(
    "Duplicate groups: " + groups.length + " (exact: " + exactCount + ", semantic: " + (groups.length - exactCount) + "); rows to renumber: " + moves
  );

  if (groups.length === 0) {
    console.log("Nothing to do - boxNumber is already unique after normalization.");
    return;
  }

  if (!APPLY) {
    const planned = planNextCodes(rows.map((row) => normalizeCode(row.boxNumber)), moves);
    let planIndex = 0;

    for (let index = 0; index < groups.length; index++) {
      const group = groups[index];
      const keeper = group.rows[0];
      console.log("");
      console.log(
        "[" + (index + 1) + "/" + groups.length + "] code " + (group.code === "" ? "(empty)" : JSON.stringify(group.code)) +
          " - " + group.rows.length + " rows - " + (group.exact ? "EXACT duplicate" : "SEMANTIC duplicate")
      );
      console.log("  keep " + keeper.id + "  raw " + rawLabel(keeper) + "  " + keeper.nameFa);
      for (const row of group.rows.slice(1)) {
        console.log("  move " + row.id + "  raw " + rawLabel(row) + "  " + row.nameFa + "  -> planned code " + planned[planIndex++]);
      }
    }

    console.log("");
    console.log("No changes written (dry run). Re-run with --apply to renumber the 'move' rows.");
    return;
  }

  const changes = await applyGroups(groups);
  console.log("");
  for (const change of changes) {
    console.log("renumbered " + change.id + "  " + change.nameFa + "  " + JSON.stringify(change.from) + " -> " + JSON.stringify(change.to));
  }

  const remaining = buildGroups(
    await prisma.medication.findMany({ select: { id: true, nameFa: true, boxNumber: true } })
  );
  console.log("");
  console.log("Applied " + changes.length + " renumbering(s) in one transaction.");
  if (remaining.length > 0) {
    console.error("ERROR: " + remaining.length + " duplicate group(s) still remain after the transaction.");
    process.exitCode = 1;
    return;
  }
  console.log("Verified: no duplicate boxNumber groups remain (normalized).");
  console.log("Next step: npx prisma db push  (adds the unique index).");
}

main()
  .catch((error) => {
    console.error("boxNumber dedupe failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
