import sharp from "sharp";
import { NextRequest } from "next/server";
import assert from "node:assert/strict";
import { POST } from "../src/app/api/nurse/notes/route";

export async function uploadDvt(token: string, side = "right") {
  assert(process.env.CARE_UPLOAD_DIR?.startsWith("/tmp/care-tests."));
  const data = new FormData();
  data.set("category", "dvt_leg");
  data.set("legSide", side);
  data.set("dvtStart", "1");
  const image = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  data.set(
    "photo",
    new File([new Uint8Array(image)], "test.png", { type: "image/png" }),
  );
  const res = await POST(
    new NextRequest("http://localhost/api/nurse/notes", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: data,
    }),
  );
  assert.equal(res.status, 200);
  return (await res.json()).note;
}
