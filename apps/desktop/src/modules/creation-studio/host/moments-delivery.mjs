import crypto from "node:crypto";
import fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { buildMomentsDeliveryPlan, MOMENTS_DELIVERY_FOLDERS, normalizeMomentsDeliverySelection } from "../../shared/moments-delivery-plan.js";

const sessions = new Map();
const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve("@gravity/watermark-editor"))("sharp");
const safeProjectName = (value) => (String(value || "未命名项目").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/^\.+/, "").trim().slice(0, 80) || "未命名项目");
const PREFLIGHT_CONCURRENCY = 4;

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

export async function preflightMomentsDelivery(project, resolveOriginal, { shouldCancel, verifySourceContent = true, selectedFolders } = {}) {
  if (!project || !Array.isArray(project.posts) || !project.posts.length) throw new Error("当前项目还没有可交付的朋友圈内容");
  const plan = buildMomentsDeliveryPlan(project);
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
      return { source, groupIndex: group.index, groupName: group.name, postId: entry.postId, imageId: entry.image.id, imageIndex: entry.imageIndex, sequence: entry.sequence, relativePath: `${group.directory}/${group.name}${entry.sequence}${source.extension}` };
    } catch (error) {
      if (profile) return { issue: { profileKey: profile.key, groupName: "头像背景图", name: profile.name, message: error?.message || "原图无法读取" } };
      return { issue: { groupIndex: group.index, groupName: group.name, postId: entry.postId, imageId: entry.image.id, imageIndex: entry.imageIndex, sequence: entry.sequence, name: String(entry.image?.name || "未命名图片"), message: error?.message || "原图无法读取" } };
    }
  });
  const originals = checked.filter((item) => item.source).map(({ source, ...metadata }) => ({ ...source, ...metadata }));
  const issues = checked.filter((item) => item.issue).map((item) => item.issue);
  return { ok: issues.length === 0, issues, plan, selection, originals };
}

export async function beginMomentsDelivery({ project, destination, resolveOriginal, shouldCancel, verifySourceContent = false, selectedFolders } = {}) {
  const checked = await preflightMomentsDelivery(project, resolveOriginal, { shouldCancel, verifySourceContent, selectedFolders });
  if (!checked.ok) return { ok: false, issues: checked.issues };
  const destinationPath = path.resolve(String(destination || ""));
  if (!destination || !(await fs.stat(destinationPath)).isDirectory()) throw new Error("交付输出目录不可用");
  const token = crypto.randomUUID();
  const directory = await fs.mkdtemp(path.join(destinationPath, ".morrow-delivery-"));
  const session = { token, directory, destination: destinationPath, projectName: safeProjectName(project.projectName), projectId: String(project.projectId || ""), plan: checked.plan, selection: checked.selection, originals: checked.originals, previews: new Map(), verifiedTargets: new Map(), createdAt: new Date().toISOString(), busy: false, closed: false };
  sessions.set(token, session);
  beginStep(session);
  try {
    for (const folder of session.selection.folders) await fs.mkdir(path.join(directory, folder));
    await mapWithConcurrency(session.originals, async (original) => {
      if (session.cancelRequested || shouldCancel?.()) throw new Error("交付输出已取消");
      const target = path.join(directory, original.relativePath);
      await fs.copyFile(original.filePath, target, constants.COPYFILE_EXCL);
      let copied = await fileFingerprint(target, shouldCancel);
      // If an Eagle file was edited in place after it was linked, use the
      // immutable MORROW archive for legacy projects that still have one.
      // New Eagle imports have no fallback and correctly fail with a source
      // mismatch instead of silently delivering a different photo.
      if ((copied.sha256 !== original.sha256 || copied.bytes !== original.bytes)
        && original.fallbackFilePath && original.fallbackFilePath !== original.filePath) {
        await fs.rm(target, { force: true });
        await fs.copyFile(original.fallbackFilePath, target, constants.COPYFILE_EXCL);
        copied = await fileFingerprint(target, shouldCancel);
      }
      if (copied.sha256 !== original.sha256 || copied.bytes !== original.bytes) {
        const label = original.profileKey ? `${original.profileKey === "avatar" ? "头像" : "背景图"}原图` : `${original.groupName}第 ${original.sequence} 张原图`;
        throw new Error(`${label}复制校验失败`);
      }
      const copiedStat = await fs.stat(target);
      session.verifiedTargets.set(original.relativePath, { ...copied, size: copiedStat.size, mtimeMs: copiedStat.mtimeMs, ino: copiedStat.ino });
    });
    if (session.cancelRequested || shouldCancel?.()) throw new Error("交付输出已取消");
    const previewNames = session.plan.previews.filter((preview) => session.selection.publishFolder || session.selection.groupDirectories.includes(session.plan.groups.find((group) => group.index === preview.mainIndex)?.directory)).map((preview) => preview.name);
    return { sessionId: token, groupCount: session.selection.groupDirectories.length, imageCount: session.originals.length, previewNames: [...previewNames, ...(session.selection.publishFolder ? [session.plan.timelineName] : [])] };
  } catch (error) {
    await removeStaging(session);
    throw error;
  } finally { endStep(session); }
}

function previewRelativePaths(session, name) {
  const paths = [];
  const preview = session.plan.previews.find((item) => item.name === name);
  const group = preview ? session.plan.groups.find((item) => item.index === preview.mainIndex) : null;
  if (session.selection.publishFolder) paths.push(`${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`);
  if (group && session.selection.groupDirectories.includes(group.directory)) paths.push(`${group.directory}/${name}`);
  return paths;
}

function activeSession(token) {
  const session = sessions.get(String(token || ""));
  if (!session || session.closed || session.cancelRequested) throw new Error("交付输出会话已失效，请重新开始");
  if (session.busy) throw new Error("交付输出正在处理，请等待当前步骤完成");
  return session;
}

export async function appendMomentsDelivery({ sessionId, name, jpegDataUrl }) {
  const session = activeSession(sessionId);
  const expected = session.plan.previews.filter((preview) => session.selection.publishFolder || session.selection.groupDirectories.includes(session.plan.groups.find((group) => group.index === preview.mainIndex)?.directory)).map((preview) => preview.name);
  if (session.selection.publishFolder) expected.push(session.plan.timelineName);
  if (!expected.includes(name) || session.previews.has(name)) throw new Error("交付排版文件名重复或不属于当前项目");
  const match = String(jpegDataUrl || "").match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) throw new Error("发布排版必须是完整 JPEG 截图");
  const buffer = Buffer.from(match[1], "base64");
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) throw new Error("发布排版截图不完整");
  beginStep(session);
  try {
    const metadata = await sharp(buffer, { failOn: "error", limitInputPixels: false }).metadata();
    if (metadata.format !== "jpeg" || !metadata.width || !metadata.height) throw new Error("发布排版截图无法读取");
    const expectedFingerprint = { sha256: crypto.createHash("sha256").update(buffer).digest("hex"), bytes: buffer.length };
    const relativePaths = previewRelativePaths(session, name);
    if (!relativePaths.length) throw new Error("当前排版未选择可输出的模板文件夹");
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
  const expected = session.plan.previews.filter((preview) => session.selection.publishFolder || session.selection.groupDirectories.includes(session.plan.groups.find((group) => group.index === preview.mainIndex)?.directory)).map((preview) => preview.name);
  if (session.selection.publishFolder) expected.push(session.plan.timelineName);
  if (expected.some((name) => !session.previews.has(name))) throw new Error("发布排版或主页长图尚未全部生成，交付尚未完成");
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
        if (actual.sha256 !== original.sha256 || actual.bytes !== original.bytes) {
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
    const manifest = { schemaVersion: 1, projectName: session.projectName, createdAt: session.createdAt, completedAt: new Date().toISOString(), verified: true, selectedFolders: session.selection.folders, groups: session.plan.groups.filter((group) => session.selection.groupDirectories.includes(group.directory)).map(({ index, name, directory }) => ({ index, name, directory })), originals: session.originals.map(({ relativePath, sha256, bytes, sourceName, groupIndex, sequence, profileKey }) => ({ relativePath, sha256, bytes, sourceName, ...(profileKey ? { profileKey } : { groupIndex, sequence }) })), previews: [...session.previews].map(([name, fingerprint]) => ({ relativePath: fingerprint.relativePaths?.[0] || `${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`, relativePaths: fingerprint.relativePaths || [`${MOMENTS_DELIVERY_FOLDERS[0]}/${name}`], sha256: fingerprint.sha256, bytes: fingerprint.bytes })) };
    await fs.writeFile(path.join(session.directory, "交付校验清单.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
    if (session.cancelRequested) throw new Error("交付输出已取消");
    for (let suffix = 1; ; suffix += 1) {
      const candidate = path.join(session.destination, `${session.projectName}-交付${suffix === 1 ? "" : ` (${suffix})`}`);
      try { await fs.mkdir(candidate); reservedDirectory = candidate; break; } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    // Only our newly-created empty reservation can be replaced by the atomic
    // rename. Existing customer deliveries are never selected for replacement.
    await fs.rename(session.directory, reservedDirectory);
    session.closed = true;
    sessions.delete(session.token);
    return { directory: reservedDirectory, groupCount: session.plan.groups.length, imageCount: session.originals.length, previewCount: session.previews.size, verified: true };
  } catch (error) {
    if (reservedDirectory) await fs.rmdir(reservedDirectory).catch(() => {});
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
