import { strict as assert } from "node:assert";
import { createCanvas } from "@napi-rs/canvas";
import { pagesToPdf, renderReport, wrapText } from "../src/lib/reportPdf";

async function run() {
  assert.throws(() => pagesToPdf([]));
  assert.deepEqual(wrapText("پای راست\nپای چپ", line => line.length < 10), ["پای راست", "پای چپ"]);
  assert.deepEqual(wrapText("دارو گزارش", line => line.length < 7), ["دارو", "گزارش"]);
  const longWord = "آزمایش".repeat(90);
  const lines = wrapText(longWord, line => line.length <= 16);
  assert(lines.every(line => line.length <= 16));
  assert.equal(lines.join(""), longWord);

  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  for (const [title, count] of [["گزارش اسناد پزشکی", 1], ["گزارش مراقبت و پایش DVT", 82]] as const) {
    const canvas = createCanvas(1, 1) as unknown as HTMLCanvasElement;
    const blob = await renderReport(title, Array.from({length: count}, (_, index) => ({
      text: "گزارش فارسی شماره " + index.toLocaleString("fa-IR"), heading: index % 4 === 0,
    })), canvas);
    assert.equal(blob.type, "application/pdf");
    const task = getDocument({ data: new Uint8Array(await blob.arrayBuffer()), stopAtErrors: true });
    const pdf = await task.promise;
    assert(count === 1 ? pdf.numPages === 1 : pdf.numPages >= 3);
    for (let i = 1; i <= pdf.numPages; ++i) {
      const page = await pdf.getPage(i);
      assert.deepEqual(page.view, [0, 0, 595, 842]);
      const ops = await page.getOperatorList();
      assert(ops.fnArray.length >= 4);
    }
    await task.destroy();
  }
  console.log("Persian report PDF checks passed");
}
run().catch(err => { console.error(err); process.exitCode = 1; });
