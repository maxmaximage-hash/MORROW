import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { renderMorrowWatermarkPreviewPayload } from "../modules/private-domain/watermark/host.server.mjs";
import { LIVE_PHOTO_PACKAGE_LIMIT, readLivePhotoPackage, replaceLivePhotoPoster } from "../modules/shared/media/live-photo-package.mjs";

const helper = fileURLToPath(new URL("../../native/bin/morrow-live-watermark", import.meta.url));
const run = promisify(execFile);

async function render(...paths) {
  try {
    const { stdout } = await run(helper, paths, { timeout: 60_000, maxBuffer: 64 * 1024 });
    return stdout;
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("缺少图片水印组件，请使用完整的 MORROW 桌面版");
    throw new Error(error.stderr?.trim() || "水印图片生成失败", { cause: error });
  }
}

// ImageIO has no WebP/AVIF encoder. For these formats and GIF, keep the
// original codec and stamp each frame instead of flattening an animation.
async function renderWithSharp(input, output, watermark, resolveImagePath) {
  const image = sharp(input, { animated: true, limitInputPixels: 80_000_000 });
  const meta = await image.metadata();
  const frames = meta.pages || 1;
  const width = meta.autoOrient.width;
  const height = meta.pageHeight || meta.autoOrient.height;
  const layer = await renderMorrowWatermarkPreviewPayload(watermark, width, height, resolveImagePath);
  if (!layer.placements.length) throw new Error("水印超出图片或素材不可用，请调整水印后重试");
  const assets = layer.assets.map(asset => Buffer.from(asset.dataUrl.split(",")[1], "base64"));
  const overlays = layer.placements.map(({ asset, top, left }) => ({ input: assets[asset], top, left }));
  // A transparent full-frame tile repeats vertically over all animation pages.
  const layers = frames === 1 ? overlays : [{
    input: await sharp({ create: { width, height, channels: 4, background: "#00000000" } })
      .composite(overlays).png().toBuffer(),
    tile: true, gravity: "northwest",
  }];
  const rendered = image.autoOrient().composite(layers).keepIccProfile();
  if (meta.format === "webp") rendered.webp({ lossless: true });
  else if (meta.format === "gif") rendered.gif();
  else if (meta.format === "heif" && meta.compression === "av1") rendered.avif({ lossless: true });
  else throw new Error("无法以原格式添加水印");
  await rendered.toFile(output);
  const check = await sharp(output, { animated: true }).metadata();
  if (check.format !== meta.format || check.width !== width || (check.pageHeight || check.height) !== height
      || (check.pages || 1) !== frames) throw new Error("水印图片格式、尺寸或帧数校验失败");
  return { width, height };
}

async function renderPhoto(input, output, name, watermark, resolveImagePath) {
  if (/\.(webp|avif|gif)$/i.test(name)) return renderWithSharp(input, output, watermark, resolveImagePath);
  const { width, height } = JSON.parse(await render(input));
  const layer = await renderMorrowWatermarkPreviewPayload(watermark, width, height, resolveImagePath);
  if (!layer.placements.length) throw new Error("水印超出图片或素材不可用，请调整水印后重试");
  const spec = path.join(path.dirname(output), "watermark.json");
  await fs.writeFile(spec, JSON.stringify(layer), { flag: "wx" });
  await render(input, spec, output);
  return { width, height };
}

// Only verified copies inside a pending batch are replaced. Both stills and
// Live covers use the same preview layer, never a thumbnail or an older export.
export async function watermarkStagedPhoto(stagedPath, watermark, { resolveImagePath, temporaryRoot }) {
  const stat = await fs.lstat(stagedPath);
  if (!stat.isFile() || !stat.size) throw new Error("图片文件无效");
  const live = /\.(livp|libp)$/i.test(stagedPath);
  if (live && stat.size > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error("Live 原包过大");
  await fs.mkdir(temporaryRoot, { recursive: true });
  const temp = await fs.mkdtemp(path.join(temporaryRoot, "photo-"));
  try {
    const output = path.join(temp, "rendered");
    if (!live) {
      const size = await renderPhoto(stagedPath, output, stagedPath, watermark, resolveImagePath);
      const { size: outputBytes } = await fs.stat(output);
      await fs.rename(output, stagedPath);
      return { ...size, outputBytes };
    }
    const original = await fs.readFile(stagedPath);
    const options = { sourceName: stagedPath };
    const { posterBuffer, posterName, videoBuffer } = await readLivePhotoPackage(original, options);
    const input = path.join(temp, "original");
    await fs.writeFile(input, posterBuffer, { flag: "wx" });
    const size = await renderPhoto(input, output, posterName, watermark, resolveImagePath);
    const marked = await fs.readFile(output);
    const archive = await replaceLivePhotoPoster(original, marked, options);
    const next = path.join(temp, "marked.livp");
    await fs.writeFile(next, archive, { flag: "wx", mode: 0o600 });
    const verified = await readLivePhotoPackage(await fs.readFile(next), options);
    if (!verified.posterBuffer.equals(marked) || !verified.videoBuffer.equals(videoBuffer)) {
      throw new Error("水印封面或实况视频写入校验失败");
    }
    await fs.rename(next, stagedPath);
    return { ...size, outputBytes: archive.length };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
