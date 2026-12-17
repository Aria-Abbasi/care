import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function isPhotoName(name: string) {
  return /^[a-zA-Z0-9_-]{1,160}\.(jpg|jpeg|png|webp)$/i.test(name);
}

function imageDirectory() {
  const directory = path.resolve(process.env.CARE_UPLOAD_DIR || "uploads");
  const root = path.resolve("public");
  if (directory === root || directory.startsWith(root + path.sep)) {
    throw new Error("Clinical uploads require private storage");
  }
  return directory;
}

export async function saveImage(file: File) {
  if (!file.size || file.size > MAX_UPLOAD_BYTES) return null;
  const ext = path.extname(file.name).toLowerCase();
  if (ext && !isPhotoName("file" + ext)) return null;

  // Decode the entire file and strip metadata (including GPS). Restrict the
  // decoder's input formats and pixel budget before allocating a full raster.
  const input = Buffer.from(await file.arrayBuffer());
  const format = input.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "jpeg"
    : input.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "png"
    : input.toString("latin1", 0, 4) === "RIFF" && input.toString("latin1", 8, 12) === "WEBP" ? "webp"
    : null;
  if (!format) return null;
  const mime = file.type.toLowerCase().replace(/^image\/(p?jpg|pjpeg)$/, "image/jpeg");
  if (mime && mime !== "application/octet-stream" && mime !== "image/" + format) return null;
  let bytes: Buffer;
  try {
    const image = sharp(input, { limitInputPixels: 25_000_000, failOn: "warning" });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) > 1) return null;
    bytes = await image.rotate().toFormat(format, { quality: 95 }).toBuffer();
  } catch {
    return null;
  }
  if (bytes.length > MAX_UPLOAD_BYTES * 2) return null;
  const filename = randomUUID() + "." + (format === "jpeg" ? "jpg" : format);
  const dir = imageDirectory();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const destination = path.join(dir, filename);
  await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
  return { url: "/api/photos/" + filename, discard: () => unlink(destination) };
}

export async function readImage(filename: string, legacy: boolean) {
  if (!isPhotoName(filename)) return null;
  const directories = [imageDirectory()];
  if (legacy) directories.push(path.resolve("public/uploads"));
  for (const directory of directories) {
    const handle = await open(path.join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW)
      .catch(() => null);
    if (!handle) continue;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_UPLOAD_BYTES * 2) return null;
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }
  return null;
}
