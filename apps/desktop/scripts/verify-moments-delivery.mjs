import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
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
  assert.deepEqual(names.sort(), ["1-第一组-无配文.jpg", "第一组1.PNG", "第一组2.PNG"]);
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
  assert.deepEqual((await fs.readdir(path.join(selectedFinished.directory, "6-第一组"))).sort(), ["1-第一组-无配文.jpg", "第一组1.PNG", "第一组2.PNG"]);
  check("模板勾选只创建并输出选中的文件夹");

  const placeholderDestination = path.join(testRoot, "placeholder-deliveries");
  await fs.mkdir(placeholderDestination);
  const placeholder = await beginMomentsDelivery({ project, destination: placeholderDestination, resolveOriginal: async () => { throw new Error("Empty template must not resolve originals"); }, selectedFolders: ["5-人物原图"] });
  assert.deepEqual(placeholder.previewNames, []);
  assert.equal(placeholder.imageCount, 0);
  const placeholderFinished = await finishMomentsDelivery(placeholder.sessionId);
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
  console.log(JSON.stringify({ result: "passed", checks: checks.length, details: checks }, null, 2));
} finally { await fs.rm(testRoot, { recursive: true, force: true }); }
