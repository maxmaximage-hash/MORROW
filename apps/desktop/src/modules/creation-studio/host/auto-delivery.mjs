import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DELIVERY_STANDARDS, readStandards, deliveryPackage, extractDeliveryLink, formatDeliveryCopy, validateStandard } from "../../shared/delivery-copy.js";
import { MOMENTS_DELIVERY_FOLDERS as folders, baiduDeliveryFilePart } from "../../shared/moments-delivery-plan.js";
import { collectDeliveryAssets, deliverySourceSnapshot } from "./delivery-assets.mjs";
import { readDeliverySource } from "./delivery-source.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
const normalized = name => name.normalize("NFC");
export const ORIGINALS_ROOT = "/Volumes/max ssd 990 pro/客户待修汇总";
const photo = /\.(jpe?g|heic|heif|png|webp|tiff?|gif|bmp|avif|dng|cr[23]|arw|nef|raf|orf|rw2|livp|libp)$/i;

async function readRecord(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error("无法读取本机交付设置或历史记录，请检查数据目录");
  }
}

async function saveRecord(file, record) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    await fs.rename(temp, file);
  } finally { await fs.unlink(temp).catch(() => {}); }
}

async function safeDirectory(value) {
  if (!value || !path.isAbsolute(value) || path.dirname(value) === value || /\.(?:library|morrow|app|lrcat)(?:\/|$)/i.test(value)) {
    throw new Error("下载目录不可用");
  }
  const real = await fs.realpath(value).catch(() => null);
  if (!real || normalized(real) !== normalized(path.resolve(value)) || !(await fs.stat(real)).isDirectory()) {
    throw new Error(`目录不可用或已移动「${value}」`);
  }
  return real;
}

function manifestFiles(manifest) {
  return [
    ...manifest.originals, ...manifest.groupCaptions, ...manifest.additional.files,
    ...(manifest.captionSummary ? [manifest.captionSummary] : []),
    ...manifest.previews.flatMap(item => item.relativePaths.map(relativePath => ({ ...item, relativePath }))),
  ].map(({ relativePath, bytes, sha256 }) => ({ relativePath, bytes, sha256 }));
}

// Validate the customer tree independently of the source inventory. The cloud
// adapter hashes the selected bytes again while creating its upload snapshot.
async function inspectTree(directory, record, shouldCancel) {
  await safeDirectory(directory);
  const expected = new Map(record.files.map(item => [normalized(item.relativePath), item]));
  const allowed = new Set([...folders, ...record.groupFolders]);
  const counts = [0, 0, 0, 0, 0];
  const found = new Set();
  for (const dir of await fs.readdir(directory, { withFileTypes: true })) {
    if (dir.name.startsWith(".")) continue;
    if (!dir.isDirectory() || !allowed.has(dir.name)) throw new Error(`交付目录含未识别的内容「${dir.name}」，请核对客户`);
    found.add(dir.name);
    const index = folders.indexOf(dir.name);
    const media = [1, 2, 4].includes(index);
    for (const file of await fs.readdir(path.join(directory, dir.name), { withFileTypes: true })) {
      if (shouldCancel()) throw new Error("操作已取消");
      if (file.name.startsWith(".")) continue;
      const rel = path.join(dir.name, file.name);
      const item = expected.get(normalized(rel));
      if (!file.isFile() || !item) throw new Error(`交付文件与清单不符「${rel}」，请重新归集`);
      const stat = await fs.lstat(path.join(directory, rel));
      if (!stat.isFile() || !stat.size || stat.size !== item.bytes) {
        throw new Error(`交付文件已改变「${rel}」，请重新归集`);
      }
      if (media && photo.test(file.name)) counts[index]++;
      expected.delete(normalized(rel));
    }
  }
  if (found.size !== allowed.size || expected.size) {
    throw new Error("客户交付目录缺少分组或文件，请重新归集");
  }
  if (!counts[1] || !counts[2] || !counts[4] || !record.groupFolders.length) throw new Error("客户交付素材不完整，请核对 2、3、5 号文件夹和发布分组");
  return { portraits: counts[1], environments: counts[2], originals: counts[4], groups: record.groupFolders.length };
}

function checkContext(context) {
  const { customer, packageName } = context;
  if (!packageName) throw new Error("请先在项目管理中将此项目归入 3980、6600 或私人订制");
  if (!customer || /^(未命名项目|未命名客户)$/.test(customer) || baiduDeliveryFilePart(customer, "") !== customer) {
    throw new Error("请将项目名改为与素材目录一致的客户姓名，去除表情、花体与特殊符号");
  }
}

function projectKey(project) {
  // URLs in the preview are session-specific. Durable asset identifiers,
  // Live choices, post text and ordering remain in the comparison.
  return hash(JSON.stringify(project, (key, value) => {
    if (key === "updatedAt" || key === "expectedHash") return undefined;
    if (key === "src" && typeof value === "string" && value.includes("/api/morrow/")) return undefined;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
    }
    return value;
  }));
}

function outcome(c, record) {
  if (record.cloudError || !record.link) {
    return { copy: "", link: "", cloudError: record.cloudError || "未取得分享链接，请重试" };
  }
  return { link: record.link, copy: formatDeliveryCopy(c.standards[c.packageName], record), cloudError: "" };
}

// These dependencies belong to the desktop process. The renderer cannot
// supply a destination, choose an upload service or override either source.
export function createAutoDelivery({
  creationHost, downloads, originalsRoot = ORIGINALS_ROOT, readSource = readDeliverySource,
  uploadAndShare, onProgress = () => {}, assertLicense, fetchImpl,
}) {
  let job = null;
  async function context(projectId, filePath, required = false) {
    const source = await creationHost.deliveryContext(projectId, filePath, required);
    const base = path.join(source.dataRoot, ".delivery", hash(source.library));
    const standardsFile = path.join(base, "standards.json");
    const saved = await readRecord(standardsFile, null);
    const legacy = saved ? null : await readRecord(path.join(base, "settings.json"), null);
    const standards = readStandards(saved, legacy);
    const recordFile = path.join(base, hash(String(projectId)) + ".json");
    return { ...source, filePath, packageName: deliveryPackage(source.categoryName), standards, standardsFile, recordFile };
  }

  function start(projectId) {
    if (job) throw new Error("已有交付任务正在进行，请稍后再试");
    const current = { projectId, canceled: false };
    current.shouldCancel = () => current.canceled || job !== current;
    job = current;
    return current;
  }

  async function checkCurrent(c) {
    const latest = await creationHost.deliveryContext(c.projectId, c.filePath, true);
    if (latest.library !== c.library || latest.customer !== c.customer ||
        deliveryPackage(latest.categoryName) !== c.packageName || latest.revision !== c.revision) {
      throw new Error("客户、套餐或项目内容已变动，请重新打开项目核对后交付");
    }
  }

  async function share(c, record, current) {
    try {
      await checkCurrent(c);
      await assertLicense();
      if (current.shouldCancel()) throw new Error("已取消网盘交付");
      const share = await uploadAndShare({
        directory: record.directory, customer: c.customer, files: record.files, taskId: record.taskId,
        resumeUploaded: record.uploaded === true, onProgress, shouldCancel: current.shouldCancel,
        async onUploaded() {
          record.uploaded = true;
          await saveRecord(c.recordFile, record);
          await checkCurrent(c);
          if (current.shouldCancel()) throw new Error("已取消分享");
        },
      });
      const link = extractDeliveryLink(share.url, share.code);
      await checkCurrent(c);
      if (current.shouldCancel()) throw new Error("已停止交付，请在网盘核对分享状态");
      Object.assign(record, link, { uploaded: true, cloudError: "" });
    } catch (error) {
      record.cloudError = error.message || "网盘交付未完成";
    }
    await saveRecord(c.recordFile, record);
    return outcome(c, record);
  }

  async function control({ action, standards, projectId, currentFilePath, project }) {
    if (action === "cancel") {
      if (job?.projectId === projectId) job.canceled = true;
      return { canceled: true };
    }
    if (action === "retry") {
      if (!projectId || project?.projectId !== projectId) throw new Error("请先确认当前客户");
      const result = await begin({ project, currentFilePath }, true);
      return result.deliveryCopy;
    }
    if (!["get", "save"].includes(action)) throw new Error("不支持的交付操作");
    const c = await context(projectId, currentFilePath);
    if (action === "save") {
      if (job) throw new Error("请等待本次交付结束后再修改文案");
      const next = {};
      for (const name of Object.keys(DELIVERY_STANDARDS)) {
        validateStandard(name, standards?.[name], false);
        next[name] = standards[name].trim();
      }
      await saveRecord(c.standardsFile, next);
      c.standards = next;
    }
    return { customer: c.customer, packageName: c.packageName, standards: c.standards };
  }

  async function resume(c, directory, current) {
    const record = await readRecord(c.recordFile, null);
    if (!record?.taskId || record.directory !== directory || record.customer !== c.customer ||
        record.packageName !== c.packageName || record.revision !== c.revision || record.projectKey !== current.projectKey) {
      throw new Error("下载中已有同名文件夹，请先移走旧文件夹，原有内容不会被覆盖");
    }
    const counts = await inspectTree(directory, record, current.shouldCancel);
    if (Object.entries(counts).some(([key, value]) => value !== record[key])) throw new Error("交付文件数量已变化，请先核对下载中的客户文件夹");
    const materials = await readSource({ customer: c.customer, packageName: c.packageName, shouldCancel: current.shouldCancel, onProgress, fetchImpl });
    const snapshot = await deliverySourceSnapshot({ materials, customer: c.customer, packageName: c.packageName, originalsRoot, shouldCancel: current.shouldCancel });
    if (snapshot !== record.sourceSnapshot) throw new Error("客户原件已变化，请先移走下载中的旧交付文件夹后重新交付");
    await checkCurrent(c);
    if (current.shouldCancel()) throw new Error("交付输出已取消");
    return { resumed: true, deliveryCopy: record.link ? outcome(c, record) : await share(c, record, current) };
  }

  async function begin({ project, currentFilePath, requestId }, retryOnly = false) {
    const current = start(project.projectId);
    try {
      const c = await context(project.projectId, currentFilePath, true);
      current.context = c;
      checkContext(c);
      if (normalized(project.projectName.trim()) !== c.customer) throw new Error("项目名称已变化，请先确认客户姓名");
      validateStandard(c.packageName, c.standards[c.packageName]);
      const destination = await safeDirectory(downloads);
      current.projectKey = projectKey(project);
      const directory = path.join(destination, c.customer);
      const exists = await fs.lstat(directory).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (exists) return await resume(c, directory, current);
      if (retryOnly) throw new Error("在下载中找不到本次交付，请重新点击交付输出");
      if (current.shouldCancel()) throw new Error("交付输出已取消");
      let materials;
      const result = await creationHost.beginCreationDelivery({
        project, requestId, destination, baiduCompatible: true,
        automatic: {
          customer: c.customer, shouldCancel: current.shouldCancel, onProgress,
          async collect(directory, canceled, pendingBytes) {
            const shouldCancel = () => current.shouldCancel() || canceled();
            materials = await readSource({ customer: c.customer, packageName: c.packageName, shouldCancel, onProgress, fetchImpl });
            return collectDeliveryAssets({
              directory, customer: c.customer, packageName: c.packageName, baiduCompatible: true,
              materials, originalsRoot, onProgress, shouldCancel, pendingBytes,
            });
          },
          async verify(directory, manifest) {
            await checkCurrent(c);
            await materials.verify();
            const { files: assets, ...summary } = manifest.additional;
            const files = manifestFiles(manifest);
            const groupFolders = manifest.groups.map(group => group.directory);
            const counts = await inspectTree(directory, { files, groupFolders }, current.shouldCancel);
            if (counts.portraits !== summary.portraits || counts.environments !== summary.environments ||
              counts.originals !== summary.originals || assets.length === 0) throw new Error("交付素材数量与来源不一致");
            current.record = {
              ...summary, ...counts, files, groupFolders, customer: c.customer, packageName: c.packageName,
              taskId: randomUUID(), revision: c.revision, projectKey: current.projectKey,
              completedAt: manifest.completedAt, uploaded: false, link: "", code: "", cloudError: "",
            };
          },
        },
      });
      current.sessionId = result.sessionId;
      return result;
    } catch (error) {
      if (error.code === "ENOSPC") throw new Error("下载文件夹所在磁盘空间不足，请腾出空间后重试");
      throw error;
    } finally { if (!current.sessionId) job = null; }
  }

  async function finish(sessionId) {
    const current = job;
    if (!sessionId || current?.sessionId !== sessionId || current.committing) throw new Error("交付任务已结束或正在上传");
    current.committing = true;
    try {
      const result = await creationHost.finishCreationDelivery(sessionId);
      const { record, context: c } = current;
      record.directory = result.directory;
      await saveRecord(c.recordFile, record);
      result.deliveryCopy = await share(c, record, current);
      return result;
    } finally { job = null; }
  }

  async function abort(sessionId) {
    if (sessionId && job?.sessionId === sessionId) {
      job.canceled = true;
      if (!job.committing) job = null;
    }
    return creationHost.abortCreationDelivery(sessionId);
  }
  return { control, begin, finish, abort, cancelAll() { if (job) job.canceled = true; } };
}
