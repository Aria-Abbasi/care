import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { signToken, type AuthUser } from "../src/lib/auth";
import { GET, POST } from "../src/app/api/medical-documents/route";
import { GET as detail } from "../src/app/api/medical-documents/[id]/route";
import { GET as report } from "../src/app/api/medical-documents/reports/route";
import { parseTehranBoundaryDate } from "../src/lib/medicalDocuments";
import { isoToJalali } from "../src/lib/jalali";

async function run() {
  const url = process.env.DATABASE_URL || "";
  assert(url.startsWith("file:/tmp/care-tests.") && realpathSync(url.slice(5)).startsWith("/tmp/care-tests."));
  const tokens = new Map<string, string>();
  for (const role of ["ADMIN", "NURSE", "VIEWER"] as AuthUser["role"][]) {
    const user = await prisma.user.create({
      data: { id: role, username: role, role, fullName: role, passwordHash: "unused" },
    });
    tokens.set(role, await signToken({ ...user, role }, user.updatedAt));
  }
  function request(query = "", role = "ADMIN") {
    return new NextRequest("http://localhost/api/medical-documents?" + query, {
      headers: { authorization: "Bearer " + tokens.get(role) },
    });
  }
  async function list(query = "", role = "ADMIN") {
    const result = await GET(request(query, role));
    assert.equal(result.status, 200);
    return result.json();
  }
  assert.equal((await GET(request("", "none"))).status, 401);
  assert.equal((await GET(request("", "NURSE"))).status, 403);
  assert.equal((await GET(request("deleted=true", "VIEWER"))).status, 403);
  assert.equal((await GET(request("", "VIEWER"))).status, 403);
  assert.equal((await POST(request("", "VIEWER"))).status, 403);
  assert.equal((await report(request("", "VIEWER"))).status, 403);
  assert.equal(isoToJalali("2026-10-01"), "۱۴۰۵/۰۷/۰۹");
  for (const input of ["2026-10-01", "۱۴۰۵/۰۷/۰۹", "1405-07-09"]) {
    assert.equal(parseTehranBoundaryDate(input, "start")?.toISOString(), "2026-09-30T20:30:00.000Z");
    assert.equal(parseTehranBoundaryDate(input, "end")?.toISOString(), "2026-10-01T20:29:59.999Z");
  }
  for (const handler of [GET, report]) {
    for (const query of [
      "docDateFrom=1404/12/31", "docDateTo=1404-12-31", "createdFrom=2026-02-29",
      "updatedTo=garbage", "createdFrom=2026-12-12&createdTo=2026-11-12",
    ]) {
      assert.equal((await handler(request(query))).status, 400, query);
    }
    assert.equal((await handler(request("docDateFrom=2026-10-01&docDateTo=۱۴۰۵/۰۷/۰۹"))).status, 200);
  }

  await prisma.medicalDocumentType.create({ data: { id: "type", name: "گزارش", slug: "report" } });
  const date = new Date();
  await prisma.medicalDocument.createMany({
    data: Array.from({ length: 105 }, (_, i) => ({
      id: String(i).padStart(3, "0"), registrationNumber: "DOC-" + String(i).padStart(4, "0"),
      documentTypeId: "type", documentDate: date, createdAt: date,
      createdById: "ADMIN", status: "CURRENT", isPinned: i === 103, deletedAt: i === 104 ? date : null,
      extractedText: i === 102 ? "مغز" : " \t\n", internalNotes: i === 102 ? "sensitive" : null,
    })),
  });
  await prisma.medicalDocument.update({
    where: { id: "102" },
    data: {
      attachments: { create: [false, true].map(deleted => ({
        originalName: deleted ? "hidden.pdf" : "scan.pdf", caption: "عكس‌برداري",
        storageKey: String(deleted), sizeBytes: 120, mimeType: "application/pdf",
        sha256: "hash", uploadedById: "ADMIN", deletedAt: deleted ? date : null,
      })) },
      history: { create: ["invalid sensitive", '{"nested":{"internalNotes":"sensitive"}}'].map(diffJson =>
        ({ diffJson, actorId: "ADMIN", action: "UPDATED" })) },
    },
  });
  const first = await list("pageSize=2");
  assert.deepEqual(first.documents.map((doc: {id: string}) => doc.id), ["103", "000"]);
  assert.deepEqual(first.pagination, { page: 1, pageSize: 2, total: 104, totalPages: 52 });
  assert.deepEqual(first.stats, { total: 104, current: 104, archived: 0, doctor: 0, pinned: 1, withAttachments: 1, withTranslation: 1, trashCount: 1 });
  assert.equal((await list("pageSize=2&page=2")).documents[0].id, "001");
  assert.equal((await list("pageSize=100&page=2&q=گزارش")).documents.length, 4);
  assert.equal((await list("pageSize=100&page=2&sort=type")).documents.length, 4);
  for (const query of ["q=عکسبرداری", "q=scan", "regNo=۰۱۰۲", "q=مغز", "hasAttachments=true", "hasTranslation=true"]) {
    const page = await list(query + "&presentation=true");
    assert.equal(page.pagination.total, 1, query);
    assert.equal(page.documents[0].id, "102");
    assert.equal(page.documents[0].attachmentCount, 1);
    assert.equal(page.documents[0].internalNotes, null);
  }
  assert.equal((await list("hasAttachments=false")).pagination.total, 103);
  assert.equal((await list("q=hidden")).pagination.total, 0);
  assert.equal((await list("q=sensitive&presentation=true")).pagination.total, 0);
  assert.equal((await list("q=sensitive&presentation=true", "ADMIN")).pagination.total, 0);
  assert.equal((await list("q=sensitive", "ADMIN")).pagination.total, 1);
  assert.equal((await list("deleted=true", "ADMIN")).stats.trashCount, 1);
  const response = await detail(request("presentation=true"), { params: Promise.resolve({ id: "102" }) });
  assert.equal(response.status, 200);
  assert.equal((await response.text()).includes("sensitive"), false);
  console.log("✓ Medical document pagination, search, stats and permissions");
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
