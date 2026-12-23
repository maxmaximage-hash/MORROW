import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { collectDeliveryAssets } from "../src/modules/creation-studio/host/delivery-assets.mjs";
import { readLivePhotoPackage } from "../src/modules/shared/media/live-photo-package.mjs";
import { createLivePhotoFixtures } from "./lib/live-photo-fixtures.cjs";

const base = fileURLToPath(new URL("../../../data/qa/20261223-oneclick-5.55/", import.meta.url));
await fs.mkdir(base, { recursive: true });
const root = await fs.mkdtemp(path.join(base, "assets-"));
const customer = "客户甲";
const materialRoot = path.join(root, "交付文件夹");
const originalsRoot = path.join(root, "原图");
const portrait = path.join(materialRoot, "3980", customer, "人物图");
const environment = path.join(materialRoot, "3980", customer, "环境图");
const original = path.join(originalsRoot, "2026", "12月", "12.12客户甲人物图");
const targets = ["2-人像精修汇总", "3-环境图汇总", "5-人物原图"];
const setup = async () => {
  const directory = await fs.mkdtemp(path.join(root, "out-"));
  await Promise.all(targets.map(name => fs.mkdir(path.join(directory, name))));
  return { directory, materialRoot, originalsRoot, customer, packageName: "3980", baiduCompatible: true };
};
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
try {
  const { livp, jpeg } = await createLivePhotoFixtures(path.join(root, "fixtures"), { audio: true });
  const mov = (await readLivePhotoPackage(livp.bytes)).videoBuffer;
  const png = await sharp(jpeg.bytes).png().toBuffer();
  for (const dir of [portrait, environment, original, path.join(originalsRoot, "12.13客户甲甲人物图")]) {
    await fs.mkdir(dir, { recursive: true });
  }
  await fs.writeFile(path.join(portrait, "人像 🐈.jpg"), jpeg.bytes);
  await fs.writeFile(path.join(portrait, "人像 🐕.jpg"), jpeg.bytes);
  await fs.writeFile(path.join(portrait, ".DS_Store"), "skip");
  await fs.writeFile(path.join(environment, "一.livp"), livp.bytes);
  await fs.writeFile(path.join(environment, "二.png"), png);
  await fs.writeFile(path.join(environment, "三.mov"), mov);
  await fs.writeFile(path.join(original, "IMG_001.JPG"), jpeg.bytes);
  await fs.writeFile(path.join(original, "img_001.mov"), mov);
  await fs.writeFile(path.join(original, "IMG_002.JPG"), jpeg.bytes);
  await fs.writeFile(path.join(original, "IMG_003.MOV"), mov);
  await fs.writeFile(path.join(original, "IMG_004.MOV"), mov);
  await promisify(execFile)("/usr/bin/sips", ["-s", "format", "heic", jpeg.path, "--out", path.join(original, "IMG_004.HEIC")]);
  const heic = await fs.readFile(path.join(original, "IMG_004.HEIC"));
  const progress = [];
  const input = await setup();
  await assert.rejects(collectDeliveryAssets({ ...input, pendingBytes: Number.MAX_SAFE_INTEGER }), /下载磁盘空间不足/);
  for (const name of targets) assert.deepEqual(await fs.readdir(path.join(input.directory, name)), []);
  const result = await collectDeliveryAssets({ ...input, onProgress: event => progress.push(event) });
  const file = (idx, filename) => fs.readFile(path.join(input.directory, targets[idx], filename));
  assert.deepEqual([result.portraits, result.environments, result.originals, result.livePairs], [2, 2, 3, 2]);
  assert.match(result.warnings.join(""), /IMG_003.MOV/);
  assert.equal(result.files.length, 9);
  assert.equal(progress.at(-1).current, 9);
  assert.equal(progress.at(-1).total, 9);
  for (const { relativePath, bytes, sha256 } of result.files) {
    const actual = await fs.readFile(path.join(input.directory, relativePath));
    assert.equal(actual.length, bytes);
    assert.equal(sha(actual), sha256);
  }
  assert.deepEqual(await file(0, "人像.jpg"), jpeg.bytes);
  assert.deepEqual(await file(0, "人像-2.jpg"), jpeg.bytes);
  assert.deepEqual(await file(1, "一.livp"), livp.bytes);
  assert.deepEqual(await file(1, "二.png"), png);
  assert.deepEqual(await file(1, "三.mov"), mov);
  assert.deepEqual(await file(2, "IMG_002.JPG"), jpeg.bytes);
  assert.deepEqual(await file(2, "IMG_003.MOV"), mov);
  for (const [stem, poster] of [["IMG_001", jpeg.bytes], ["IMG_004", heic]]) {
    const archive = await file(2, stem + ".livp");
    const live = await readLivePhotoPackage(archive);
    assert.deepEqual(live.posterBuffer, poster);
    assert.deepEqual(live.videoBuffer, mov);
    assert.equal(archive.readUInt16LE(8), 0);
  }
  console.log("PASS 精确匹配套餐、日期及客户，归集 2、3、5 号，冲突重命名，静态和 Live 原字节、音频、进度及清单");
  // Native, synthetic Apple identifiers exercise the real ImageIO + AVFoundation path.
  const writer = path.join(root, "fixture.swift");
  await fs.writeFile(writer, `import AVFoundation
import Foundation
import ImageIO
import UniformTypeIdentifiers

let id = "53de16d2-c6ac-4afe-9070-6327976a9ee8"
let imageSource = CGImageSourceCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil)!
let photo = CGImageSourceCreateImageAtIndex(imageSource, 0, nil)!
let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[2]) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, photo, [kCGImagePropertyMakerAppleDictionary as String: ["17": id]] as CFDictionary)
guard CGImageDestinationFinalize(dest) else { exit(1) }
let movie = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[3]))
let export = AVAssetExportSession(asset: movie, presetName: AVAssetExportPresetPassthrough)!
let identifier = AVMutableMetadataItem()
identifier.identifier = .quickTimeMetadataContentIdentifier
identifier.value = id as NSString
identifier.dataType = kCMMetadataBaseDataType_UTF8 as String
export.metadata = [identifier]
export.outputURL = URL(fileURLWithPath: CommandLine.arguments[4])
export.outputFileType = .mov
let semaphore = DispatchSemaphore(value: 0)
export.exportAsynchronously { semaphore.signal() }
if semaphore.wait(timeout: .now() + 10) == .timedOut || export.status != .completed { exit(2) }
`);
  const renamedStill = path.join(original, "IMG_008.jpg");
  const renamedMovie = path.join(original, "IMG_027.mov");
  const movieSource = fileURLToPath(new URL("./fixtures/live-photo-synthetic-audio.mov", import.meta.url));
  await promisify(execFile)("/usr/bin/swift", [writer, jpeg.path, renamedStill, movieSource, renamedMovie], { timeout: 45_000 });
  const withIds = await setup();
  const inspected = await collectDeliveryAssets(withIds);
  assert.equal(inspected.livePairs, 3);
  const renamed = await readLivePhotoPackage(await fs.readFile(path.join(withIds.directory, targets[2], "IMG_008.livp")));
  assert.deepEqual(renamed.posterBuffer, await fs.readFile(renamedStill));
  assert.deepEqual(renamed.videoBuffer, await fs.readFile(renamedMovie));
  console.log("PASS 照片与视频文件名不同时优先按 Apple 内容标识组合 Live");
  await fs.unlink(renamedStill);
  await fs.unlink(renamedMovie);
  const added = path.join(original, "new.jpg");
  await assert.rejects(collectDeliveryAssets({ ...await setup(), onProgress: ({ current }) => {
    if (current === 1) writeFileSync(added, jpeg.bytes);
  } }), /来源目录发生变化/);
  await fs.unlink(added);
  const materials = { portraits: [jpeg.path], environments: [livp.path] };
  const shared = await setup();
  const sharedResult = await collectDeliveryAssets({ ...shared, originalsRoot: original, materialRoot: undefined, materials, baiduCompatible: false });
  assert.deepEqual([sharedResult.portraits, sharedResult.environments, sharedResult.originals], [1, 1, 3]);
  await assert.rejects(collectDeliveryAssets(input), /空的交付暂存/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), materials: { ...materials, customer: "客户乙" } }), /不匹配/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), materials: { ...materials, portraits: [] } }), /缺少照片/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), customer: "../甲" }), /客户名称/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), packageName: "6600" }), /未找到/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), originalsRoot: path.join(originalsRoot, "12.13客户甲甲人物图") }), /未找到/);
  let stop = false;
  await assert.rejects(collectDeliveryAssets({ ...await setup(), onProgress: ({ current }) => { if (current === 1) stop = true; }, shouldCancel: () => stop }), /已取消/);
  const link = path.join(portrait, "link.jpg");
  await fs.symlink(jpeg.path, link);
  await assert.rejects(collectDeliveryAssets(await setup()), /符号链接/);
  await assert.rejects(collectDeliveryAssets({ ...await setup(), materials: { ...materials, portraits: [link] } }), /符号链接/);
  await fs.unlink(link);
  await fs.writeFile(link, "not a photo");
  await assert.rejects(collectDeliveryAssets(await setup()), /无法读取/);
  await fs.unlink(link);
  await fs.mkdir(path.join(originalsRoot, "12.13客户甲人物图"));
  await assert.rejects(collectDeliveryAssets(await setup()), /多份/);
  assert.deepEqual(await file(0, "人像.jpg"), jpeg.bytes);
  assert.deepEqual(await fs.readFile(path.join(original, "IMG_004.HEIC")), heic);
  console.log("PASS 共享清单、取消、空目录、错误套餐、同名多目录、损坏、跨客户与链接拦截，未改动原片");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
