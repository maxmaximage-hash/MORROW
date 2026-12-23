import crypto from "node:crypto";
import fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { BAIDU_DELIVERY_NAME_BYTES, baiduDeliveryFilePart, buildMomentsDeliveryPlan, deliverLivePhotoAsJpeg, MOMENTS_DELIVERY_FOLDERS, normalizeMomentsDeliverySelection } from "../../shared/moments-delivery-plan.js";
import { LIVE_PHOTO_PACKAGE_LIMIT, readLivePhotoPackage, staticJpegBytes } from "../../shared/media/live-photo-package.mjs";
import { normalizeHeifForSharp, sha256 } from "../../shared/media/library-image-store.mjs";

const sessions = new Map();
const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve("@gravity/watermark-editor"))("sharp");
const safeProjectName = (value) => (String(value || "未命名项目").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/^\.+/, "").trim().slice(0, 80) || "未命名项目");
const PREFLIGHT_CONCURRENCY = 4;
const MANIFEST_NAME = "交付校验清单.json";

// Reserve both copies of each selected preview once. The renderer, append
// and finish steps must agree on the exact names after filename cleanup.
function previewTargetsFor(plan, selection) {
  const directories = new Map(plan.groups.map((group) => [group.index, group.directory]));
  const selected = new Set(selection.groupDirectories);
  const targets = new Map();
  for (const { mainIndex, name } of plan.previews) {
    const paths = [];
    const directory = directories.get(mainIndex);
    if (selection.publishFolder) paths.push(`${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`);
    if (selected.has(directory)) paths.push(`${directory}/${name}`);
    if (!paths.length) continue;
    if (targets.has(name)) throw new Error("交付排版文件名重复");
    targets.set(name, paths);
  }
  if (selection.publishFolder) targets.set(plan.timelineName, [`${MOMENTS_DELIVERY_FOLDERS[0]}/${plan.timelineName}`]);
  return targets;
}

function captionTargetsFor(plan, selection) {
  const selected = new Set(selection.groupDirectories);
  const targets = plan.groups.filter((group) => selected.has(group.directory))
    .map(({ index, directory, caption }) => ({ groupIndex: index, relativePath: `${directory}/${caption.name}`, caption }));
  if (selection.publishFolder && plan.captionSummary) {
    targets.push({ relativePath: `${MOMENTS_DELIVERY_FOLDERS[0]}/${plan.captionSummary.name}`, caption: plan.captionSummary });
  }
  return targets;
}

function assertBaiduName(name) {
  if (!/^[a-zA-Z0-9\u3400-\u4DBF\u4E00-\u9FFF_. -]+$/.test(name) || /[. ]$/.test(name) || Buffer.byteLength(name, "utf8") > BAIDU_DELIVERY_NAME_BYTES) {
    throw new Error("百度网盘兼容检查未通过，请检查交付文件名或目录名");
  }
}

const baiduNameKey = (name) => name.normalize("NFC").toLowerCase();

function checkBaiduTargets({ selection, originals }, previewTargets, captionTargets) {
  const seen = new Set();
  const check = (relativePath, depth) => {
    const parts = relativePath.split("/");
    if (parts.length !== depth) throw new Error("百度网盘交付路径层级无效");
    parts.forEach(assertBaiduName);
    const key = baiduNameKey(relativePath);
    if (seen.has(key)) throw new Error(`百度网盘交付文件名重复：${relativePath}`);
    seen.add(key);
  };
  check(MANIFEST_NAME, 1);
  for (const folder of selection.folders) check(folder, 1);
  for (const original of originals) check(original.relativePath, 2);
  for (const paths of previewTargets.values()) for (const file of paths) check(file, 2);
  for (const { relativePath } of captionTargets) check(relativePath, 2);
}

async function mapWithConcurrency(items, worker, concurrency = PREFLIGHT_CONCURRENCY) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  const settled = await Promise.allSettled(workers);
  const rejected = settled.find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
  return results;
}

function beginStep(session) {
  session.busy = true;
  session.idle = new Promise((resolve) => { session.resolveIdle = resolve; });
}

function endStep(session) {
  session.busy = false;
  session.resolveIdle?.();
}

async function removeStaging(session) {
  session.closed = true;
  sessions.delete(session.token);
  await fs.rm(session.directory, { recursive: true, force: true });
}

async function fileFingerprint(filePath, shouldCancel) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(filePath)) {
    if (shouldCancel?.()) throw new Error("交付输出已取消");
    hash.update(chunk);
    bytes += chunk.length;
  }
  if (shouldCancel?.()) throw new Error("交付输出已取消");
  return { sha256: hash.digest("hex"), bytes };
}

async function extractDeliveryJpeg(original, shouldCancel) {
  // Resolve the occurrence against its original package, never a shared
  // display hash. Different packages may have the same scaled poster.
  if (original.bytes > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error("Live Photo 原包超过 256 MB");
  for (const file of new Set([original.filePath, original.fallbackFilePath].filter(Boolean))) {
    if (shouldCancel()) throw new Error("交付输出已取消");
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size !== original.bytes) continue;
    const bytes = await fs.readFile(file);
    if (bytes.length !== original.bytes || sha256(bytes) !== original.sha256) continue;
    const { posterBuffer } = await readLivePhotoPackage(bytes, { sourceName: original.extension });
    if (shouldCancel()) throw new Error("交付输出已取消");
    const still = await normalizeHeifForSharp(posterBuffer);
    const photo = sharp(still, { failOn: "error", limitInputPixels: 200_000_000 });
    const { format, width, height } = await photo.metadata();
    if (!width || !height) throw new Error("无法读取静态照片尺寸");
    if (format === "jpeg") return staticJpegBytes(still);
    return photo.rotate().flatten({ background: "#ffffff" })
      .jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();
  }
  throw new Error("Live Photo 原包缺失或已改变，请重新关联原图");
}

export async function preflightMomentsDelivery(project, resolveOriginal, { shouldCancel, verifySourceContent = true, selectedFolders, baiduCompatible } = {}) {
  if (!project || !Array.isArray(project.posts) || !project.posts.length) throw new Error("当前项目还没有可交付的朋友圈内容");
  const plan = buildMomentsDeliveryPlan(project, { baiduCompatible: baiduCompatible === true });
  const selection = normalizeMomentsDeliverySelection(plan, selectedFolders);
  const entries = [
    ...(selection.profileFolder ? plan.profileAssets.map((profile) => ({ profile })) : []),
    ...plan.groups.filter((group) => selection.groupDirectories.includes(group.directory)).flatMap((group) => group.images.map((entry) => ({ group, entry }))),
  ];
  const checked = await mapWithConcurrency(entries, async ({ group, entry, profile }) => {
    try {
      if (shouldCancel?.()) throw new Error("交付输出已取消");
      // Profile assets are resolved through their canonical Library asset
      // reference. The creation host expands this reference to the linked
      // original using the same source resolver as post images.
      const image = profile
        ? { ...profile.asset, profileAsset: true, profileAssetKey: profile.key, name: profile.name }
        : entry.image;
      const source = await resolveOriginal(image);
      if (!source?.filePath || !/^[a-f0-9]{64}$/.test(String(source.sha256 || "")) || !Number.isSafeInteger(source.bytes) || source.bytes <= 0) throw new Error("缺少可核验的原图来源，请重新关联原图");
      if (!/^\.[a-zA-Z0-9]{1,8}$/.test(source.extension || "")) throw new Error("原图文件格式无效");
      if (verifySourceContent) {
        const verified = source.verifiedFingerprint;
        const actual = verified?.sha256 === source.sha256 && verified?.bytes === source.bytes
          ? verified
          : await fileFingerprint(source.filePath);
        if (actual.sha256 !== source.sha256 || actual.bytes !== source.bytes) throw new Error("原图已改变或损坏，请重新关联原图");
      }
      if (shouldCancel?.()) throw new Error("交付输出已取消");
      if (profile) return { source, profileKey: profile.key, groupName: "头像背景图", sourceName: profile.name, relativePath: `${MOMENTS_DELIVERY_FOLDERS[3]}/${profile.name}${source.extension}` };
      const staticJpeg = deliverLivePhotoAsJpeg(image, source.extension);
      return { source, staticJpeg, groupIndex: group.index, groupName: group.name, postId: entry.postId, imageId: entry.image.id, imageIndex: entry.imageIndex, sequence: entry.sequence, relativePath: `${group.directory}/${group.name}${entry.sequence}${staticJpeg ? ".jpg" : source.extension}` };
    } catch (error) {
      if (profile) return { issue: { profileKey: profile.key, groupName: "头像背景图", name: profile.name, message: error?.message || "原图无法读取" } };
      return { issue: { groupIndex: group.index, groupName: group.name, postId: entry.postId, imageId: entry.image.id, imageIndex: entry.imageIndex, sequence: entry.sequence, name: String(entry.image?.name || "未命名图片"), message: error?.message || "原图无法读取" } };
    }
  });
  const originals = checked.filter((item) => item.source).map(({ source, ...metadata }) => ({ ...source, ...metadata }));
  const issues = checked.filter((item) => item.issue).map((item) => item.issue);
  return { ok: issues.length === 0, issues, plan, selection, originals };
}

export async function beginMomentsDelivery({ project, destination, resolveOriginal, shouldCancel, verifySourceContent = false, selectedFolders, baiduCompatible, automatic } = {}) {
  const checked = await preflightMomentsDelivery(project, resolveOriginal, { shouldCancel, verifySourceContent, selectedFolders, baiduCompatible });
  if (!checked.ok) return { ok: false, issues: checked.issues };
  const { plan, selection, originals } = checked;
  const previewTargets = previewTargetsFor(plan, selection);
  const captionTargets = captionTargetsFor(plan, selection);
  const projectName = plan.baiduCompatible ? baiduDeliveryFilePart(project.projectName, "未命名项目") : safeProjectName(project.projectName);
  if (plan.baiduCompatible) checkBaiduTargets(checked, previewTargets, captionTargets);
  const destinationPath = path.resolve(String(destination || ""));
  if (!destination || !(await fs.stat(destinationPath)).isDirectory()) throw new Error("交付输出目录不可用");
  const token = crypto.randomUUID();
  const directory = await fs.mkdtemp(path.join(destinationPath, ".morrow-delivery-"));
  const session = { token, directory, automatic, destination: destinationPath, projectName, projectId: String(project.projectId || ""), plan, selection, originals, previewTargets, previews: new Map(), verifiedTargets: new Map(), createdAt: new Date().toISOString(), busy: false, closed: false };
  sessions.set(token, session);
  beginStep(session);
  try {
    for (const folder of session.selection.folders) await fs.mkdir(path.join(directory, folder));
    if (automatic) {
      if (selection.folders.length !== MOMENTS_DELIVERY_FOLDERS.length + plan.groups.length ||
        !plan.groups.length || plan.profileAssets.length !== 2) {
        throw new Error("自动交付需要全部分组、头像和背景图，请先关联两张资料原图");
      }
      const pendingBytes = originals.reduce((sum, asset) => sum + (asset.staticJpeg ? 0 : asset.bytes), 0)
        + captionTargets.reduce((sum, { caption }) => sum + Buffer.byteLength(caption.text), 0);
      session.extra = await automatic.collect(directory, () => session.cancelRequested || shouldCancel?.(), pendingBytes);
      automatic.onProgress({ label: "正在归集各组照片和头像背景图", current: 0, total: originals.length });
    }
    session.captions = await mapWithConcurrency(captionTargets, async ({ caption, ...target }) => {
      if (session.cancelRequested || shouldCancel?.()) throw new Error("交付输出已取消");
      const bytes = Buffer.from(caption.text, "utf8");
      await fs.writeFile(path.join(directory, target.relativePath), bytes, { flag: "wx" });
      return { ...target, count: caption.count, bytes: bytes.length, sha256: sha256(bytes) };
    });
    let copiedCount = 0;
    await mapWithConcurrency(session.originals, async (original) => {
      if (session.cancelRequested || shouldCancel?.()) throw new Error("交付输出已取消");
      const target = path.join(directory, original.relativePath);
      let expected = original;
      if (original.staticJpeg) {
        const canceled = () => session.cancelRequested || shouldCancel?.();
        const jpeg = await extractDeliveryJpeg(original, canceled).catch((error) => {
          throw new Error(`${original.groupName}第 ${original.sequence} 张静态 JPG 提取失败：${error.message}`);
        });
        if (canceled()) throw new Error("交付输出已取消");
        expected = { sha256: sha256(jpeg), bytes: jpeg.length };
        await fs.writeFile(target, jpeg, { flag: "wx" });
      } else {
        await fs.copyFile(original.filePath, target, constants.COPYFILE_EXCL);
      }
      let copied = await fileFingerprint(target, shouldCancel);
      // If an Eagle file was edited in place after it was linked, use the
      // immutable MORROW archive for legacy projects that still have one.
      // New Eagle imports have no fallback and correctly fail with a source
      // mismatch instead of silently delivering a different photo.
      if (!original.staticJpeg && (copied.sha256 !== original.sha256 || copied.bytes !== original.bytes)
        && original.fallbackFilePath && original.fallbackFilePath !== original.filePath) {
        await fs.rm(target, { force: true });
        await fs.copyFile(original.fallbackFilePath, target, constants.COPYFILE_EXCL);
        copied = await fileFingerprint(target, shouldCancel);
      }
      if (copied.sha256 !== expected.sha256 || copied.bytes !== expected.bytes) {
        const label = original.profileKey ? `${original.profileKey === "avatar" ? "头像" : "背景图"}原图` : `${original.groupName}第 ${original.sequence} 张原图`;
        throw new Error(`${label}复制校验失败`);
      }
      const copiedStat = await fs.stat(target);
      automatic?.onProgress({ label: "正在归集各组照片和头像背景图", current: ++copiedCount, total: originals.length });
      session.verifiedTargets.set(original.relativePath, { ...copied, size: copiedStat.size, mtimeMs: copiedStat.mtimeMs, ino: copiedStat.ino });
    });
    if (session.cancelRequested || shouldCancel?.()) throw new Error("交付输出已取消");
    return { sessionId: token, groupCount: selection.groupDirectories.length, imageCount: originals.length, previewNames: [...previewTargets.keys()] };
  } catch (error) {
    await removeStaging(session);
    throw error;
  } finally { endStep(session); }
}

function activeSession(token) {
  const session = sessions.get(String(token || ""));
  if (!session || session.closed || session.cancelRequested) throw new Error("交付输出会话已失效，请重新开始");
  if (session.busy) throw new Error("交付输出正在处理，请等待当前步骤完成");
  return session;
}

export async function appendMomentsDelivery({ sessionId, name, jpegDataUrl }) {
  const session = activeSession(sessionId);
  const relativePaths = session.previewTargets.get(name);
  if (!relativePaths || session.previews.has(name)) throw new Error("交付排版文件名重复或不属于当前项目");
  const match = String(jpegDataUrl || "").match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) throw new Error("发布排版必须是完整 JPEG 截图");
  const buffer = Buffer.from(match[1], "base64");
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) throw new Error("发布排版截图不完整");
  beginStep(session);
  try {
    const metadata = await sharp(buffer, { failOn: "error", limitInputPixels: false }).metadata();
    if (metadata.format !== "jpeg" || !metadata.width || !metadata.height) throw new Error("发布排版截图无法读取");
    const expectedFingerprint = { sha256: crypto.createHash("sha256").update(buffer).digest("hex"), bytes: buffer.length };
    for (const relativePath of relativePaths) {
      const filePath = path.join(session.directory, relativePath);
      await fs.writeFile(filePath, buffer, { flag: "wx" });
      const actual = await fileFingerprint(filePath);
      if (actual.sha256 !== expectedFingerprint.sha256 || actual.bytes !== expectedFingerprint.bytes) throw new Error("排版图片写入校验失败");
    }
    session.previews.set(name, { ...expectedFingerprint, relativePaths });
    return { saved: true, previewCount: session.previews.size };
  } finally { endStep(session); }
}

export async function finishMomentsDelivery(sessionId) {
  const session = activeSession(sessionId);
  if (session.previewTargets.size !== session.previews.size) throw new Error("发布排版或主页长图尚未全部生成，交付尚未完成");
  beginStep(session);
  let reservedDirectory = "";
  try {
    for (const original of session.originals) {
      const target = path.join(session.directory, original.relativePath);
      const verified = session.verifiedTargets.get(original.relativePath);
      const stat = await fs.stat(target).catch(() => null);
      if (!verified || !stat || stat.size !== verified.size) {
        const label = original.profileKey ? `${original.profileKey === "avatar" ? "头像" : "背景图"}原图` : `${original.groupName}第 ${original.sequence} 张`;
        throw new Error(`${label}交付文件校验失败`);
      }
      // The copy step already compared the complete SHA-256. Re-read only if
      // the target's size or identity changed while previews were captured;
      // this avoids hashing the same NAS/local file a third time on every run.
      if (stat.mtimeMs !== verified.mtimeMs || stat.ino !== verified.ino) {
        const actual = await fileFingerprint(target);
        if (actual.sha256 !== verified.sha256 || actual.bytes !== verified.bytes) {
          const label = original.profileKey ? `${original.profileKey === "avatar" ? "头像" : "背景图"}原图` : `${original.groupName}第 ${original.sequence} 张`;
          throw new Error(`${label}交付文件校验失败`);
        }
      }
    }
    for (const [name, fingerprint] of session.previews) {
      for (const relativePath of fingerprint.relativePaths || [`${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`]) {
        const actual = await fileFingerprint(path.join(session.directory, relativePath));
        if (actual.sha256 !== fingerprint.sha256 || actual.bytes !== fingerprint.bytes) throw new Error(`排版文件校验失败：${name}`);
      }
    }
    // A readable checksum manifest travels with the delivery. Local source paths
    // stay in the Library and are deliberately excluded from customer files.
    const originals = session.originals.map(({ relativePath, sourceName, groupIndex, sequence, profileKey }) => {
      const { sha256, bytes } = session.verifiedTargets.get(relativePath);
      return { relativePath, sha256, bytes, sourceName, ...(profileKey ? { profileKey } : { groupIndex, sequence }) };
    });
    const manifest = { schemaVersion: 1, projectName: session.projectName, createdAt: session.createdAt, completedAt: new Date().toISOString(), verified: true, selectedFolders: session.selection.folders, groups: session.plan.groups.filter((group) => session.selection.groupDirectories.includes(group.directory)).map(({ index, name, directory }) => ({ index, name, directory })), originals, previews: [...session.previews].map(([name, fingerprint]) => ({ relativePath: fingerprint.relativePaths?.[0] || `${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`, relativePaths: fingerprint.relativePaths || [`${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`], sha256: fingerprint.sha256, bytes: fingerprint.bytes })) };
    manifest.groupCaptions = [];
    for (const caption of session.captions) {
      if (session.cancelRequested) throw new Error("交付输出已取消");
      const actual = await fileFingerprint(path.join(session.directory, caption.relativePath)).catch(() => null);
      if (!actual || actual.sha256 !== caption.sha256 || actual.bytes !== caption.bytes) {
        throw new Error(caption.groupIndex ? `第 ${caption.groupIndex} 组文案文件校验失败` : "文案汇总文件校验失败");
      }
      if (caption.groupIndex) manifest.groupCaptions.push(caption);
      else manifest.captionSummary = caption;
    }
    if (session.automatic) {
      // Keep internal verification data out of the customer-facing folder.
      if (session.automatic.shouldCancel()) throw new Error("交付输出已取消");
      manifest.projectName = session.automatic.customer;
      manifest.additional = session.extra;
      await session.automatic.verify(session.directory, manifest);
    } else await fs.writeFile(path.join(session.directory, MANIFEST_NAME), JSON.stringify(manifest, null, 2), { flag: "wx" });
    if (session.cancelRequested) throw new Error("交付输出已取消");
    const compatible = session.plan.baiduCompatible;
    const existing = compatible ? new Set((await fs.readdir(session.destination)).map(baiduNameKey)) : null;
    for (let suffix = 1; ; suffix += 1) {
      if (session.cancelRequested) throw new Error("交付输出已取消");
      const ending = suffix === 1 ? "" : compatible ? `-${String(suffix).padStart(2, "0")}` : ` (${suffix})`;
      const name = session.automatic?.customer ?? `${session.projectName}-交付${ending}`;
      if (session.automatic && (suffix > 1 || existing?.has(baiduNameKey(name)))) {
        throw new Error("下载中已有同名客户文件夹，请先移走旧文件夹后重试");
      }
      if (compatible) {
        assertBaiduName(name);
        if (existing.has(baiduNameKey(name))) continue;
      }
      const candidate = path.join(session.destination, name);
      try { await fs.mkdir(candidate); reservedDirectory = candidate; break; } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    // Only our newly-created empty reservation can be replaced by the atomic
    // rename. Existing customer deliveries are never selected for replacement.
    if (session.cancelRequested) throw new Error("交付输出已取消");
    if (session.automatic?.shouldCancel()) throw new Error("交付输出已取消");
    await fs.rename(session.directory, reservedDirectory);
    session.closed = true;
    sessions.delete(session.token);
    return { directory: reservedDirectory, groupCount: session.selection.groupDirectories.length, imageCount: session.originals.length, staticJpegCount: session.originals.filter((item) => item.staticJpeg).length, previewCount: session.previews.size, groupCaptionCount: manifest.groupCaptions.length, captionSummaryCount: manifest.captionSummary?.count ?? 0, verified: true };
  } catch (error) {
    if (reservedDirectory) await fs.rmdir(reservedDirectory).catch(() => {});
    await removeStaging(session);
    throw error;
  } finally { endStep(session); }
}

export async function abortMomentsDelivery(sessionId) {
  const session = sessions.get(String(sessionId || ""));
  if (!session) return { canceled: true };
  session.cancelRequested = true;
  if (session.busy) await session.idle;
  if (!session.closed) await removeStaging(session);
  return { canceled: true };
}

export async function abortAllMomentsDeliveries() {
  await Promise.all([...sessions.keys()].map(abortMomentsDelivery));
}
