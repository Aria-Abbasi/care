import { fixture, db, assert } from "./hrFixture";
import { profile } from "../src/lib/hr";
import { createCanvas } from "@napi-rs/canvas";
import { renderReport } from "../src/lib/reportPdf";
import { NextRequest } from "next/server";
import { GET, POST } from "../src/app/api/hr/route";
import { signToken } from "../src/lib/session";
async function test() {
  const { run, personId, emp, other } = await fixture();
  const salary = {
    effective: "2024-01-01",
    base: "9007199254740993",
    allowances: "100",
    bonus: "20",
    other: "5",
    deductions: "15",
  };
  await assert.rejects(run("salary", salary, emp));
  await run("salary", salary);
  await run("bank", {
    bank: "test",
    number: "0123456789",
    iban: "IR062960000000100324200001",
    card: "4111111111111111",
  });
  for (const kind of ["advance", "loan"]) {
    await run(kind, { amount: "100", installment: "30" }, emp);
    const r = await db.hrRequest.findFirstOrThrow({
      where: { status: "PENDING" },
    });
    await run("approve", { target: r.id });
    await run("pay", {
      target: r.id,
      kind,
      reference: kind,
      title: kind,
      date: "2024-01-10",
      location: "office",
      amount: "80",
    });
  }
  const month = "2024-01";
  await run("draft", { month });
  await assert.rejects(run("draft", { month }));
  const r = await db.payrollRecord.findFirstOrThrow(),
    target = r.id;
  assert.equal(r.net, 9007199254740993n);
  assert.equal((await profile(emp, ""))?.payroll.length, 0);
  await assert.rejects(run("finalize", { target }));
  await run("review", { target });
  await assert.rejects(run("finalize", { target }, emp));
  await run("finalize", { target });
  const snap = await db.payslipSnapshot.findFirstOrThrow();
  await run("salary", { ...salary, effective: "2024-02-01", base: "1000" });
  await run("settle", { target, paidDate: "2024-02-01", location: "دفتر" });
  await assert.rejects(
    run("settle", { target, paidDate: "2024-02-02", location: "other" }),
  );
  await run("draft", { month: "2024-02" });
  const next = await db.payrollRecord.findFirstOrThrow({
    where: { month: "2024-02" },
  });
  assert.equal(next.net, 1080n);
  assert.equal(
    (await profile(emp, ""))?.payroll[0].snapshot?.content,
    snap.content,
  );
  const payment = await db.payment.findFirstOrThrow();
  await assert.rejects(
    run("reverse", {
      target: payment.id,
      title: "test",
      reference: "reverse",
      date: "2024-02-01",
      location: "office",
    }),
  );
  const blob = await renderReport(
    "فیش حقوقی",
    JSON.parse(snap.content).map((text: string) => ({ text })),
    createCanvas(1, 1) as unknown as HTMLCanvasElement,
  );
  assert.equal(await blob.slice(0, 5).text(), "%PDF-");
  const url = "https://example.test/api/hr?id=" + personId;
  const headers = {
    authorization: "Bearer " + (await signToken(other)),
    origin: process.env.CARE_PUBLIC_ORIGIN || "https://example.test",
  };
  assert.equal((await GET(new NextRequest(url, { headers }))).status, 404);
  assert.equal((await GET(new NextRequest(url))).status, 401);
  assert.equal(
    (
      await POST(
        new NextRequest(url, {
          headers,
          method: "POST",
          body: new URLSearchParams({
            action: "draft",
            month: "2024-03",
            personId,
          }),
        }),
      )
    ).status,
    400,
  );
  headers.authorization = "Bearer " + (await signToken(emp));
  const own = await GET(new NextRequest(url, { headers }));
  assert.equal(own.status, 200);
  const body = await own.json();
  assert.equal(body.payroll.length, 1);
  assert.equal(body.salaries.length, 0);
  assert(!JSON.stringify(body).includes("4111111111111111"));
  console.log("Payroll passed");
}
void test();
