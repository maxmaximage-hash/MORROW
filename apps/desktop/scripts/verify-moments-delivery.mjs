import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { zip } from "./lib/live-photo-fixtures.cjs";
import { buildMomentsDeliveryPlan, chineseGroupNumber, MOMENTS_DELIVERY_FOLDERS, momentsDeliveryFolderOptions } from "../src/modules/shared/moments-delivery-plan.js";
import { preflightMomentsDelivery, beginMomentsDelivery, appendMomentsDelivery, finishMomentsDelivery, abortMomentsDelivery } from "../src/modules/creation-studio/host/moments-delivery.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deliverySource = await fs.readFile(path.join(root, "src/modules/creation-studio/host/moments-delivery.mjs"), "utf8");
assert.match(deliverySource, /mapWithConcurrency\(entries, async/, "交付原图核查必须并发处理，避免 NAS 原图逐张串行读取导致界面长时间卡住");
assert.match(deliverySource, /PREFLIGHT_CONCURRENCY = 4/, "交付原图核查并发度必须受控");
assert.match(deliverySource, /mapWithConcurrency\(session\.originals, async/, "交付原图复制必须并发处理，避免 SMB 原图逐张复制导致输出长时间卡住");

const testRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-delivery-test-"));
const destination = path.join(testRoot, "deliveries");
const checks = [];
const check = (name) => checks.push(name);
const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
await fs.mkdir(destination);
const source = await sharp({ create: { width: 1800, height: 2400, channels: 4, background: "#6b4f2d" } }).png().toBuffer();
const originalPath = path.join(testRoot, "source.PNG");
await fs.writeFile(originalPath, source);
const descriptor = { filePath: originalPath, sha256: digest(source), bytes: source.length, extension: ".PNG", sourceName: "source.PNG" };
const resolveOriginal = async (image) => { if (image.missing) throw new Error("原图缺失"); return descriptor; };
const image = (id) => ({ id, name: `photo-${id}.PNG` });
const project = { projectId: "delivery-test", projectName: "客户甲", posts: [
  { id: "newer", datetime: "2026-11-05", images: [image("c"), image("d")] },
  { id: "older", datetime: "2026-11-01", images: [image("b"), image("a")] },
] };
const plan = buildMomentsDeliveryPlan(project);
const jpeg = await sharp({ create: { width: 390, height: 845, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
const jpegDataUrl = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
async function appendAll(session) { for (const name of session.previewNames) await appendMomentsDelivery({ sessionId: session.sessionId, name, jpegDataUrl }); }
async function verifyGroupCaptions(result, expected) {
  assert.equal(result.groupCaptionCount, expected.length);
  const manifest = JSON.parse(await fs.readFile(path.join(result.directory, "交付校验清单.json"), "utf8"));
  const entries = [];
  for (const [groupIndex, directory, text, count = 1] of expected) {
    const relativePath = `${directory}/文案.txt`;
    assert.equal(await fs.readFile(path.join(result.directory, relativePath), "utf8"), text, relativePath);
    entries.push({ groupIndex, relativePath, count, bytes: Buffer.byteLength(text), sha256: digest(text) });
  }
  assert.deepEqual(manifest.groupCaptions, entries);
}
try {
  assert.deepEqual(plan.groups.map((group) => group.directory), ["6-第一组", "7-第二组"]);
  assert.deepEqual(plan.groups[0].images.map((entry) => entry.image.id), ["b", "a"]);
  const namedPlan = buildMomentsDeliveryPlan({ posts: [{ id: "named", datetime: "2026-11-01", text: "今晚去吃饭 🍜 / A", images: [image("named")] }] });
  assert.equal(namedPlan.previews[0].name, "1-第一组-今晚去吃饭 🍜 - A.jpg");
  assert.equal(namedPlan.timelineName, "0-朋友圈主页完整长图.jpg");
  const duplicateTextPlan = buildMomentsDeliveryPlan({ posts: [
    { id: "same-a", datetime: "2026-11-01", text: "同一条文案", images: [image("same-a")] },
    { id: "same-b", datetime: "2026-11-01", text: "同一条文案", images: [image("same-b")] },
  ] });
  assert.equal(new Set(duplicateTextPlan.previews.map((entry) => entry.name)).size, duplicateTextPlan.previews.length);
  assert.equal(momentsDeliveryFolderOptions(namedPlan).length, 6);
  assert.match(momentsDeliveryFolderOptions(namedPlan)[5].detail, /文案\.txt/);
  assert.deepEqual(namedPlan.groups[0].caption, { name: "文案.txt", count: 1, text: "今晚去吃饭 🍜 / A" });
  assert.deepEqual(momentsDeliveryFolderOptions(namedPlan)[4], { folder: "5-人物原图", kind: "placeholder", title: "人物原图", detail: "空文件夹模板" });
  check("bottom-up group numbering and arranged image order");
  assert.deepEqual([1, 10, 11, 20, 101, 1001, 9999].map(chineseGroupNumber), ["一", "十", "十一", "二十", "一百零一", "一千零一", "九千九百九十九"]);
  check("Chinese folder names across numbering boundaries");
  const series = buildMomentsDeliveryPlan({ posts: [
    { id: "series-top", datetime: "2026-11-01", layoutMode: "single-series", images: [image("top")] },
    { id: "series-bottom", datetime: "2026-11-01", layoutMode: "single-series", images: [image("bottom")] },
  ] });
  assert.equal(series.groups.length, 1);
  assert.equal(new Set(series.previews.map((entry) => entry.name)).size, 2);
  assert.deepEqual(series.previews.map((entry) => entry.subIndex), [1, 2]);
  assert.deepEqual(series.groups[0].images.map((entry) => entry.sequence), [1, 2]);
  check("single-series grouping shares numbering and has unique previews");

  const missing = structuredClone(project);
  missing.posts[1].images[0].missing = true;
  const rejected = await beginMomentsDelivery({ project: missing, destination, resolveOriginal });
  assert.equal(rejected.ok, false);
  assert.deepEqual(rejected.issues.map(({ groupName, imageId }) => ({ groupName, imageId })), [{ groupName: "第一组", imageId: "b" }]);
  assert.deepEqual(await fs.readdir(destination), []);
  check("missing originals fail before creating output and identify exact group/image");

  const changed = await preflightMomentsDelivery(project, async () => ({ ...descriptor, sha256: "0".repeat(64) }));
  assert.equal(changed.ok, false);
  check("source hash mismatch rejects original");
  const first = await beginMomentsDelivery({ project, destination, resolveOriginal });
  assert.equal(first.imageCount, 4);
  await assert.rejects(finishMomentsDelivery(first.sessionId), /尚未全部生成/);
  check("finish cannot succeed without every publish preview and homepage long image");
  await assert.rejects(appendMomentsDelivery({ sessionId: first.sessionId, name: "../../escape.jpg", jpegDataUrl }), /文件名/);
  await assert.rejects(appendMomentsDelivery({ sessionId: first.sessionId, name: first.previewNames[0], jpegDataUrl: "data:image/jpeg;base64,AAAA" }), /不完整/);
  await appendAll(first);
  await assert.rejects(appendMomentsDelivery({ sessionId: first.sessionId, name: first.previewNames[0], jpegDataUrl }), /重复/);
  check("reject path traversal, malformed preview and duplicate preview");
  const finished = await finishMomentsDelivery(first.sessionId);
  assert.equal(finished.verified, true);
  assert.equal(path.basename(finished.directory), "客户甲-交付");
  for (const folder of [...MOMENTS_DELIVERY_FOLDERS, ...plan.groups.map((group) => group.directory)]) assert.equal((await fs.stat(path.join(finished.directory, folder))).isDirectory(), true);
  for (const folder of MOMENTS_DELIVERY_FOLDERS.slice(1)) assert.deepEqual(await fs.readdir(path.join(finished.directory, folder)), []);
  const names = await fs.readdir(path.join(finished.directory, "6-第一组"));
  assert.deepEqual(names.sort(), ["1-第一组-无配文.jpg", "文案.txt", "第一组1.PNG", "第一组2.PNG"]);
  await verifyGroupCaptions(finished, [[1, "6-第一组", "（无配文）"], [2, "7-第二组", "（无配文）"]]);
  assert.deepEqual(await fs.readFile(path.join(finished.directory, "6-第一组", "1-第一组-无配文.jpg")), jpeg);
  const originalCopy = await fs.readFile(path.join(finished.directory, "6-第一组", "第一组1.PNG"));
  assert.equal(digest(originalCopy), digest(source));
  assert.deepEqual(originalCopy, source);
  assert.equal((await sharp(originalCopy).metadata()).height, 2400);
  check("all required folders and zero-compression original bytes with preserved extension");
  const manifestText = await fs.readFile(path.join(finished.directory, "交付校验清单.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.originals.length, 4);
  assert.equal(manifest.previews.length, 3);
  assert.equal(manifestText.includes(testRoot), false);
  assert.equal(manifestText.includes("filePath"), false);
  check("delivery checksum manifest excludes private local paths");

  const fancy = "𝑺𝒖𝒏𝒏𝒚 𝑫𝒂𝒚☀️";
  const emoji = "👨‍👩‍👧‍👦👍🏽🇨🇳1️⃣";
  const longText = '𝟏𝟐\\/:*?"<>|\u0007\u200b' + "长文".repeat(60);
  const captions = [fancy, "  第一行\n第二行  ", fancy, "", emoji, longText];
  const baiduProject = {
    projectId: "baidu-test", projectName: "客户𝟏𝟐🌙",
    posts: captions.map((text, index) => ({
      id: String(index), datetime: "2026-11-01", manualOrder: captions.length - index,
      layoutMode: index === 1 || index === 2 ? "single-series" : "standard",
      text, images: [image(String(index))],
    })),
  };
  const beforeDelivery = structuredClone(baiduProject);
  const summaryPath = "1-发布排版/文案汇总.txt";
  assert.equal(buildMomentsDeliveryPlan(baiduProject).previews[0].name, "1-第一组-" + fancy + ".jpg");
  assert.equal(manifest.captionSummary, undefined);
  await assert.rejects(fs.stat(path.join(finished.directory, summaryPath)), { code: "ENOENT" });
  const compatible = buildMomentsDeliveryPlan(baiduProject, { baiduCompatible: true });
  const expectedText = [
    "01｜第一组\n" + fancy, "02｜第二组 · 第1条\n" + captions[1], "03｜第二组 · 第2条\n" + fancy,
    "04｜第三组\n（无配文）", "05｜第四组\n" + emoji, "06｜第五组\n" + longText,
  ].join("\n\n") + "\n";
  assert.deepEqual(compatible.captionSummary, { name: "文案汇总.txt", count: captions.length, text: expectedText });
  const firstName = "1-第一组-Sunny Day.jpg";
  assert.equal(compatible.previews[0].name, firstName);
  assert.equal(compatible.previews[4].name, "4-第四组-发布排版.jpg");
  assert.match(compatible.previews[5].name, /^5-第五组-12 长文/);
  for (const { name } of compatible.previews) {
    assert.ok(Buffer.byteLength(name) <= 180);
    assert.doesNotMatch(name, /[\\/:*?"<>|\p{C}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20e3\ufe0f\ufffd]/u);
  }
  check("Baidu names and complete ordered captions preserve repeats, series, whitespace and blank entries");

  const baiduDestination = path.join(testRoot, "baidu");
  await fs.mkdir(baiduDestination);
  async function deliverCompatible(selectedFolders) {
    const session = await beginMomentsDelivery({ project: baiduProject, destination: baiduDestination, resolveOriginal, baiduCompatible: true, selectedFolders });
    await appendAll(session);
    return finishMomentsDelivery(session.sessionId);
  }
  const published = await deliverCompatible(["1-发布排版", "6-第一组"]);
  assert.equal(path.basename(published.directory), "客户12-交付");
  assert.equal(published.captionSummaryCount, captions.length);
  await verifyGroupCaptions(published, [[1, "6-第一组", fancy]]);
  for (const folder of ["1-发布排版", "6-第一组"]) assert.deepEqual(await fs.readFile(path.join(published.directory, folder, firstName)), jpeg);
  const publishedManifest = JSON.parse(await fs.readFile(path.join(published.directory, "交付校验清单.json"), "utf8"));
  assert.deepEqual(publishedManifest.captionSummary, {
    relativePath: summaryPath, count: captions.length, bytes: Buffer.byteLength(expectedText), sha256: digest(expectedText),
  });
  const groupOnly = await deliverCompatible(["10-第五组", "7-第二组", "8-第三组", "9-第四组"]);
  assert.equal(path.basename(groupOnly.directory), "客户12-交付-02");
  assert.equal(groupOnly.captionSummaryCount, 0);
  assert.deepEqual((await fs.readdir(groupOnly.directory)).sort(), ["10-第五组", "7-第二组", "8-第三组", "9-第四组", "交付校验清单.json"]);
  await verifyGroupCaptions(groupOnly, [
    [2, "7-第二组", `第1条\n${captions[1]}\n\n第2条\n${fancy}`, 2],
    [3, "8-第三组", "（无配文）"], [4, "9-第四组", emoji], [5, "10-第五组", longText],
  ]);
  check("Selected groups retain exact captions in release order without the summary folder, including series, emoji and long text");
  assert.equal(await fs.readFile(path.join(published.directory, summaryPath), "utf8"), expectedText);
  assert.deepEqual(baiduProject, beforeDelivery);
  check("Baidu summary and checksum only with publish folder, safe repeat export without touching project");

  const pending = await beginMomentsDelivery({
    project: baiduProject, destination: baiduDestination, resolveOriginal,
    baiduCompatible: true, selectedFolders: ["1-发布排版"],
  });
  await appendAll(pending);
  const baiduStaging = (await fs.readdir(baiduDestination)).find(name => name.startsWith(".morrow-delivery-"));
  await fs.writeFile(path.join(baiduDestination, baiduStaging, summaryPath), "截断的文案");
  await assert.rejects(finishMomentsDelivery(pending.sessionId), /文案汇总文件校验失败/);
  assert.deepEqual((await fs.readdir(baiduDestination)).sort(), ["客户12-交付", "客户12-交付-02"]);
  check("Baidu delivery rejects modified caption summary and removes staging");

  const profileDestination = path.join(testRoot, "profile-deliveries");
  await fs.mkdir(profileDestination);
  const profileHash = digest(source);
  const profileProject = {
    projectId: "profile-delivery-test",
    projectName: "客户头像背景",
    profile: {
      avatarAsset: { assetId: `sha256:${profileHash}`, hash: profileHash },
      coverAsset: { assetId: `sha256:${profileHash}`, hash: profileHash },
    },
    posts: [{ id: "profile-post", datetime: "2026-11-01", images: [image("profile-post-image")] }],
  };
  const profilePlan = buildMomentsDeliveryPlan(profileProject);
  assert.deepEqual(profilePlan.profileAssets.map(({ key, name }) => ({ key, name })), [{ key: "avatar", name: "头像" }, { key: "cover", name: "背景图" }]);
  const resolveWithProfile = async (candidate) => candidate?.profileAsset ? { ...descriptor, sourceName: candidate.profileAssetKey === "avatar" ? "头像.PNG" : "背景图.PNG" } : descriptor;
  const profileSession = await beginMomentsDelivery({ project: profileProject, destination: profileDestination, resolveOriginal: resolveWithProfile });
  await appendAll(profileSession);
  const profileFinished = await finishMomentsDelivery(profileSession.sessionId);
  const profileFolder = path.join(profileFinished.directory, "4-头像背景图");
  assert.deepEqual((await fs.readdir(profileFolder)).sort(), ["头像.PNG", "背景图.PNG"]);
  assert.deepEqual(await fs.readFile(path.join(profileFolder, "头像.PNG")), source);
  assert.deepEqual(await fs.readFile(path.join(profileFolder, "背景图.PNG")), source);
  assert.equal((await fs.stat(path.join(profileFinished.directory, "6-第一组"))).isDirectory(), true);
  assert.equal((await fs.stat(path.join(profileFinished.directory, "6-第一组", "1-第一组-无配文.jpg"))).isFile(), true);
  check("头像和背景图按原图无压缩复制到第四个模板文件夹，朋友圈组从第六个文件夹开始");

  const selectedDestination = path.join(testRoot, "selected-deliveries");
  await fs.mkdir(selectedDestination);
  const selected = await beginMomentsDelivery({ project, destination: selectedDestination, resolveOriginal, selectedFolders: ["6-第一组"] });
  assert.deepEqual(selected.previewNames.sort(), ["1-第一组-无配文.jpg"].sort());
  await appendAll(selected);
  const selectedFinished = await finishMomentsDelivery(selected.sessionId);
  assert.deepEqual((await fs.readdir(selectedFinished.directory)).sort(), ["6-第一组", "交付校验清单.json"].sort());
  assert.deepEqual((await fs.readdir(path.join(selectedFinished.directory, "6-第一组"))).sort(), ["1-第一组-无配文.jpg", "文案.txt", "第一组1.PNG", "第一组2.PNG"]);
  await verifyGroupCaptions(selectedFinished, [[1, "6-第一组", "（无配文）"]]);
  check("模板勾选只创建并输出选中的文件夹");

  for (const remove of [false, true]) {
    const session = await beginMomentsDelivery({ project, destination: selectedDestination, resolveOriginal, selectedFolders: ["7-第二组"] });
    await appendAll(session);
    const stage = (await fs.readdir(selectedDestination)).find(name => name.startsWith(".morrow-delivery-"));
    const file = path.join(selectedDestination, stage, "7-第二组", "文案.txt");
    if (remove) await fs.unlink(file);
    else await fs.writeFile(file, "（有配文）"); // same UTF-8 length as （无配文）
    await assert.rejects(finishMomentsDelivery(session.sessionId), /组文案文件校验失败/);
    assert.deepEqual(await fs.readdir(selectedDestination), [path.basename(selectedFinished.directory)]);
  }
  check("Missing or same-size tampered group text cancels the transaction and preserves previous output");

  const placeholderDestination = path.join(testRoot, "placeholder-deliveries");
  await fs.mkdir(placeholderDestination);
  const placeholder = await beginMomentsDelivery({ project, destination: placeholderDestination, resolveOriginal: async () => { throw new Error("Empty template must not resolve originals"); }, selectedFolders: ["5-人物原图"] });
  assert.deepEqual(placeholder.previewNames, []);
  assert.equal(placeholder.imageCount, 0);
  const placeholderFinished = await finishMomentsDelivery(placeholder.sessionId);
  await verifyGroupCaptions(placeholderFinished, []);
  assert.deepEqual((await fs.readdir(placeholderFinished.directory)).sort(), ["5-人物原图", "交付校验清单.json"].sort());
  assert.deepEqual(await fs.readdir(path.join(placeholderFinished.directory, "5-人物原图")), []);
  check("第五项人物原图可单独勾选、创建空目录；取消勾选不创建且不改变原图和预览命名");

  const repeat = await beginMomentsDelivery({ project, destination, resolveOriginal });
  await appendAll(repeat);
  const repeated = await finishMomentsDelivery(repeat.sessionId);
  assert.equal(path.basename(repeated.directory), "客户甲-交付 (2)");
  assert.equal(await fs.readFile(path.join(finished.directory, "交付校验清单.json"), "utf8"), manifestText);
  check("repeated output retains original delivery unchanged");

  const canceled = await beginMomentsDelivery({ project, destination, resolveOriginal });
  await abortMomentsDelivery(canceled.sessionId);
  await abortMomentsDelivery(canceled.sessionId);
  assert.equal((await fs.readdir(destination)).some((name) => name.startsWith(".morrow-delivery-")), false);
  await assert.rejects(finishMomentsDelivery(canceled.sessionId), /已失效/);
  check("cancel is idempotent and removes only owned staging directory");

  const busy = await beginMomentsDelivery({ project, destination, resolveOriginal });
  const pendingAppend = appendMomentsDelivery({ sessionId: busy.sessionId, name: busy.previewNames[0], jpegDataUrl });
  await Promise.all([pendingAppend, abortMomentsDelivery(busy.sessionId)]);
  assert.equal((await fs.readdir(destination)).some((name) => name.startsWith(".morrow-delivery-")), false);
  check("cancel waits for active file write and then removes staging");

  const finalizing = await beginMomentsDelivery({ project, destination, resolveOriginal });
  await appendAll(finalizing);
  const pendingFinish = finishMomentsDelivery(finalizing.sessionId);
  const pendingAbort = abortMomentsDelivery(finalizing.sessionId);
  await assert.rejects(pendingFinish, /已取消/);
  await pendingAbort;
  assert.equal((await fs.readdir(destination)).length, 2);
  check("cancel during final verification does not publish partial delivery");

  const tampered = await beginMomentsDelivery({ project, destination, resolveOriginal });
  await appendAll(tampered);
  const staging = (await fs.readdir(destination)).find((name) => name.startsWith(".morrow-delivery-"));
  await fs.appendFile(path.join(destination, staging, "6-第一组", "第一组1.PNG"), "corruption");
  await assert.rejects(finishMomentsDelivery(tampered.sessionId), /交付文件校验失败/);
  await abortMomentsDelivery(tampered.sessionId);
  assert.equal((await fs.readdir(destination)).length, 2);
  assert.deepEqual(await fs.readFile(originalPath), source);
  check("final tamper validation blocks success; originals stay untouched");

  const liveDestination = path.join(testRoot, "live");
  await fs.mkdir(liveDestination);
  const movie = await fs.readFile(path.join(root, "scripts/fixtures/live-photo-synthetic-motion.mov"));
  const poster = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#b22a16" } })
    .jpeg({ progressive: true }).withMetadata({ orientation: 6 }).toBuffer();
  async function liveSource(filename, memberName, bytes) {
    const archive = zip([[memberName, bytes], ["motion.MOV", movie]]);
    const filePath = path.join(testRoot, filename);
    await fs.writeFile(filePath, archive);
    return { filePath, extension: path.extname(filename), sha256: digest(archive), bytes: archive.length, sourceName: filename };
  }
  const live = await liveSource("live.livp", "image.jpg", poster);
  const pngLive = await liveSource("photo.LIBP", "photo.PNG", source);
  // An EXIF-style embedded JPEG and a movie appended to the outer JPEG must
  // neither truncate the photo at the first EOI nor leak the motion track.
  const app = Buffer.from([0xff, 0xef, 0, 6, 0xff, 0xd8, 0xff, 0xd9]);
  const embedded = Buffer.concat([poster.subarray(0, 2), app, poster.subarray(2)]);
  const tailed = await liveSource("tail.livp", "image.jpg", Buffer.concat([embedded, movie]));
  const staticImage = (id, original) => ({ id, original, livePhotoEnabled: false });
  const mixed = { projectName: "Mixed", posts: [
    { id: "one", datetime: "2026-11-01", images: [staticImage("off", live), { id: "on", original: live }, staticImage("plain", descriptor)] },
    { id: "two", datetime: "2026-11-02", images: [{ id: "again", original: live, livePhotoEnabled: true }, staticImage("png", pngLive), staticImage("tail", tailed)] },
  ] };
  const deliveryOptions = { project: mixed, destination: liveDestination, resolveOriginal: async (item) => item.original };
  assert.match(momentsDeliveryFolderOptions(buildMomentsDeliveryPlan(mixed))[5].detail, /3 张照片（含 1 张静态 JPG）/);
  const mixedSession = await beginMomentsDelivery(deliveryOptions);
  await appendAll(mixedSession);
  const mixedResult = await finishMomentsDelivery(mixedSession.sessionId);
  assert.equal(mixedResult.staticJpegCount, 3);
  const output = (relative) => fs.readFile(path.join(mixedResult.directory, relative));
  assert.deepEqual(await output("6-第一组/第一组1.jpg"), poster);
  assert.deepEqual(await output("6-第一组/第一组2.livp"), await fs.readFile(live.filePath));
  assert.deepEqual(await output("6-第一组/第一组3.PNG"), source);
  assert.deepEqual(await output("7-第二组/第二组1.livp"), await fs.readFile(live.filePath));
  assert.deepEqual(await output("7-第二组/第二组3.jpg"), embedded);
  const jpg = await sharp(await output("7-第二组/第二组2.jpg")).metadata();
  assert.deepEqual([jpg.format, jpg.width, jpg.height], ["jpeg", 1800, 2400]);
  const mixedManifest = JSON.parse(await output("交付校验清单.json"));
  assert.equal(mixedManifest.originals.length, 6);
  for (const entry of mixedManifest.originals) {
    const data = await output(entry.relativePath);
    assert.equal(entry.bytes, data.length);
    assert.equal(entry.sha256, digest(data));
  }
  check("Live switches are per occurrence, default to package, preserve rotated JPEG bytes, omit motion tails and retain full dimensions");
  check("Checksum manifest verifies actual delivered JPGs, original packages and ordinary source files");

  const oneStill = (original) => ({ ...deliveryOptions, project: { projectName: "Still", posts: [{ id: "still", images: [staticImage("off", original)] }] }, selectedFolders: ["6-第一组"] });
  if (process.platform === "darwin") {
    const jpgPath = path.join(testRoot, "rotated.jpg");
    const heicPath = path.join(testRoot, "rotated.heic");
    await fs.writeFile(jpgPath, poster);
    execFileSync("/usr/bin/sips", ["-s", "format", "heic", jpgPath, "--out", heicPath]);
    const heic = await liveSource("rotated.libp", "photo.HEIC", await fs.readFile(heicPath));
    const heicSession = await beginMomentsDelivery(oneStill(heic));
    await appendAll(heicSession);
    const heicResult = await finishMomentsDelivery(heicSession.sessionId);
    const meta = await sharp(path.join(heicResult.directory, "6-第一组", "第一组1.jpg")).metadata();
    assert.equal(meta.format, "jpeg");
    assert.deepEqual(meta.autoOrient, { width: 240, height: 320 });
    check("HEIC member converts to native-resolution JPEG with correct EXIF orientation");
  }

  const stale = { ...live, filePath: path.join(testRoot, "changed.livp") };
  await fs.writeFile(stale.filePath, Buffer.alloc(live.bytes));
  await assert.rejects(beginMomentsDelivery(oneStill(stale)), /第一组第 1 张.*原包缺失或已改变/);
  const invalid = await liveSource("invalid.livp", "image.jpg", poster.subarray(0, -2));
  await assert.rejects(beginMomentsDelivery(oneStill(invalid)), /第一组第 1 张.*JPEG 照片不完整/);
  assert.equal((await fs.readdir(liveDestination)).some((name) => name.startsWith(".morrow-delivery-")), false);
  const fallback = await beginMomentsDelivery(oneStill({ ...stale, fallbackFilePath: live.filePath }));
  await appendAll(fallback);
  const fallbackStage = (await fs.readdir(liveDestination)).find((name) => name.startsWith(".morrow-delivery-"));
  const stagedJpg = path.join(liveDestination, fallbackStage, "6-第一组", "第一组1.jpg");
  assert.deepEqual(await fs.readFile(stagedJpg), poster);
  await fs.writeFile(stagedJpg, Buffer.alloc(poster.length));
  await fs.utimes(stagedJpg, new Date(0), new Date(0));
  await assert.rejects(finishMomentsDelivery(fallback.sessionId), /交付文件校验失败/);
  await abortMomentsDelivery(fallback.sessionId);
  assert.equal(digest(await fs.readFile(live.filePath)), live.sha256);
  check("Static delivery rejects changed or damaged sources, accepts verified legacy fallback and detects same-size JPG tampering");
  console.log(JSON.stringify({ result: "passed", checks: checks.length, details: checks }, null, 2));
} finally { await fs.rm(testRoot, { recursive: true, force: true }); }
