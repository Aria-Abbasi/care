// Isolated V2.2.0 Medical Documents backend, storage, RBAC, search, reports, and audit test suite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import sharp from "sharp";

import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/auth";
import {
  getMedicalDocsDir,
  normalizeMedicalSearch,
  validateExternalUrl,
} from "../src/lib/medicalDocuments";
import { middleware } from "../src/middleware";
import {
  GET as getDocs,
  POST as postDocs,
} from "../src/app/api/medical-documents/route";
import {
  GET as getDocById,
  PATCH as patchDocById,
  DELETE as deleteDocById,
} from "../src/app/api/medical-documents/[id]/route";
import { PATCH as patchDocStatus } from "../src/app/api/medical-documents/[id]/status/route";
import { POST as postDocRestore } from "../src/app/api/medical-documents/[id]/restore/route";
import {
  POST as postAttachments,
  PATCH as patchAttachments,
} from "../src/app/api/medical-documents/[id]/attachments/route";
import { DELETE as deleteAttachment } from "../src/app/api/medical-documents/[id]/attachments/[attachmentId]/route";
import { GET as getAttachmentFile } from "../src/app/api/medical-documents/attachments/[attachmentId]/file/route";
import {
  GET as getReferences,
  POST as postReference,
  PATCH as patchReference,
} from "../src/app/api/medical-documents/references/route";
import { GET as getReports } from "../src/app/api/medical-documents/reports/route";

let checks = 0;
function eq(actual: unknown, expected: unknown, reason: string) {
  assert.deepEqual(actual, expected, reason);
  checks++;
}
function ok(condition: unknown, reason: string) {
  assert.ok(condition, reason);
  checks++;
}

function buildSyntheticPdf(pageCount = 3): Buffer {
  const pages = Array.from({ length: pageCount }, (_, i) => {
    const objNum = 3 + i;
    return `${objNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`;
  }).join("");
  const pdf =
    `%PDF-1.4\n` +
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n` +
    `2 0 obj\n<< /Type /Pages /Count ${pageCount} >>\nendobj\n` +
    pages +
    `trailer\n<< /Root 1 0 R >>\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function run() {
  const dbUrl = process.env.DATABASE_URL || "";
  assert(
    dbUrl.startsWith("file:/tmp/") && realpathSync(dbUrl.slice(5)).startsWith("/tmp/"),
    "Requires disposable /tmp test database"
  );

  // 1. Unit checks: storage safety, normalization, external URL validation
  {
    const prevDir = process.env.CARE_MEDICAL_DOCS_DIR;
    process.env.CARE_MEDICAL_DOCS_DIR = path.resolve("public/evil-docs");
    let threw = false;
    try {
      getMedicalDocsDir();
    } catch {
      threw = true;
    } finally {
      if (prevDir === undefined) delete process.env.CARE_MEDICAL_DOCS_DIR;
      else process.env.CARE_MEDICAL_DOCS_DIR = prevDir;
    }
    ok(threw, "getMedicalDocsDir rejects paths inside public/");

    eq(
      normalizeMedicalSearch("دكتر كريمي — سی‌تی‌اسکن ۱۴۰۵"),
      "دکتر کریمی — سی تی اسکن 1405",
      "normalizeMedicalSearch unifies Arabic kaf/yeh, ZWNJ, and Persian digits"
    );

    eq(
      validateExternalUrl("  https://pacs.example.com/study?id=42  "),
      "https://pacs.example.com/study?id=42",
      "validateExternalUrl accepts valid https URL"
    );
    eq(validateExternalUrl("   "), null, "validateExternalUrl trims empty string to null");

    for (const bad of ["javascript:alert(1)", "data:text/html,<h1>x</h1>", "file:///etc/passwd", "not-a-url"]) {
      let failed = false;
      try {
        validateExternalUrl(bad);
      } catch {
        failed = true;
      }
      ok(failed, `validateExternalUrl rejects ${bad}`);
    }
  }

  // 2. Users setup
  const suffix = crypto.randomUUID().slice(0, 8);
  const mkUser = async (role: "ADMIN" | "NURSE" | "VIEWER", fullName: string) => {
    const row = await prisma.user.create({
      data: {
        username: `${role.toLowerCase()}_med_${suffix}_${Math.random().toString(36).slice(2, 6)}`,
        role,
        passwordHash: "x",
        fullName,
      },
    });
    return { ...row, token: await signToken({ ...row, role }, row.updatedAt) };
  };

  const admin = await mkUser("ADMIN", "مدیر ارشد");
  const nurse = await mkUser("NURSE", "پرستار شیفت");
  const viewer = await mkUser("VIEWER", "عضو خانواده");

  const reqJson = (urlPath: string, token: string, method = "GET", body?: unknown) =>
    new NextRequest(`http://localhost${urlPath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const reqForm = (urlPath: string, token: string, formData: FormData) =>
    new NextRequest(`http://localhost${urlPath}`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });

  // 3. References seeding & dynamic CRUD
  const refRes = await getReferences(reqJson("/api/medical-documents/references", admin.token));
  eq(refRes.status, 200, "ADMIN can fetch references");
  const refData = await refRes.json();
  eq(refData.types.length, 11, "11 initial MedicalDocumentTypes seeded");
  eq(refData.bodyParts.length, 16, "16 initial BodyParts seeded");
  ok(refData.limits.maxPdfMb > 0 && refData.limits.maxImageMb > 0, "limits returned");

  const ctType = refData.types.find((t: { slug: string }) => t.slug === "ct-scan");
  const bloodType = refData.types.find((t: { slug: string }) => t.slug === "blood-test");
  const earPart = refData.bodyParts.find((b: { name: string }) => b.name === "گوش");
  const heartPart = refData.bodyParts.find((b: { name: string }) => b.name === "قلب");
  ok(Boolean(ctType && bloodType && earPart && heartPart), "initial types & bodyParts exist");

  // Create dynamic doctor, medical center, custom type, custom body part
  const docCreateDr = await postReference(
    reqJson("/api/medical-documents/references", admin.token, "POST", {
      kind: "doctor",
      name: "دکتر کریمی",
      specialty: "قلب و عروق",
    })
  );
  eq(docCreateDr.status, 201, "ADMIN creates doctor");
  const doctorKarimi = (await docCreateDr.json()).item;

  // Duplicate doctor check (Arabic kaf/yeh collision!)
  const dupDr = await postReference(
    reqJson("/api/medical-documents/references", admin.token, "POST", {
      kind: "doctor",
      name: "دكتر كريمي",
    })
  );
  eq(dupDr.status, 409, "duplicate doctor name (Arabic/Persian normalized) returns 409");

  const centerCreateRes = await postReference(
    reqJson("/api/medical-documents/references", admin.token, "POST", {
      kind: "center",
      name: "بیمارستان دی",
      city: "تهران",
    })
  );
  eq(centerCreateRes.status, 201, "ADMIN creates medical center");
  const centerDay = (await centerCreateRes.json()).item;

  const customTypeRes = await postReference(
    reqJson("/api/medical-documents/references", admin.token, "POST", {
      kind: "type",
      name: "نوار عصب و عضله",
      requiresBodyPart: true,
    })
  );
  eq(customTypeRes.status, 201, "ADMIN creates custom document type");
  const customType = (await customTypeRes.json()).item;

  const customBpRes = await postReference(
    reqJson("/api/medical-documents/references", admin.token, "POST", {
      kind: "bodyPart",
      name: "شانه راست",
    })
  );
  eq(customBpRes.status, 201, "ADMIN creates custom body part");
  const customBp = (await customBpRes.json()).item;

  // 4. Full CRUD with all 20 fields + Jalali date + mixed RTL/LTR extractedText + multi-body-parts
  const mixedExtractedText =
    "گزارش سی‌تی‌اسکن گوش و قلب\n" +
    "Findings: No acute intracranial hemorrhage. EF = 55%.\n" +
    "توصیه پزشک: پیگیری ۳ ماه بعد (1405/05/10).";

  const createCtRes = await postDocs(
    reqJson("/api/medical-documents", admin.token, "POST", {
      documentDate: "۱۴۰۵/۰۲/۱۵",
      status: "CURRENT",
      documentTypeId: ctType.id,
      doctorId: doctorKarimi.id,
      medicalCenterId: centerDay.id,
      bodyPartIds: [earPart.id, heartPart.id],
      description: "سی‌تی‌اسکن کامل گوش میانی و عروق قلب",
      extractedText: mixedExtractedText,
      internalNotes: "SECRET_INTERNAL_NOTE_ONLY_ADMIN_9911",
      physicalLocation: "کمد ۲ - پوشه آبی",
      deliveredToDoctorAt: "1405/02/16",
      returnedFromDoctorAt: "1405/02/18",
      isPinned: true,
      externalUrl: "https://pacs.dayhospital.ir/studies/12345",
      hasCd: true,
      hasFilm: true,
      hasPrintedReport: true,
      physicalMaterialsNote: "یک عدد CD به همراه دو کلیشه فیلم",
    })
  );
  eq(createCtRes.status, 201, "POST full 20-field CT document succeeds");
  const ctDoc = (await createCtRes.json()).document;
  ok(/^DOC-\d{4}-\d{4}$/.test(ctDoc.registrationNumber), "auto-generated registrationNumber format");
  eq(ctDoc.bodyParts.length, 2, "CT document links 2 body parts (Ear + Heart)");
  eq(ctDoc.extractedText, mixedExtractedText, "mixed RTL/LTR extractedText preserved verbatim");
  eq(ctDoc.internalNotes, "SECRET_INTERNAL_NOTE_ONLY_ADMIN_9911", "ADMIN sees internalNotes");
  eq(ctDoc.hasCd, true, "hasCd persisted");
  eq(ctDoc.hasFilm, true, "hasFilm persisted");
  eq(ctDoc.hasPrintedReport, true, "hasPrintedReport persisted");
  eq(ctDoc.isPinned, true, "isPinned persisted");
  eq(ctDoc.externalUrl, "https://pacs.dayhospital.ir/studies/12345", "externalUrl persisted");
  eq(ctDoc.documentDateJalali, "۱۴۰۵/۰۲/۱۵", "Jalali documentDate round-trips cleanly");

  // Blood test with NO body parts (optional body part!)
  const createBloodRes = await postDocs(
    reqJson("/api/medical-documents", admin.token, "POST", {
      documentDate: "2026-04-20",
      documentTypeId: bloodType.id,
      description: "آزمایش کامل خون CBC و HbA1c",
      bodyPartIds: [],
    })
  );
  eq(createBloodRes.status, 201, "Blood test with 0 bodyParts succeeds");
  const bloodDoc = (await createBloodRes.json()).document;
  eq(bloodDoc.bodyParts.length, 0, "Blood test has 0 bodyParts");
  eq(bloodDoc.status, "CURRENT", "default status is CURRENT");

  // Invalid externalUrl rejected on POST
  const badUrlRes = await postDocs(
    reqJson("/api/medical-documents", admin.token, "POST", {
      documentTypeId: bloodType.id,
      externalUrl: "javascript:alert(1)",
    })
  );
  eq(badUrlRes.status, 400, "javascript: externalUrl rejected with 400");

  // Deactivate doctorKarimi and customType -> historical ctDoc stays intact!
  const deactDr = await patchReference(
    reqJson("/api/medical-documents/references", admin.token, "PATCH", {
      kind: "doctor",
      id: doctorKarimi.id,
      isActive: false,
    })
  );
  eq(deactDr.status, 200, "ADMIN can deactivate doctor");
  const deactType = await patchReference(
    reqJson("/api/medical-documents/references", admin.token, "PATCH", {
      kind: "type",
      id: customType.id,
      name: "نوار عصب و عضله (EMG)",
      isActive: false,
    })
  );
  eq(deactType.status, 200, "ADMIN can edit and deactivate custom type");
  eq((await deactType.json()).item.name, "نوار عصب و عضله (EMG)", "custom type renamed");

  const ctAfterDeact = await (
    await getDocById(reqJson(`/api/medical-documents/${ctDoc.id}`, admin.token), {
      params: Promise.resolve({ id: ctDoc.id }),
    })
  ).json();
  eq(ctAfterDeact.document.doctor.name, "دکتر کریمی", "deactivated doctor preserved on historical doc");
  eq(ctAfterDeact.document.doctor.isActive, false, "historical doc reflects doctor isActive=false");

  // 5. Concurrent registrationNumber generation (10 parallel POSTs -> 10 unique sequential regNos)
  const parallelResponses = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      postDocs(
        reqJson("/api/medical-documents", admin.token, "POST", {
          documentTypeId: bloodType.id,
          description: `تست همزمانی شماره ${idx + 1}`,
        })
      )
    )
  );
  const parallelStatuses = parallelResponses.map((r) => r.status);
  eq(
    parallelStatuses.every((s) => s === 201),
    true,
    "all 10 parallel POSTs returned 201"
  );
  const parallelDocs = await Promise.all(parallelResponses.map((r) => r.json()));
  const parallelRegNos = parallelDocs.map((d) => d.document.registrationNumber as string);
  eq(new Set(parallelRegNos).size, 10, "10 parallel POSTs produced 10 unique registration numbers");
  const seqNums = parallelRegNos
    .map((r) => Number(r.split("-")[2]))
    .sort((a, b) => a - b);
  eq(seqNums[9] - seqNums[0], 9, "10 parallel registration numbers are strictly contiguous");

  // 6. Attachments: PDF (3 pages), PNG, JPEG + byte-for-byte SHA-256 + thumb + duplicate warning + reorder + caption + soft delete
  const pdfBuf = buildSyntheticPdf(3);
  const pdfHash = sha256Hex(pdfBuf);
  const pngBuf = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 30, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  const pngHash = sha256Hex(pngBuf);
  const jpgBuf = await sharp({
    create: { width: 640, height: 480, channels: 3, background: { r: 210, g: 90, b: 40 } },
  })
    .jpeg({ quality: 92 })
    .toBuffer();
  const jpgHash = sha256Hex(jpgBuf);

  const fdMulti = new FormData();
  fdMulti.append("files", new File([new Uint8Array(pdfBuf)], "report-3p.pdf", { type: "application/pdf" }));
  fdMulti.append("captions", "گزارش رسمی PDF");
  fdMulti.append("files", new File([new Uint8Array(pngBuf)], "scan-ear.png", { type: "image/png" }));
  fdMulti.append("captions", "اسکن گوش");
  fdMulti.append("files", new File([new Uint8Array(jpgBuf)], "scan-heart.jpg", { type: "image/jpeg" }));
  fdMulti.append("captions", "اسکن قلب");

  const uploadRes = await postAttachments(
    reqForm(`/api/medical-documents/${ctDoc.id}/attachments`, admin.token, fdMulti),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(uploadRes.status, 201, "multi-file upload (PDF + PNG + JPEG) succeeds");
  const uploadJson = await uploadRes.json();
  eq(uploadJson.attachments.length, 3, "3 attachments created");
  eq(uploadJson.duplicateWarning, null, "no duplicate warning on initial upload");

  const [pdfAtt, pngAtt, jpgAtt] = uploadJson.attachments;
  eq(pdfAtt.pageCount, 3, "PDF pageCount estimated as 3");
  eq(pdfAtt.sha256, pdfHash, "PDF sha256 matches exact input bytes");
  eq(pdfAtt.thumbUrl, null, "PDF has no image thumbUrl");
  eq(pngAtt.sha256, pngHash, "PNG sha256 matches exact input bytes");
  ok(Boolean(pngAtt.thumbUrl), "PNG generated thumbnail URL");
  eq(jpgAtt.sha256, jpgHash, "JPEG sha256 matches exact input bytes");
  ok(Boolean(jpgAtt.thumbUrl), "JPEG generated thumbnail URL");

  // Byte-for-byte download verification + security headers + Content-Disposition
  const dlPdfRes = await getAttachmentFile(
    reqJson(`/api/medical-documents/attachments/${pdfAtt.id}/file?download=1`, admin.token),
    { params: Promise.resolve({ attachmentId: pdfAtt.id }) }
  );
  eq(dlPdfRes.status, 200, "PDF download returns 200");
  eq(dlPdfRes.headers.get("content-type"), "application/pdf", "PDF content-type");
  eq(dlPdfRes.headers.get("cache-control"), "private, no-store, max-age=0", "strict Cache-Control");
  eq(dlPdfRes.headers.get("x-content-type-options"), "nosniff", "X-Content-Type-Options nosniff");
  eq(dlPdfRes.headers.get("cross-origin-resource-policy"), "same-origin", "CORP same-origin");
  eq(dlPdfRes.headers.get("content-security-policy"), "default-src 'none'; sandbox", "CSP sandbox");
  ok(
    (dlPdfRes.headers.get("content-disposition") || "").includes("attachment;"),
    "download=1 sets Content-Disposition attachment"
  );
  const dlPdfBytes = Buffer.from(await dlPdfRes.arrayBuffer());
  eq(sha256Hex(dlPdfBytes), pdfHash, "downloaded PDF matches SHA-256 byte-for-byte");

  // Verify PNG original bytes untouched AND thumbnail is valid WebP <= 480px
  const dlPngRes = await getAttachmentFile(
    reqJson(`/api/medical-documents/attachments/${pngAtt.id}/file`, viewer.token),
    { params: Promise.resolve({ attachmentId: pngAtt.id }) }
  );
  eq(dlPngRes.status, 200, "VIEWER can download active PNG attachment");
  const dlPngBytes = Buffer.from(await dlPngRes.arrayBuffer());
  eq(sha256Hex(dlPngBytes), pngHash, "original PNG preserved byte-for-byte despite thumbnail generation");

  const thumbRes = await getAttachmentFile(
    reqJson(`/api/medical-documents/attachments/${pngAtt.id}/file?thumb=1`, viewer.token),
    { params: Promise.resolve({ attachmentId: pngAtt.id }) }
  );
  eq(thumbRes.status, 200, "PNG thumbnail served with 200");
  eq(thumbRes.headers.get("content-type"), "image/webp", "thumbnail content-type is image/webp");
  const thumbMeta = await sharp(Buffer.from(await thumbRes.arrayBuffer())).metadata();
  eq(thumbMeta.format, "webp", "thumbnail decodes as valid WebP");
  ok((thumbMeta.width || 999) <= 480 && (thumbMeta.height || 999) <= 480, "thumbnail <= 480px");

  // Duplicate SHA-256 upload: returns duplicateWarning WITHOUT discarding legitimate file
  const fdDup = new FormData();
  fdDup.append("file", new File([new Uint8Array(pdfBuf)], "report-copy.pdf", { type: "application/pdf" }));
  const dupUploadRes = await postAttachments(
    reqForm(`/api/medical-documents/${bloodDoc.id}/attachments`, admin.token, fdDup),
    { params: Promise.resolve({ id: bloodDoc.id }) }
  );
  eq(dupUploadRes.status, 201, "duplicate SHA-256 file is still saved (not discarded)");
  const dupUploadJson = await dupUploadRes.json();
  ok(Boolean(dupUploadJson.duplicateWarning), "duplicateWarning returned for matching SHA-256");
  eq(dupUploadJson.attachments.length, 1, "duplicate attachment persisted");

  // Reorder attachments & edit caption
  const reorderRes = await patchAttachments(
    reqJson(`/api/medical-documents/${ctDoc.id}/attachments`, admin.token, "PATCH", {
      order: [jpgAtt.id, pdfAtt.id, pngAtt.id],
      attachmentId: jpgAtt.id,
      caption: "اسکن قلب (نمای اول)",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(reorderRes.status, 200, "PATCH attachments reorder + caption succeeds");
  const reordered = (await reorderRes.json()).attachments;
  eq(
    reordered.map((a: { id: string }) => a.id),
    [jpgAtt.id, pdfAtt.id, pngAtt.id],
    "attachments reordered accurately"
  );
  eq(reordered[0].caption, "اسکن قلب (نمای اول)", "attachment caption updated");

  // Soft-delete attachment -> returns 404 on file download
  const delAttRes = await deleteAttachment(
    reqJson(`/api/medical-documents/${ctDoc.id}/attachments/${jpgAtt.id}`, admin.token, "DELETE", {
      reason: "تصویر تار بود",
    }),
    { params: Promise.resolve({ id: ctDoc.id, attachmentId: jpgAtt.id }) }
  );
  eq(delAttRes.status, 200, "DELETE attachment soft-deletes");
  const dlDeletedAtt = await getAttachmentFile(
    reqJson(`/api/medical-documents/attachments/${jpgAtt.id}/file`, admin.token),
    { params: Promise.resolve({ attachmentId: jpgAtt.id }) }
  );
  eq(dlDeletedAtt.status, 404, "soft-deleted attachment returns 404 on file download");

  // 7. Invalid files rejected (SVG, fake PDF, truncated PDF, fake PNG, traversal, oversized)
  const testBadUpload = async (file: File, expectedStatus: number, label: string) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await postAttachments(
      reqForm(`/api/medical-documents/${ctDoc.id}/attachments`, admin.token, fd),
      { params: Promise.resolve({ id: ctDoc.id }) }
    );
    eq(res.status, expectedStatus, label);
  };

  await testBadUpload(
    new File([Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")], "evil.svg", {
      type: "image/svg+xml",
    }),
    400,
    "SVG file rejected with 400"
  );
  await testBadUpload(
    new File([Buffer.from("<html><body>not a pdf at all!</body></html>")], "fake.pdf", {
      type: "application/pdf",
    }),
    400,
    "fake PDF (HTML bytes) rejected with 400"
  );
  await testBadUpload(
    new File([Buffer.from("%PDF-1.4 truncated")], "short.pdf", { type: "application/pdf" }),
    400,
    "truncated/malformed PDF rejected with 400"
  );
  await testBadUpload(
    new File([Buffer.from("this is definitely not a png image")], "fake.png", { type: "image/png" }),
    400,
    "fake PNG rejected with 400"
  );
  await testBadUpload(
    new File([new Uint8Array(pdfBuf)], "../../etc/passwd.pdf", { type: "application/pdf" }),
    400,
    "path traversal filename rejected with 400"
  );

  // Oversized limit test
  const prevImgMb = process.env.CARE_MED_DOC_MAX_IMAGE_MB;
  process.env.CARE_MED_DOC_MAX_IMAGE_MB = "0.0001"; // ~104 bytes
  try {
    await testBadUpload(
      new File([new Uint8Array(pngBuf)], "too-big.png", { type: "image/png" }),
      413,
      "oversized image rejected with 413"
    );
  } finally {
    if (prevImgMb === undefined) delete process.env.CARE_MED_DOC_MAX_IMAGE_MB;
    else process.env.CARE_MED_DOC_MAX_IMAGE_MB = prevImgMb;
  }

  // 8. Strict RBAC Matrix (Unauthenticated, NURSE, VIEWER, ADMIN + middleware)
  eq((await getDocs(reqJson("/api/medical-documents", ""))).status, 401, "unauth GET list -> 401");

  // NURSE -> 403 on EVERY endpoint
  eq((await getDocs(reqJson("/api/medical-documents", nurse.token))).status, 403, "NURSE GET list -> 403");
  eq(
    (
      await postDocs(
        reqJson("/api/medical-documents", nurse.token, "POST", { documentTypeId: bloodType.id })
      )
    ).status,
    403,
    "NURSE POST create -> 403"
  );
  eq(
    (
      await getDocById(reqJson(`/api/medical-documents/${ctDoc.id}`, nurse.token), {
        params: Promise.resolve({ id: ctDoc.id }),
      })
    ).status,
    403,
    "NURSE GET detail -> 403"
  );
  eq(
    (
      await patchDocById(
        reqJson(`/api/medical-documents/${ctDoc.id}`, nurse.token, "PATCH", { isPinned: false }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "NURSE PATCH detail -> 403"
  );
  eq(
    (
      await deleteDocById(
        reqJson(`/api/medical-documents/${ctDoc.id}`, nurse.token, "DELETE", { reason: "test" }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "NURSE DELETE doc -> 403"
  );
  eq(
    (
      await patchDocStatus(
        reqJson(`/api/medical-documents/${ctDoc.id}/status`, nurse.token, "PATCH", { status: "DOCTOR" }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "NURSE PATCH status -> 403"
  );
  eq(
    (
      await postDocRestore(reqJson(`/api/medical-documents/${ctDoc.id}/restore`, nurse.token, "POST"), {
        params: Promise.resolve({ id: ctDoc.id }),
      })
    ).status,
    403,
    "NURSE POST restore -> 403"
  );
  eq(
    (
      await getAttachmentFile(
        reqJson(`/api/medical-documents/attachments/${pdfAtt.id}/file`, nurse.token),
        { params: Promise.resolve({ attachmentId: pdfAtt.id }) }
      )
    ).status,
    403,
    "NURSE GET file -> 403"
  );
  eq(
    (await getReferences(reqJson("/api/medical-documents/references", nurse.token))).status,
    403,
    "NURSE GET references -> 403"
  );
  eq(
    (await getReports(reqJson("/api/medical-documents/reports", nurse.token))).status,
    403,
    "NURSE GET reports -> 403"
  );

  // Middleware enforcement for NURSE
  const mwUiRes = await middleware(
    new NextRequest("http://localhost/medical-documents", {
      headers: { cookie: `care_token=${nurse.token}` },
    })
  );
  eq(mwUiRes.status, 307, "middleware redirects NURSE away from /medical-documents");
  ok(
    (mwUiRes.headers.get("location") || "").endsWith("/nurse/timeline"),
    "middleware redirects NURSE to /nurse/timeline"
  );
  const mwApiRes = await middleware(
    new NextRequest("http://localhost/api/medical-documents", {
      headers: { Authorization: `Bearer ${nurse.token}` },
    })
  );
  eq(mwApiRes.status, 403, "middleware blocks NURSE on /api/medical-documents with 403");

  // VIEWER -> read-only, internalNotes strictly stripped, trash -> 403, mutations -> 403
  const viewerListRes = await getDocs(reqJson("/api/medical-documents", viewer.token));
  eq(viewerListRes.status, 200, "VIEWER GET list -> 200");
  const viewerListJson = await viewerListRes.json();
  const viewerCtItem = viewerListJson.documents.find((d: { id: string }) => d.id === ctDoc.id);
  eq(viewerCtItem.internalNotes, null, "VIEWER list strips internalNotes to null");
  eq("trashCount" in viewerListJson.stats, false, "VIEWER stats omit trashCount");

  // VIEWER search cannot oracle internalNotes
  const viewerOracleRes = await getDocs(
    reqJson("/api/medical-documents?q=SECRET_INTERNAL_NOTE_ONLY_ADMIN_9911", viewer.token)
  );
  eq((await viewerOracleRes.json()).documents.length, 0, "VIEWER search cannot match internalNotes");

  // Update internalNotes as ADMIN then confirm VIEWER detail strips both internalNotes & history diff
  await patchDocById(
    reqJson(`/api/medical-documents/${ctDoc.id}`, admin.token, "PATCH", {
      internalNotes: "UPDATED_TOP_SECRET_8822",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  const viewerDetailRes = await getDocById(
    reqJson(`/api/medical-documents/${ctDoc.id}`, viewer.token),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(viewerDetailRes.status, 200, "VIEWER GET detail -> 200");
  const viewerDetailJson = await viewerDetailRes.json();
  eq(viewerDetailJson.document.internalNotes, null, "VIEWER detail strips internalNotes to null");
  ok(
    !JSON.stringify(viewerDetailJson.document.history).includes("UPDATED_TOP_SECRET_8822"),
    "VIEWER history diffJson does not leak internalNotes"
  );

  eq(
    (await getDocs(reqJson("/api/medical-documents?deleted=1", viewer.token))).status,
    403,
    "VIEWER GET deleted=1 trash -> 403"
  );
  eq(
    (
      await postDocs(
        reqJson("/api/medical-documents", viewer.token, "POST", { documentTypeId: bloodType.id })
      )
    ).status,
    403,
    "VIEWER POST create -> 403"
  );
  eq(
    (
      await patchDocById(
        reqJson(`/api/medical-documents/${ctDoc.id}`, viewer.token, "PATCH", { isPinned: false }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "VIEWER PATCH edit -> 403"
  );
  eq(
    (
      await deleteDocById(
        reqJson(`/api/medical-documents/${ctDoc.id}`, viewer.token, "DELETE", { reason: "nope" }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "VIEWER DELETE doc -> 403"
  );
  eq(
    (
      await patchDocStatus(
        reqJson(`/api/medical-documents/${ctDoc.id}/status`, viewer.token, "PATCH", { status: "ARCHIVED" }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    403,
    "VIEWER PATCH status -> 403"
  );
  eq(
    (
      await postReference(
        reqJson("/api/medical-documents/references", viewer.token, "POST", { kind: "doctor", name: "دکتر تست" })
      )
    ).status,
    403,
    "VIEWER POST reference -> 403"
  );
  eq(
    (await getReferences(reqJson("/api/medical-documents/references", viewer.token))).status,
    200,
    "VIEWER GET references -> 200"
  );

  // 9. Lifecycle: PIN_CHANGED, STATUS_CHANGED, ARCHIVED, RESTORED, SOFT_DELETED, Trash recovery
  const pinToggle = await patchDocById(
    reqJson(`/api/medical-documents/${bloodDoc.id}`, admin.token, "PATCH", { isPinned: true }),
    { params: Promise.resolve({ id: bloodDoc.id }) }
  );
  eq(pinToggle.status, 200, "ADMIN toggles pin");
  eq((await pinToggle.json()).document.history[0].action, "PIN_CHANGED", "pin-only edit logs PIN_CHANGED");

  const toDoctor = await patchDocStatus(
    reqJson(`/api/medical-documents/${ctDoc.id}/status`, admin.token, "PATCH", {
      status: "DOCTOR",
      deliveredToDoctorAt: "1405/02/20",
      reason: "تحویل به مطب دکتر کریمی",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(toDoctor.status, 200, "status -> DOCTOR succeeds");
  const toDoctorJson = await toDoctor.json();
  eq(toDoctorJson.document.status, "DOCTOR", "status updated to DOCTOR");
  eq(toDoctorJson.document.history[0].action, "STATUS_CHANGED", "logged STATUS_CHANGED");

  const toArchived = await patchDocStatus(
    reqJson(`/api/medical-documents/${ctDoc.id}/status`, admin.token, "PATCH", {
      status: "ARCHIVED",
      reason: "پایان درمان و بایگانی",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(toArchived.status, 200, "status -> ARCHIVED succeeds");
  const archDoc = (await toArchived.json()).document;
  ok(Boolean(archDoc.archivedAt), "archivedAt populated");
  eq(archDoc.history[0].action, "ARCHIVED", "logged ARCHIVED");

  const restoreArch = await postDocRestore(
    reqJson(`/api/medical-documents/${ctDoc.id}/restore`, admin.token, "POST", {
      reason: "نیاز مجدد به بررسی",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(restoreArch.status, 200, "restore from archive succeeds");
  eq((await restoreArch.json()).document.status, "CURRENT", "restored archive returns to CURRENT");

  // Soft-delete validation & trash flow
  eq(
    (
      await deleteDocById(
        reqJson(`/api/medical-documents/${ctDoc.id}`, admin.token, "DELETE", { reason: "a" }),
        { params: Promise.resolve({ id: ctDoc.id }) }
      )
    ).status,
    400,
    "soft-delete requires reason >= 2 chars"
  );

  const softDelRes = await deleteDocById(
    reqJson(`/api/medical-documents/${ctDoc.id}`, admin.token, "DELETE", {
      reason: "حذف موقت جهت تست سطل زباله",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(softDelRes.status, 200, "soft-delete succeeds with valid reason");

  // While soft-deleted: VIEWER gets 404, file download gets 404, ADMIN sees it in deleted=1
  eq(
    (
      await getDocById(reqJson(`/api/medical-documents/${ctDoc.id}`, viewer.token), {
        params: Promise.resolve({ id: ctDoc.id }),
      })
    ).status,
    404,
    "VIEWER gets 404 on soft-deleted doc"
  );
  eq(
    (
      await getAttachmentFile(
        reqJson(`/api/medical-documents/attachments/${pdfAtt.id}/file`, admin.token),
        { params: Promise.resolve({ attachmentId: pdfAtt.id }) }
      )
    ).status,
    404,
    "attachment of soft-deleted doc returns 404"
  );
  const trashRes = await getDocs(reqJson("/api/medical-documents?deleted=1", admin.token));
  const trashJson = await trashRes.json();
  ok(
    trashJson.documents.some((d: { id: string }) => d.id === ctDoc.id),
    "ADMIN sees soft-deleted doc in deleted=1 trash"
  );

  // Restore from trash -> active & downloadable again
  const restoreTrash = await postDocRestore(
    reqJson(`/api/medical-documents/${ctDoc.id}/restore`, admin.token, "POST", {
      reason: "بازیابی از سطل زباله",
    }),
    { params: Promise.resolve({ id: ctDoc.id }) }
  );
  eq(restoreTrash.status, 200, "restore from trash succeeds");
  eq(
    (
      await getAttachmentFile(
        reqJson(`/api/medical-documents/attachments/${pdfAtt.id}/file`, admin.token),
        { params: Promise.resolve({ attachmentId: pdfAtt.id }) }
      )
    ).status,
    200,
    "restored doc attachment downloadable again"
  );

  // Verify rich audit history trail
  const detailFull = await (
    await getDocById(reqJson(`/api/medical-documents/${ctDoc.id}`, admin.token), {
      params: Promise.resolve({ id: ctDoc.id }),
    })
  ).json();
  const actions = new Set(detailFull.document.history.map((h: { action: string }) => h.action));
  for (const expectedAction of [
    "CREATED",
    "UPDATED",
    "STATUS_CHANGED",
    "ARCHIVED",
    "RESTORED",
    "SOFT_DELETED",
    "ATTACHMENT_ADDED",
    "ATTACHMENT_REMOVED",
  ]) {
    ok(actions.has(expectedAction), `history contains ${expectedAction}`);
  }

  // 10. Search, normalization, multi-filters, and sorting
  const arabicSearch = await (
    await getDocs(reqJson(`/api/medical-documents?q=${encodeURIComponent("دكتر كريمي")}`, viewer.token))
  ).json();
  ok(
    arabicSearch.documents.some((d: { id: string }) => d.id === ctDoc.id),
    "Arabic kaf/yeh search matches Persian doctor name"
  );

  const persianDigitReg = ctDoc.registrationNumber.replace(/\d/g, (d: string) => "۰۱۲۳۴۵۶۷۸۹"[+d]);
  const regSearch = await (
    await getDocs(reqJson(`/api/medical-documents?regNo=${encodeURIComponent(persianDigitReg)}`, viewer.token))
  ).json();
  eq(regSearch.documents.length, 1, "regNo filter matches Persian-digit registration number");
  eq(regSearch.documents[0].id, ctDoc.id, "regNo filter returned exact CT doc");

  const transSearch = await (
    await getDocs(
      reqJson(
        `/api/medical-documents?hasTranslation=1&q=${encodeURIComponent("intracranial")}`,
        viewer.token
      )
    )
  ).json();
  eq(transSearch.documents.length, 1, "extractedText English term + hasTranslation=1 filter matches");

  const multiFilter = await (
    await getDocs(
      reqJson(
        `/api/medical-documents?typeId=${ctType.id}&doctorId=${doctorKarimi.id}&centerId=${centerDay.id}&bodyPartIds=${earPart.id}&hasCd=1&hasFilm=1&hasAttachments=1&hasExternalUrl=1&pinned=1`,
        viewer.token
      )
    )
  ).json();
  eq(multiFilter.documents.length, 1, "combined multi-filter narrows to exact CT doc");

  const sortedOldest = await (
    await getDocs(reqJson("/api/medical-documents?sort=oldest&pinnedFirst=0&pageSize=50", admin.token))
  ).json();
  ok(sortedOldest.documents.length >= 12, "list returns all created docs with pagination");
  eq(
    new Date(sortedOldest.documents[0].documentDate).getTime() <=
      new Date(sortedOldest.documents[sortedOldest.documents.length - 1].documentDate).getTime(),
    true,
    "sort=oldest orders chronologically ascending"
  );

  // 11. Reports API grouping & presentation mode
  const repByDoctor = await (
    await getReports(reqJson("/api/medical-documents/reports?groupBy=doctor", admin.token))
  ).json();
  ok(
    repByDoctor.groups.some((g: { key: string }) => g.key === doctorKarimi.id),
    "report groupBy=doctor contains دکتر کریمی group"
  );
  const adminCtInRep = repByDoctor.documents.find((d: { id: string }) => d.id === ctDoc.id);
  eq(adminCtInRep.internalNotes, "UPDATED_TOP_SECRET_8822", "ADMIN report without presentation shows internalNotes");

  // Presentation mode hides internalNotes EVEN FOR ADMIN!
  const repPresentation = await (
    await getReports(
      reqJson(`/api/medical-documents/reports?groupBy=bodyPart&ids=${ctDoc.id},${bloodDoc.id}&presentation=1`, admin.token)
    )
  ).json();
  eq(repPresentation.summary.totalDocuments, 2, "report ids filter selects exactly 2 documents");
  eq(repPresentation.presentation, true, "presentation flag echoed");
  ok(
    repPresentation.documents.every((d: { internalNotes: unknown }) => d.internalNotes === null),
    "presentation=1 strips internalNotes even for ADMIN"
  );
  const bpGroupKeys = repPresentation.groups.map((g: { key: string }) => g.key);
  ok(bpGroupKeys.includes(earPart.id) && bpGroupKeys.includes(heartPart.id), "CT doc appears under both Ear and Heart bodyPart groups");
  ok(bpGroupKeys.includes("__none__"), "Blood test appears under general/no-body-part group");

  const repByType = await (
    await getReports(reqJson("/api/medical-documents/reports?groupBy=type", viewer.token))
  ).json();
  ok(repByType.groups.length >= 2, "VIEWER report groupBy=type returns groups");
  ok(
    repByType.documents.every((d: { internalNotes: unknown }) => d.internalNotes === null),
    "VIEWER report strips internalNotes"
  );

  const repByCenter = await (
    await getReports(reqJson("/api/medical-documents/reports?groupBy=center", viewer.token))
  ).json();
  ok(
    repByCenter.groups.some((g: { key: string }) => g.key === centerDay.id),
    "report groupBy=center includes بیمارستان دی"
  );

  // 12. Verify read-only Python attachment audit script
  const auditOut = execFileSync("python3", ["scripts/audit_attachments.py", dbUrl.slice(5)], {
    encoding: "utf-8",
    env: process.env,
  });
  const auditReport = JSON.parse(auditOut);
  eq(auditReport.ok, true, "audit_attachments.py reports ok=true");
  eq(auditReport.counts.totalDbAttachments, 4, "audit sees all 4 DB attachments (3 active + 1 soft-deleted)");
  eq(auditReport.counts.activeAttachments, 3, "audit counts 3 active attachments");
  eq(auditReport.counts.missingFiles, 0, "audit finds 0 missing files");
  eq(auditReport.counts.sha256Mismatches, 0, "audit finds 0 SHA-256 mismatches");
  eq(auditReport.counts.orphanedDiskFiles, 0, "audit finds 0 orphaned disk files");
  ok(auditReport.storageBytes.total > 0, "audit reports positive total storage bytes");

  // Keep customBp referenced in an assertion so lint has zero unused vars
  ok(Boolean(customBp.id), "custom bodyPart created with valid id");

  console.log(`V2.2.0 Medical Documents tests passed (${checks} assertions)`);
}

run()
  .catch((err) => {
    console.error("V2.2.0 Medical Documents test failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
