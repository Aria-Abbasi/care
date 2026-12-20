// The browser shapes Persian text with the same bundled font used on screen.
// Only compressed pages survive between renders, even for long reports.
export interface ReportBlock {
  text: string;
  heading?: boolean;
}

const W = 1240, H = 1754, margin = 82;

export function pagesToPdf(pages: Blob[]): Blob {
  if (!pages.length) throw new Error("Empty report");
  const parts: BlobPart[] = [];
  const offsets = [0];
  let size = 0;
  // All PDF syntax below is ASCII. Clinical content is held only in JPEG bytes.
  function write(value: string | Blob) {
    parts.push(value);
    size += typeof value === "string" ? value.length : value.size;
  }
  function object(value: string, stream?: Blob) {
    offsets.push(size);
    write(`${offsets.length - 1} 0 obj\n<< ${value}`);
    if (stream) {
      write(` /Length ${stream.size} >>\nstream\n`);
      write(stream);
      write("\nendstream");
    } else write(" >>");
    write("\nendobj\n");
  }

  write("%PDF-1.4\n");
  object("/Type /Catalog /Pages 2 0 R /Lang (fa-IR) /ViewerPreferences << /Direction /R2L >>");
  const refs = pages.map((_, i) => `${3 + 3 * i} 0 R`).join(" ");
  object(`/Type /Pages /Count ${pages.length} /Kids [${refs}]`);
  pages.forEach((page, index) => {
    const id = 3 + 3 * index;
    object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R`);
    object(`/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, page);
    object("", new Blob(["q 595 0 0 842 0 0 cm /Im Do Q"]));
  });
  const start = size;
  write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) write(`${String(offset).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

export function wrapText(text: string, fits: (line: string) => boolean) {
  const lines: string[] = [];
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("fa") : null;
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? line + " " + word : word;
      if (fits(next)) { line = next; continue; }
      if (line) lines.push(line);
      line = "";
      const units = segmenter ? Array.from(segmenter.segment(word), unit => unit.segment) : Array.from(word);
      for (const char of units) {
        if (line && !fits(line + char)) { lines.push(line); line = ""; }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

export async function renderReport(title: string, blocks: ReportBlock[], canvas: HTMLCanvasElement) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable");
  const pages: Blob[] = [];
  const savePage = () => new Promise<void>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.type !== "image/jpeg") return reject(new Error("JPEG unavailable"));
      pages.push(blob);
      resolve();
    }, "image/jpeg", 0.92);
  });
  function startPage() {
    if (!ctx) return;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "right";
    ctx.direction = "rtl";
    ctx.fillStyle = "#0f766e";
    ctx.font = "700 34px Vazirmatn, sans-serif";
    ctx.fillText(title, W - margin, 90);
    ctx.fillRect(margin, 118, W - 2 * margin, 3);
    ctx.fillStyle = "#475569";
    ctx.font = "400 21px Vazirmatn, sans-serif";
    ctx.fillText("محرمانه   •   سامانه مراقبت در منزل", W - margin, H - 52);
    ctx.textAlign = "left";
    ctx.fillText("صفحه " + (pages.length + 1).toLocaleString("fa-IR"), margin, H - 52);
  }
  startPage();
  let y = 174;
  for (const block of blocks) {
    const font = block.heading ? "700 28px Vazirmatn, sans-serif" : "400 24px Vazirmatn, sans-serif";
    ctx.font = font;
    const lines = wrapText(block.text, line => ctx.measureText(line).width <= W - margin * 2);
    const lineHeight = block.heading ? 54 : 44;
    for (const [index, line] of lines.entries()) {
      const reserve = index === 0 ? Math.min(4, lines.length + (block.heading ? 1 : 0)) : 1;
      if (y + (reserve - 1) * lineHeight > H - 125) {
        await savePage();
        startPage();
        y = 174;
      }
      ctx.font = font;
      const latin = /^[^\p{Letter}]*[a-z]/iu.test(line) && !/\p{Script=Arabic}/u.test(line);
      ctx.direction = latin ? "ltr" : "rtl";
      ctx.textAlign = latin ? "left" : "right";
      ctx.fillStyle = block.heading ? "#0f766e" : "#1e293b";
      ctx.fillText(line, latin ? margin : W - margin, y);
      y += lineHeight;
    }
    y += 14;
  }
  await savePage();
  return pagesToPdf(pages);
}

export async function downloadReport(title: string, file: string, blocks: ReportBlock[]) {
  await Promise.all([400, 700].map(weight => document.fonts.load(weight + " 24px Vazirmatn", "گزارش پزشکی")));
  const canvas = document.createElement("canvas");
  try {
    const blob = await renderReport(title, blocks, canvas);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = file;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
