import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";
import { createCanvas } from "@napi-rs/canvas";
import { renderReport } from "../src/lib/reportPdf";
import { NextRequest } from "next/server";
import { GET, POST } from "../src/app/api/hr/route";
import { signToken } from "../src/lib/session";

async function test() {
  const { run, personId, emp, other } = await fixture();

  // Legacy monthly salary action is rejected and legacy rows are never silently converted
  await assert.rejects(
    run("salary", { effective: "1403/01/01", base: "50000000" }),
  );
  await db.salaryConfig.create({
    data: {
      personId,
      effective: "2024-03-20",
      base: 500000000n,
      allowances: 0n,
      bonus: 0n,
      other: 0n,
      deductions: 0n,
      actor: "legacy-admin",
    },
  });
  await assert.rejects(
    run("draft", { month: "1403-01" }),
    (err: unknown) => (err as { code?: string })?.code === "LEGACY_SALARY_REVIEW_REQUIRED",
  );

  // Register effective daily salary rate: 2,000,000 toman/day (= 20,000,000 rials/day)
  await assert.rejects(
    run("dailyRate", { effective: "1403/01/01", dailyRate: "2000000" }, emp),
  );
  await run("dailyRate", {
    effective: "1403/01/01",
    dailyRate: "2,000,000",
    monthlyAllowance: "500,000",
    monthlyDeduction: "100,000",
    explanation: "نرخ پایه روزانه ۱۴۰۳",
  });

  await run("bank", {
    bank: "test",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
  });

  // Approved 1-day leave in Farvardin 1403 (31-day month -> 30 payable days!)
  await run(
    "leave",
    { start: "1403/01/15", end: "1403/01/15", explanation: "مرخصی یک روزه" },
    emp,
  );
  const leaveReq = await db.hrRequest.findFirstOrThrow({
    where: { status: "PENDING" },
  });
  await run("approve", { target: leaveReq.id });

  // Advance & loan requests in Toman (100,000 toman each, 80,000 disbursed in Farvardin 1403)
  for (const kind of ["advance", "loan"]) {
    await run(
      kind,
      { amount: "100,000", installment: "30,000", explanation: "need" },
      emp,
    );
    const r = await db.hrRequest.findFirstOrThrow({
      where: { status: "PENDING" },
    });
    await run("approve", { target: r.id });
    await run("pay", {
      target: r.id,
      kind,
      reference: kind,
      title: kind,
      date: "1403/01/20",
      location: "office",
      amount: "80,000",
    });
  }

  // Future Jalali month rejected
  await assert.rejects(run("draft", { month: "1499-12" }));
  // Draft Farvardin 1403 (31 calendar days, 1 approved leave -> 30 payable days)
  const month = "1403-01";
  await run("draft", { month });
  await assert.rejects(run("draft", { month }));

  const r = await db.payrollRecord.findFirstOrThrow();
  const target = r.id;
  assert.equal(r.payableDays, 30);
  assert.equal(r.leaveDays, 1);
  // Gross = 30 * 2,000,000 + 500,000 = 60,500,000 toman = 605,000,000 rials
  assert.equal(r.gross, 605_000_000n);
  // Advances = 80,000 toman = 800,000 rials; Loans = 30,000 toman = 300,000 rials; Deductions = 100,000 toman = 1,000,000 rials
  assert.equal(r.advances, 800_000n);
  assert.equal(r.loans, 300_000n);
  assert.equal(r.deductions, 1_000_000n);
  assert.equal(r.net, 605_000_000n - 800_000n - 300_000n - 1_000_000n);

  // Employee cannot see DRAFT payroll
  assert.equal((await profile(emp, ""))?.payroll.length, 0);
  await assert.rejects(run("finalize", { target }));
  await run("review", { target });
  await assert.rejects(run("deleteDraft", { target }));
  await assert.rejects(run("finalize", { target }, emp));
  await run("finalize", { target });

  const snap = await db.payslipSnapshot.findFirstOrThrow();
  assert(snap.content.includes("تومان"), "Snapshot must be labeled in Toman");
  assert(snap.content.includes("فروردین ۱۴۰۳"), "Snapshot must use Jalali period");
  assert(snap.content.includes("٬"), "Snapshot must format numbers with Persian grouping");

  // Cannot inject daily rate inside finalized period
  await assert.rejects(
    run("dailyRate", { effective: "1403/01/15", dailyRate: "3000000" }),
  );
  // Cannot submit leave overlapping finalized period (must use adjustment!)
  await assert.rejects(
    run(
      "leave",
      { start: "1403/01/25", end: "1403/01/25", explanation: "late leave" },
      emp,
    ),
  );
  // Record explicit auditable late leave adjustment in Ordibehesht 1403 (1403-02)
  await run("adjustment", {
    month: "1403-02",
    kind: "LATE_LEAVE_DEDUCTION",
    amount: "2,000,000",
    explanation: "کسر یک روز مرخصی معوق فروردین ۱۴۰۳",
    referencePayrollId: target,
  });

  // Mid-month daily rate change in Ordibehesht 1403 (31 days):
  // Days 1..15 at 2,000,000 toman (15 days = 30,000,000), days 16..31 at 2,500,000 toman (16 days = 40,000,000)
  await run("dailyRate", {
    effective: "1403/02/16",
    dailyRate: "2,500,000",
    monthlyAllowance: "0",
    monthlyDeduction: "0",
    explanation: "افزایش میانه ماه",
  });
  await run("settle", { target, paidDate: "1403/02/05", location: "دفتر" });
  await assert.rejects(
    run("settle", { target, paidDate: "1403/02/06", location: "other" }),
  );

  await run("draft", { month: "1403-02" });
  const next = await db.payrollRecord.findFirstOrThrow({
    where: { month: "1403-02" },
  });
  assert.equal(next.payableDays, 31);
  // Gross = 15*2M + 16*2.5M = 70M toman = 700,000,000 rials
  assert.equal(next.gross, 700_000_000n);
  // Deductions = 2M late leave adjustment = 20,000,000 rials; loan = 30,000 toman = 300,000 rials
  assert.equal(next.deductions, 20_000_000n);
  assert.equal(next.loans, 300_000n);
  assert.equal(next.net, 700_000_000n - 20_000_000n - 300_000n);

  // Retroactive termination before existing payroll or daily rate is rejected
  await assert.rejects(
    run("terminate", { effective: "1403/01/15", explanation: "retro" }),
  );
  // Draft can be deleted cleanly before review
  await run("deleteDraft", { target: next.id });
  assert.equal(
    await db.payrollRecord.findUnique({ where: { id: next.id } }),
    null,
  );
  // Edit start date past existing daily rate/payroll is rejected
  await assert.rejects(
    run("edit", {
      firstName: "نام",
      lastName: "تست",
      birth: "1368/10/11",
      start: "1403/02/01",
    }),
  );

  // Historical payslip remains immutable
  assert.equal(
    (await profile(emp, ""))?.payroll[0].snapshot?.content,
    snap.content,
  );

  // Reversing a recovered payment is blocked
  const payment = await db.payment.findFirstOrThrow();
  await assert.rejects(
    run("reverse", {
      target: payment.id,
      title: "test",
      reference: "reverse",
      date: "1403/02/05",
      location: "office",
    }),
  );

  const parsedSnap = JSON.parse(snap.content);
  const snapLines: string[] = Array.isArray(parsedSnap)
    ? parsedSnap
    : parsedSnap.lines;
  const blob = await renderReport(
    "فیش حقوقی",
    snapLines.map((text: string) => ({ text })),
    createCanvas(1, 1) as unknown as HTMLCanvasElement,
  );
  assert.equal(await blob.slice(0, 5).text(), "%PDF-");

  // HTTP route checks: VIEWER gets 403 on GET & POST, unauthenticated gets 401
  const url = "https://example.test/api/hr?id=" + personId;
  const headers = {
    authorization: "Bearer " + (await signToken(other)),
    origin: process.env.CARE_PUBLIC_ORIGIN || "https://example.test",
  };
  assert.equal((await GET(new NextRequest(url, { headers }))).status, 403);
  assert.equal((await GET(new NextRequest(url))).status, 401);
  assert.equal(
    (
      await POST(
        new NextRequest(url, {
          headers,
          method: "POST",
          body: new URLSearchParams({
            action: "draft",
            month: "1403-03",
            personId,
          }),
        }),
      )
    ).status,
    403,
  );

  // Reverse-proxy POST without CARE_PUBLIC_ORIGIN must honor https://care1.shop
  const savedOrigin = process.env.CARE_PUBLIC_ORIGIN;
  delete process.env.CARE_PUBLIC_ORIGIN;
  try {
    const adminRow = await db.user.findFirstOrThrow({
      where: { role: "ADMIN" },
    });
    const adminTok = await signToken(
      {
        id: adminRow.id,
        username: adminRow.username,
        fullName: adminRow.fullName,
        role: "ADMIN",
      },
      adminRow.updatedAt,
    );
    const proxiedRes = await POST(
      new NextRequest("http://127.0.0.1:8080/api/hr", {
        method: "POST",
        headers: {
          authorization: "Bearer " + adminTok,
          origin: "https://care1.shop",
          host: "care1.shop",
          "x-forwarded-proto": "https",
          accept: "text/html",
        },
        body: new URLSearchParams({
          action: "draft",
          month: "1499-12",
          personId,
        }),
      }),
    );
    assert.equal(proxiedRes.status, 303);
    assert(
      proxiedRes.headers
        .get("location")
        ?.startsWith(`/hr?id=${encodeURIComponent(personId)}&error=1`),
    );

    // Explicit bank reveal via HTTP POST returns plaintext to ADMIN only
    const bankAcc = await db.bankAccount.findFirstOrThrow();
    const revealRes = await POST(
      new NextRequest("http://127.0.0.1:8080/api/hr", {
        method: "POST",
        headers: {
          authorization: "Bearer " + adminTok,
          origin: "https://care1.shop",
          host: "care1.shop",
          "x-forwarded-proto": "https",
          accept: "application/json",
        },
        body: new URLSearchParams({
          action: "revealBank",
          personId,
          target: bankAcc.id,
        }),
      }),
    );
    assert.equal(revealRes.status, 200);
    const revealedJson = await revealRes.json();
    assert.equal(revealedJson.card, "4111111111111111");
  } finally {
    if (savedOrigin !== undefined) process.env.CARE_PUBLIC_ORIGIN = savedOrigin;
  }

  headers.authorization = "Bearer " + (await signToken(emp));
  const own = await GET(new NextRequest(url, { headers }));
  assert.equal(own.status, 200);
  const body = await own.json();
  assert.equal(body.payroll.length, 1);
  assert.equal(body.salaries.length, 0);
  assert.equal(body.accounts.length, 0);
  assert(!JSON.stringify(body).includes("4111111111111111"));
  console.log("Payroll passed");
}
void test();
