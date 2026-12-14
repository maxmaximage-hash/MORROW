import fs from "node:fs/promises";
import { createReadStream } from "node:fs";

/** Stream local playback derivatives, including Chromium's seek/range requests. */
export async function serveMediaFile(request, response, filePath, mimeType) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error("媒体文件不存在");
  let start = 0;
  let end = stat.size - 1;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range));
    if (match && (match[1] || match[2])) {
      if (!match[1]) start = Math.max(0, stat.size - Number(match[2]));
      else {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      }
    }
    if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) {
      response.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      response.end();
      return;
    }
  }
  response.statusCode = range ? 206 : 200;
  response.setHeader("Content-Type", mimeType);
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("Content-Length", Math.max(0, end - start + 1));
  response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  if (range) response.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
  if (!stat.size) return response.end();
  const stream = createReadStream(filePath, { start, end });
  response.on("close", () => stream.destroy());
  stream.on("error", (error) => response.destroy(error));
  stream.pipe(response);
}
