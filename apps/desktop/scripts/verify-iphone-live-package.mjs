import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createLivePhotoFixtures, zip } from "./lib/live-photo-fixtures.cjs";
import sharp from "sharp";
import { watermarkStagedPhoto } from "../src/host/live-photo-watermark.mjs";
import { writeIphoneLivePackage } from "../src/host/iphone-live-package.mjs";

const run = promisify(execFile);
const qa = fileURLToPath(new URL("../../../data/qa/", import.meta.url));
await fs.mkdir(qa, { recursive: true });
const root = await fs.mkdtemp(path.join(qa, "iphone-live-"));
const inside = name => path.join(root, name);
const missing = file => assert.rejects(fs.lstat(file), { code: "ENOENT" });

try {
  const { livp, jpeg } = await createLivePhotoFixtures(inside("originals"), { audio: true });
  const movie = await fs.readFile(fileURLToPath(new URL("./fixtures/live-photo-synthetic-audio.mov", import.meta.url)));
  assert.ok(movie.includes("soun"));
  const target = inside("02.pvt");
  const bundle = await writeIphoneLivePackage(livp.path, target);
  assert.equal(bundle.packagePath, target);
  assert.deepEqual((await fs.readdir(target)).sort(), ["02.JPG", "02.MOV", "metadata.plist"]);
  assert.deepEqual(await fs.readFile(bundle.photoPath), jpeg.bytes);
  assert.deepEqual(await fs.readFile(bundle.videoPath), movie);
  assert.deepEqual(await fs.readFile(livp.path), livp.bytes);
  await assert.rejects(writeIphoneLivePackage(livp.path, target), { code: "EEXIST" });
  assert.deepEqual(await fs.readFile(bundle.videoPath), movie);
  await assert.rejects(writeIphoneLivePackage(livp.path, inside("new.zip")), /目标路径/);
  await assert.rejects(writeIphoneLivePackage(jpeg.path, inside("new.pvt")), /原包/);
  await fs.symlink(livp.path, inside("link.livp"));
  await assert.rejects(writeIphoneLivePackage(inside("link.livp"), inside("new.pvt")), { code: "ELOOP" });

  const corrupt = Buffer.from(livp.bytes);
  corrupt[128] ^= 1;
  for (const [bytes, error] of [
    [corrupt, /校验失败/],
    [zip([["x.JPG", jpeg.bytes], ["x.MOV", jpeg.bytes]]), /QuickTime/],
    [zip([["x.JPG", movie], ["x.MOV", movie]]), /JPEG/],
    [zip([["outside/../x.JPG", jpeg.bytes], ["x.MOV", movie]]), /越界/],
  ]) {
    await fs.writeFile(inside("broken.livp"), bytes);
    await assert.rejects(writeIphoneLivePackage(inside("broken.livp"), inside("new.pvt")), error);
    await missing(inside("new.pvt"));
  }

  // Fail after the first member has been written, not before mkdir.
  const write = fs.writeFile;
  const failure = mock.method(fs, "writeFile", async (file, ...args) => {
    if (file.endsWith(".MOV")) throw new Error("simulated disk full");
    return write(file, ...args);
  });
  try {
    await assert.rejects(writeIphoneLivePackage(livp.path, inside("partial.pvt")), /disk full/);
    await missing(inside("partial.pvt"));
  } finally {
    failure.mock.restore();
  }

  if (process.platform === "darwin") {
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", bundle.metadataPath]);
    assert.deepEqual(JSON.parse(stdout), { PFVideoComplementMetadataVersionKey: "1" });
    await run("/usr/bin/sips", ["-s", "format", "heic", jpeg.path, "--out", inside("still.heic")]);
    const heic = await fs.readFile(inside("still.heic"));
    await fs.writeFile(inside("03.LIBP"), zip([["img/IMG.HEIC", heic], ["clip/IMG.MOV", movie]]));
    const second = await writeIphoneLivePackage(inside("03.LIBP"), inside("03.pvt"));
    assert.equal(second.photoPath, inside("03.pvt/03.HEIC"));
    assert.deepEqual(await fs.readFile(second.photoPath), heic);
    assert.deepEqual(await fs.readFile(second.videoPath), movie);
    const stamp = { text: "M", position: "top-left", scale: 0.15, opacity: 1, shadowEnabled: false };
    await watermarkStagedPhoto(inside("03.LIBP"), stamp, { temporaryRoot: root });
    const marked = await writeIphoneLivePackage(inside("03.LIBP"), inside("04.pvt"));
    const markedHeic = await fs.readFile(marked.photoPath);
    assert.ok(!markedHeic.equals(heic));
    assert.equal((await sharp(markedHeic).metadata()).format, "heif");
    assert.deepEqual(await fs.readFile(marked.videoPath), movie);

    // A rotated original must have the mark in the visual top left, not
    // the top left of the stored landscape pixels.
    const rotated = await sharp(jpeg.bytes).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    await fs.writeFile(inside("05.livp"), zip([["post.JPG", rotated], ["clip.MOV", movie]]));
    await watermarkStagedPhoto(inside("05.livp"), stamp, { temporaryRoot: root });
    const rotatedPvt = await writeIphoneLivePackage(inside("05.livp"), inside("05.pvt"));
    const pixels = await sharp(rotatedPvt.photoPath).rotate().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([pixels.info.width, pixels.info.height], [480, 320]);
    let white = 0;
    for (let i = 0; i < pixels.data.length; i += 3) {
      if (pixels.data[i] < 210) continue;
      white++;
      assert.ok(i / 3 % 480 < 240 && i / 3 < 480 * 160, "旋转后水印位置错误");
    }
    assert.ok(white > 10);
    const checkFinder = `
      import AppKit
      import UniformTypeIdentifiers
      for file in CommandLine.arguments.dropFirst() {
        let url = URL(fileURLWithPath: file)
        let info = try url.resourceValues(forKeys: [.isPackageKey, .contentTypeKey])
        guard info.isPackage == true && NSWorkspace.shared.isFilePackage(atPath: file),
              info.contentType?.identifier == "com.apple.private.live-photo-bundle" else { exit(1) }
      }
    `;
    await run("/usr/bin/swift", ["-e", checkFinder, target, second.packagePath], { timeout: 60_000 });
    console.log("macOS 识别 JPEG 和 HEIC 两种 .pvt 实况包，元数据及原片字节一致。");
  }
  console.log("Live 包隔离检查通过，原有目标受保护，错误输入和写盘中断不会留下半包。");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
