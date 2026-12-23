import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { createLivePhotoFixtures } from "./lib/live-photo-fixtures.cjs";

const qa = fileURLToPath(new URL("../../../data/qa/", import.meta.url));
await fs.mkdir(qa, { recursive: true });
const root = await fs.mkdtemp(path.join(qa, "publish-live-"));
process.env.MORROW_DATA_ROOT = root;

// Finder tasks run after the HTTP response. Intercept both execFile variants
// for the lifetime of this standalone process, before loading the Host.
const exec = childProcess.execFile;
const execAsync = promisify(exec);
const blocked = (file) => ["open", "osascript", "morrow-finder-sidebar", "pbcopy", "pbpaste"].includes(path.basename(file));
childProcess.execFile = (file, ...args) => {
  if (!blocked(file)) return exec(file, ...args);
  const callback = args.at(-1);
  if (typeof callback === "function") queueMicrotask(() => callback(null, "", ""));
};
childProcess.execFile[promisify.custom] = async (file, ...args) =>
  blocked(file) ? { stdout: "", stderr: "" } : execAsync(file, ...args);
syncBuiltinESMExports();

async function post(route, body) {
  const response = await fetch("http://127.0.0.1:4187/api/morrow/" + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || String(response.status));
  return result;
}

// The original fixtures are solid orange or blue. Check actual pixels, since
// replacing just the JPEG metadata or re-encoding the image changes its hash too.
async function assertMarked(buffer, format, width, height, mark) {
  const image = sharp(buffer);
  const meta = await image.metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], [format, width, height]);
  const stripe = await image.extract({
    left: 0, top: Math.floor(height * 0.4), width, height: Math.floor(height * 0.2),
  }).removeAlpha().raw().toBuffer();
  let visible = 0;
  for (let i = 0; i < stripe.length; i += 3) {
    if (mark === "logo"
      ? stripe[i] > 230 && stripe[i + 1] < 30 && stripe[i + 2] < 30
      : stripe[i] > 210 && stripe[i + 1] > 210 && stripe[i + 2] > 210) visible++;
  }
  assert.ok(visible > 40, `${format} ${width}×${height} 缺少居中${mark === "logo" ? "图形" : "文字"}水印`);
}

let server;
try {
  const { createIsolatedLicenseService } = await import("./lib/isolated-license.mjs");
  const licenseService = await createIsolatedLicenseService(path.join(root, "license"));
  const { createMorrowApiMiddleware } = await import("../src/host/morrow-host.mjs");
  const middleware = createMorrowApiMiddleware({ licenseService });
  server = http.createServer((req, res) => middleware(req, res, () => {
    res.writeHead(404).end(JSON.stringify({ error: "Unknown route" }));
  }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(4187, "127.0.0.1", resolve);
  });
  const { directory } = await post("library-create", { name: "发布归集隔离验收" });
  assert.ok(directory.startsWith(root + path.sep));
  const { livp } = await createLivePhotoFixtures(path.join(root, "silent"));
  const { libp } = await createLivePhotoFixtures(path.join(root, "audio"), { audio: true });
  const externalDir = path.join(root, "source.library", "images", "live-test.info");
  await fs.mkdir(externalDir, { recursive: true });
  const external = path.join(externalDir, path.basename(libp.path));
  await fs.copyFile(libp.path, external);
  const jpeg = await sharp({ create: { width: 4032, height: 3024, channels: 3, background: "orange" } }).jpeg().toBuffer();
  const { media } = await post("moments-media-import", {
    media: [livp, { path: "static.jpg", bytes: jpeg }, libp].map(({ path: file, bytes }, index) => ({
      name: path.basename(file),
      src: index === 2 ? external : "data:" + (index === 1 ? "image/jpeg" : "application/octet-stream") + ";base64," + bytes.toString("base64"),
    })),
  });
  const [first, still, last] = media;
  assert.equal(first.hash, last.hash);
  assert.notEqual(first.original.sha256, last.original.sha256);
  assert.ok(first.original.ref);
  assert.equal(last.original.storage, "external");
  const renamed = path.join(externalDir, "renamed.libp");
  await fs.rename(external, renamed);
  const { libraryMasterRef, resolveLibraryAssetPath } = await import("../src/modules/shared/media/library-image-store.mjs");
  await fs.unlink(path.join(directory, libraryMasterRef(first.hash)));
  const collect = (images, metadata = {}, watermark = null) => post("publish-staging-open", {
    postId: "live-qa", images, metadata, exportOptions: { maxWidth: 320, quality: 65 },
    watermark,
  });
  const { materialsDirectory, imagePaths, directory: staging } = await collect(media);
  assert.ok(materialsDirectory.startsWith(root + path.sep) && staging.startsWith(root + path.sep));
  assert.deepEqual(imagePaths.map(file => path.basename(file)), ["01.livp", "02.jpg", "03.libp"]);
  const { imageOutputs } = JSON.parse(await fs.readFile(path.join(staging, "内容.json"), "utf8"));
  assert.deepEqual(imageOutputs.map(output => output.transformed), [false, false, false]);
  const readBatch = async () => Promise.all(imagePaths.map(file => fs.readFile(file)));
  const batch = await readBatch();
  assert.deepEqual(batch[0], livp.bytes);
  assert.deepEqual(batch[2], libp.bytes);
  assert.deepEqual(batch[1], jpeg);
  assert.equal((await sharp(batch[1]).metadata()).width, 4032);
  assert.equal(imageOutputs[1].outputBytes, jpeg.length);
  assert.equal(still.original.extension, ".jpg");
  const { readLivePhotoPackage } = await import("../src/modules/shared/media/live-photo-package.mjs");
  const stamp = { enabled: true, type: "text", text: "MORROW", color: "#ffffff", opacity: 1, position: "center", scale: 0.35, shadowEnabled: false };
  await collect(media, {}, stamp);
  const marked = await readBatch();
  await assertMarked(marked[1], "jpeg", 4032, 3024, "text");
  const outputs = JSON.parse(await fs.readFile(path.join(staging, "内容.json"), "utf8")).imageOutputs;
  assert.deepEqual(outputs.map(item => item.transformed), [true, true, true]);
  assert.deepEqual([outputs[1].width, outputs[1].height, outputs[1].outputBytes], [4032, 3024, marked[1].length]);
  for (const i of [0, 2]) {
    const original = await readLivePhotoPackage(batch[i]);
    const rendered = await readLivePhotoPackage(marked[i]);
    await assertMarked(rendered.posterBuffer, "jpeg", 320, 480, "text");
    assert.deepEqual(original.videoBuffer, rendered.videoBuffer);
    assert.deepEqual([outputs[i].width, outputs[i].height], [320, 480]);
    assert.equal(outputs[i].outputBytes, marked[i].length);
  }
  assert.deepEqual(await fs.readFile(renamed), libp.bytes);
  const logo = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ff0000" } }).png().toBuffer();
  const graphic = { ...stamp, type: "image", imagePath: "data:image/png;base64," + logo.toString("base64") };
  await collect(media, {}, graphic);
  const withLogo = await readBatch();
  await assertMarked(withLogo[1], "jpeg", 4032, 3024, "logo");
  for (const i of [0, 2]) {
    const rendered = await readLivePhotoPackage(withLogo[i]);
    await assertMarked(rendered.posterBuffer, "jpeg", 320, 480, "logo");
    assert.deepEqual(rendered.videoBuffer, (await readLivePhotoPackage(batch[i])).videoBuffer);
  }
  const missingLogo = { ...graphic, imagePath: "/api/morrow/watermark-media/missing.png" };
  await assert.rejects(collect(media, {}, missingLogo), /水印素材不存在/);
  assert.deepEqual(await readBatch(), withLogo);

  // A photo-only batch must use the same workbench switch without requiring a Live asset.
  const single = await collect([still], {}, stamp);
  assert.deepEqual(single.imagePaths.map(file => path.basename(file)), ["01.jpg"]);
  const singleJpeg = await fs.readFile(single.imagePaths[0]);
  await assertMarked(singleJpeg, "jpeg", 4032, 3024, "text");
  await assert.rejects(collect([still], {}, missingLogo), /水印素材不存在/);
  assert.deepEqual(await fs.readFile(single.imagePaths[0]), singleJpeg);
  await collect([still], {}, { ...stamp, enabled: false });
  assert.deepEqual(await fs.readFile(single.imagePaths[0]), jpeg);

  const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: "blue" } }).png().toBuffer();
  const { media: [portrait] } = await post("moments-media-import", {
    media: [{ name: "portrait.png", src: "data:image/png;base64," + png.toString("base64") }],
  });
  const photos = await collect([portrait, still], {}, graphic);
  assert.deepEqual(photos.imagePaths.map(file => path.basename(file)), ["01.png", "02.jpg"]);
  await assertMarked(await fs.readFile(photos.imagePaths[0]), "png", 600, 800, "logo");
  await assertMarked(await fs.readFile(photos.imagePaths[1]), "jpeg", 4032, 3024, "logo");
  await collect([portrait, still], {}, { ...graphic, opacity: 0 });
  assert.deepEqual(await fs.readFile(photos.imagePaths[0]), png);
  assert.deepEqual(await fs.readFile(photos.imagePaths[1]), jpeg);
  for (const [image, source] of [[first, livp.bytes], [still, jpeg], [portrait, png]]) {
    assert.deepEqual(await fs.readFile(resolveLibraryAssetPath(directory, image.original.ref)), source);
  }
  assert.deepEqual(await fs.readFile(renamed), libp.bytes);
  await collect(media, {}, { ...stamp, enabled: false });
  assert.deepEqual(await readBatch(), batch);
  await assert.rejects(collect([still.src, first, still.src]), /第 1、3 张缺少原图/);
  assert.deepEqual(await readBatch(), batch);

  const invalid = { ...last, original: { ...last.original, sha256: "0".repeat(64) } };
  await assert.rejects(collect([still, invalid]), /第\s*2\s*张 Live 照片.*原包/);
  assert.deepEqual(await readBatch(), batch);
  const privacy = { enabled: true, regions: [{ x: 0, y: 0, width: 0.5, height: 0.5 }] };
  await assert.rejects(collect([first], { mediaAnnotations: { byMediaId: { [first.id]: { privacy } } } }), /第\s*1\s*张 Live 照片.*打码/);
  assert.deepEqual(await readBatch(), batch);
  const damaged = Buffer.from(libp.bytes);
  damaged[128] ^= 1;
  await fs.writeFile(renamed, damaged);
  await assert.rejects(collect([last]), /第\s*1\s*张 Live 照片.*校验失败/);
  await fs.unlink(renamed);
  await assert.rejects(collect([last]), /第\s*1\s*张 Live 照片.*原包/);
  assert.deepEqual(await readBatch(), batch);
  console.log("发布归集隔离回归通过，文字和图形水印覆盖普通照片与 Live 封面，视频和原件不变，关闭后恢复原件，失败保留上一批。");
} finally {
  if (server?.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  await fs.rm(root, { recursive: true, force: true });
}
