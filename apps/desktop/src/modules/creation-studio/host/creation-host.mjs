import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { stableDesktopBatteryFallback } from "../../../host/system-status.mjs";
import {
  annotateSharedAvatarMigration,
  loadSharedAvatarSource,
} from "./shared-avatar-source.mjs";
import {
  hydrateMomentsProjectAssets,
  persistMomentsProjectAssets,
} from "./moments-project-assets.mjs";
import {
  libraryMasterRef,
  libraryThumbnailRef,
  libraryLiveVideoRef,
  renderLibraryImagePreview,
  detectEagleFileProvenance,
  readLibraryAssetOriginal,
  resolveLibraryAssetPath,
  resolveLibraryOriginalFile,
  storeLibraryImageBuffer,
} from "../../shared/media/library-image-store.mjs";
import { serveMediaFile } from "../../shared/media/serve-media.mjs";
import { preflightMomentsDelivery, beginMomentsDelivery, appendMomentsDelivery, finishMomentsDelivery, abortMomentsDelivery, abortAllMomentsDeliveries } from "./moments-delivery.mjs";
import { mergeConcurrentValue } from "../../shared/persistence/concurrent-merge.mjs";
import { captionLibraryFileName, createCaptionLibraryStore } from "./caption-library.mjs";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { cleanPersonDisplayName, personNameFromAvatarFile } = require("./people-library-naming.cjs");
const applicationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const morrowDataRoot = path.resolve(process.env.MORROW_DATA_ROOT || path.join(process.env.HOME || "/Users/max", "引力环球", "软件开发中台", "MORROW", "data"));
const creationDataRoot = path.join(morrowDataRoot, "创作项目");
const creationSettingsFile = path.join(morrowDataRoot, ".creation-host-settings.json");
const activeLibrarySettingsFile = path.join(morrowDataRoot, ".morrow-settings.json");
const sharedAvatarSourceCacheFile = path.join(morrowDataRoot, ".shared-avatar-source-index.json");
const legacyProjectShadowScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "legacy-project-shadow.cjs");
const legacyProjectShadowRoot = path.resolve(process.env.MORROW_LEGACY_SHADOW_ROOT || path.join(os.tmpdir(), "morrow-legacy-project-shadow"));
const legacyProjectShadowMaxBytes = Math.max(256 * 1024 * 1024, Number(process.env.MORROW_LEGACY_SHADOW_MAX_BYTES) || 640 * 1024 * 1024);
const legacyProjectInlineAssetThreshold = 16 * 1024 * 1024;
const projectAssetDirectoryName = "素材";
const projectCategoriesFileName = ".morrow-project-categories.json";
const projectCategoriesSchemaVersion = 2;
const defaultProjectLibraryDirectory = path.join(creationDataRoot, "朋友圈");
const defaultChatArchiveDirectory = path.join(creationDataRoot, "聊天记录");
let projectLibraryDirectory = defaultProjectLibraryDirectory;
let chatArchiveDirectory = defaultChatArchiveDirectory;
let legacyProjectLibraryDirectory = defaultProjectLibraryDirectory;
let legacyChatArchiveRoot = defaultChatArchiveDirectory;
const legacyChatArchiveDirectory = path.join(creationDataRoot, "聊天记录存档");
const downloadsDirectory = path.join(process.env.HOME || "/Users/max", "Downloads");
const peopleAvatarDirectories = { female: "女生头像", male: "男生头像" };
const imageExtensions = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic", ".heif", ".livp", ".libp"]);
let creationSettingsLoaded = false;
let activeStructuredLibraryDirectory = "";
let activeCaptionLibraryDirectory = "";
const legacyProjectShadowSessions = new Map();
const projectAssetSessions = new Map();
const libraryAssetSessions = new Map();
const projectSaveQueues = new Map();
const canceledDeliveryBeginRequests = new Set();
let projectCategoriesSaveQueue = Promise.resolve();
const projectWriteLockTtlMs = 30 * 60 * 1000;
const projectWriteLockWaitMs = 30 * 1000;

function enqueueProjectSave(filePath, task) {
  const key = path.resolve(filePath);
  const previous = projectSaveQueues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  projectSaveQueues.set(key, next.finally(() => {
    if (projectSaveQueues.get(key) === next) projectSaveQueues.delete(key);
  }));
  return next;
}

async function withProjectWriteLock(filePath, task, { waitMs = projectWriteLockWaitMs, busyMessage = "项目正在由另一台电脑保存，请稍后重试", createParent = true } = {}) {
  const lockDirectory = `${path.resolve(filePath)}.morrow-save.lock`;
  if (createParent) await fs.mkdir(path.dirname(lockDirectory), { recursive: true });
  const deadline = Date.now() + waitMs;
  while (true) {
    try {
      await fs.mkdir(lockDirectory);
      await fs.writeFile(path.join(lockDirectory, "owner.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), "utf8");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const stat = await fs.stat(lockDirectory).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > projectWriteLockTtlMs) {
        await fs.rm(lockDirectory, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) throw new Error(busyMessage);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await task();
  } finally {
    await fs.rm(lockDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

async function projectFileFingerprint(filePath) {
  const bytes = await fs.readFile(filePath);
  const stat = await fs.stat(filePath);
  return {
    expectedHash: crypto.createHash("sha256").update(bytes).digest("hex"),
    expectedSize: bytes.length,
    expectedMtimeMs: stat.mtimeMs,
  };
}

async function appendProjectOperation(filePath, event) {
  const logPath = path.join(path.dirname(filePath), ".morrow-operation-log.ndjson");
  const previous = await fs.readFile(logPath, "utf8").catch(() => "");
  const previousLine = previous.trimEnd().split("\n").pop() || "";
  const previousHash = previousLine ? crypto.createHash("sha256").update(previousLine).digest("hex") : "";
  await fs.appendFile(logPath, `${JSON.stringify({ ...event, previousHash })}\n`, "utf8");
}

function validateProjectSnapshot(project) {
  if (!project || typeof project !== "object" || !project.projectId) throw new Error("Invalid project");
  const posts = Array.isArray(project.posts) ? project.posts : null;
  if (!posts) throw new Error("项目内容不是完整快照");
  const ids = new Set();
  for (const post of posts) {
    if (!post || typeof post !== "object" || !post.id || ids.has(post.id)) throw new Error("项目帖子身份不完整");
    ids.add(post.id);
    if (!Array.isArray(post.images)) throw new Error("项目图片列表不完整");
    const imageIds = new Set();
    for (const image of post.images) {
      if (!image || typeof image !== "object" || !image.id || imageIds.has(image.id)) throw new Error("项目图片身份不完整");
      imageIds.add(image.id);
    }
  }
  return true;
}

function isInsideMorrowDataRoot(candidate) {
  const relative = path.relative(path.resolve(morrowDataRoot), path.resolve(String(candidate || "")));
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

async function ensureCreationSettingsLoaded() {
  // The main MORROW host owns the active Library pointer.  Re-read it for each
  // request so a Library switch immediately moves every creation write to the
  // same container, without a second folder setting or a restart.
  let activeSettings = null;
  try { activeSettings = JSON.parse(await fs.readFile(activeLibrarySettingsFile, "utf8")); } catch { activeSettings = null; }
  const activeDirectory = path.resolve(String(activeSettings?.activeLibrary || ""));
  const isStructured = activeDirectory.endsWith(".library");
  if (isStructured) {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(activeDirectory, "manifest.json"), "utf8"));
      if (manifest.application === "MORROW" && manifest.format === "morrow-library") {
        activeStructuredLibraryDirectory = activeDirectory;
        activeCaptionLibraryDirectory = activeDirectory;
        projectLibraryDirectory = path.join(activeDirectory, "records", "creation", "moments");
        chatArchiveDirectory = path.join(activeDirectory, "records", "creation", "chats");
        creationSettingsLoaded = true;
        return;
      }
    } catch {
      // A partially created Library must never redirect writes to an unknown directory.
    }
  }
  if (activeDirectory.endsWith(".morrow")) {
    const legacyStat = await fs.stat(activeDirectory).catch(() => null);
    if (legacyStat?.isDirectory()) {
      activeStructuredLibraryDirectory = "";
      activeCaptionLibraryDirectory = activeDirectory;
      projectLibraryDirectory = defaultProjectLibraryDirectory;
      chatArchiveDirectory = defaultChatArchiveDirectory;
      try {
        const settings = JSON.parse(await fs.readFile(creationSettingsFile, "utf8"));
        if (isInsideMorrowDataRoot(settings.projectLibraryDirectory)) {
          projectLibraryDirectory = path.resolve(settings.projectLibraryDirectory);
        }
        if (isInsideMorrowDataRoot(settings.chatArchiveDirectory)) {
          chatArchiveDirectory = path.resolve(settings.chatArchiveDirectory);
        }
      } catch {
        // Keep the unified data-root defaults for legacy Libraries.
      }
      creationSettingsLoaded = true;
      return;
    }
  }
  activeStructuredLibraryDirectory = "";
  activeCaptionLibraryDirectory = "";
  creationSettingsLoaded = true;
  throw new Error("当前顶层 Library 不可用：请在资源库管理中打开有效的 .library 或旧版 .morrow");
}

function usesStructuredLibrary() {
  return Boolean(activeStructuredLibraryDirectory);
}

async function persistCreationSettings() {
  await fs.mkdir(morrowDataRoot, { recursive: true });
  await fs.writeFile(creationSettingsFile, JSON.stringify({
    projectLibraryDirectory,
    chatArchiveDirectory,
  }, null, 2), "utf8");
}

function assertMorrowDataDirectory(directory) {
  const resolved = path.resolve(String(directory || ""));
  if (!isInsideMorrowDataRoot(resolved)) {
    throw new Error("创作项目文件夹必须位于 MORROW 数据目录内");
  }
  return resolved;
}

function directoriesOverlap(left, right) {
  const leftResolved = path.resolve(left);
  const rightResolved = path.resolve(right);
  return leftResolved === rightResolved
    || leftResolved.startsWith(`${rightResolved}${path.sep}`)
    || rightResolved.startsWith(`${leftResolved}${path.sep}`);
}

async function copyDirectoryContents(source, target) {
  if (path.resolve(source) === path.resolve(target)) return;
  const sourceExists = await fs.stat(source).then((stat) => stat.isDirectory()).catch(() => false);
  if (!sourceExists) return;
  if (directoriesOverlap(source, target)) {
    throw new Error("新的创作项目文件夹不能位于当前文件夹内部");
  }
  await fs.mkdir(target, { recursive: true });
  await fs.cp(source, target, { recursive: true, force: false, errorOnExist: false });
}

function sendJson(response, statusCode, data) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(data));
}

function applyLocalApiCors(request, response) {
  const origin = request.headers.origin || "";
  if (
    origin.startsWith("chrome-extension://")
    || origin === "http://127.0.0.1:4176"
    || origin === "http://localhost:4176"
  ) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

async function readJsonRequest(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function findProjectFile(projectId, preferredPath = "") {
  const candidates = [];
  if (preferredPath) candidates.push(path.resolve(preferredPath));
  for (const candidate of candidates) {
    if (candidate !== projectLibraryDirectory && !candidate.startsWith(`${path.resolve(projectLibraryDirectory)}${path.sep}`)) continue;
    try {
      if ((await readProjectSummary(candidate)).projectId === projectId) return candidate;
    } catch {
      // Fall through to project ID discovery.
    }
  }
  const files = await listProjectJsonFiles();
  for (const filePath of files) {
    try {
      if ((await readProjectSummary(filePath)).projectId === projectId) return filePath;
    } catch {
      // Ignore unrelated or damaged JSON files.
    }
  }
  return null;
}

function isWithinDirectory(filePath, directory) {
  const resolvedFile = path.resolve(String(filePath || ""));
  const resolvedDirectory = path.resolve(String(directory || ""));
  return resolvedFile.startsWith(`${resolvedDirectory}${path.sep}`);
}

function legacyProjectCacheCoordinates(filePath, stat) {
  const sourceId = crypto.createHash("sha256").update(path.resolve(filePath)).digest("hex").slice(0, 32);
  const generationId = crypto.createHash("sha256").update(`${stat.size}:${stat.mtimeMs}`).digest("hex").slice(0, 32);
  return {
    sourceId,
    generationId,
    sessionId: crypto.createHash("sha256").update(`${sourceId}:${generationId}`).digest("hex").slice(0, 32),
    sourceDirectory: path.join(legacyProjectShadowRoot, sourceId),
    cacheDirectory: path.join(legacyProjectShadowRoot, sourceId, "generations", generationId),
  };
}

function legacyProjectSessionId(filePath, stat) {
  return legacyProjectCacheCoordinates(filePath, stat).sessionId;
}

async function directoryBytes(directory) {
  let total = 0;
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directoryBytes(filePath);
    else if (entry.isFile()) total += Number((await fs.stat(filePath).catch(() => null))?.size || 0);
  }
  return total;
}

async function cleanupLegacyShadowCache(activeCacheDirectory = "") {
  const activeDirectories = new Set([
    ...[...legacyProjectShadowSessions.values()].map((session) => path.resolve(session.directory)),
    ...(activeCacheDirectory ? [path.resolve(activeCacheDirectory)] : []),
  ]);
  const sources = await fs.readdir(legacyProjectShadowRoot, { withFileTypes: true }).catch(() => []);
  const generations = [];
  for (const source of sources.filter((entry) => entry.isDirectory())) {
    const generationRoot = path.join(legacyProjectShadowRoot, source.name, "generations");
    const entries = await fs.readdir(generationRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.filter((item) => item.isDirectory())) {
      const directory = path.join(generationRoot, entry.name);
      const stat = await fs.stat(directory).catch(() => null);
      generations.push({ directory, bytes: await directoryBytes(directory), mtimeMs: Number(stat?.mtimeMs || 0) });
    }
  }
  let total = generations.reduce((sum, item) => sum + item.bytes, 0);
  for (const item of generations.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= legacyProjectShadowMaxBytes) break;
    if (activeDirectories.has(path.resolve(item.directory))) continue;
    await fs.rm(item.directory, { recursive: true, force: true });
    total -= item.bytes;
  }
}

function readChildOutput(child, maximumBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const errors = [];
    let size = 0;
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    const outputText = (values) => Buffer.concat(values.map((value) => Buffer.isBuffer(value) ? value : Buffer.from(String(value)))).toString("utf8");
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maximumBytes) {
        child.kill("SIGTERM");
        finish(reject, new Error("兼容项目元数据超过安全上限"));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.once("error", (error) => finish(reject, error));
    child.once("close", (code) => {
      if (code === 0) {
        finish(resolve, outputText(chunks));
        return;
      }
      finish(reject, new Error(outputText(errors) || `兼容项目读取进程异常退出（${code}）`));
    });
  });
}

function startLegacyProjectWorker(filePath, cacheDirectory, mode = "open") {
  return spawn(process.execPath, [legacyProjectShadowScript, filePath, cacheDirectory, mode], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function loadLegacyProjectShadow(filePath, stat) {
  const { sessionId, sourceDirectory, cacheDirectory, generationId } = legacyProjectCacheCoordinates(filePath, stat);
  await fs.mkdir(path.dirname(cacheDirectory), { recursive: true });
  let compactProject;
  try {
    const child = startLegacyProjectWorker(filePath, cacheDirectory);
    compactProject = JSON.parse(await readChildOutput(child));
  } catch (error) {
    await fs.rm(cacheDirectory, { recursive: true, force: true });
    throw error;
  }
  const shadow = compactProject.__morrowLegacyShadow || {};
  delete compactProject.__morrowLegacyShadow;
  legacyProjectShadowSessions.set(sessionId, {
    directory: cacheDirectory,
    sourcePath: path.resolve(filePath),
    createdAt: Date.now(),
    lastAccessAt: Date.now(),
  });
  const generationsRoot = path.join(sourceDirectory, "generations");
  const generations = await fs.readdir(generationsRoot, { withFileTypes: true }).catch(() => []);
  await Promise.all(generations
    .filter((entry) => entry.isDirectory() && entry.name !== generationId)
    .map(async (entry) => {
      const directory = path.join(generationsRoot, entry.name);
      const active = [...legacyProjectShadowSessions.values()].some((session) => path.resolve(session.directory) === path.resolve(directory));
      if (!active) await fs.rm(directory, { recursive: true, force: true });
    }));
  await cleanupLegacyShadowCache(cacheDirectory);
  const assetUrl = (value) => String(value || "").replace(/^__MORROW_LEGACY_ASSET__\//, `/api/morrow/creation/legacy-project-assets/${sessionId}/`);
  if (compactProject.profile && typeof compactProject.profile === "object") {
    for (const field of ["avatar", "avatarOriginal", "cover", "coverOriginal"]) {
      compactProject.profile[field] = assetUrl(compactProject.profile[field]);
    }
  }
  for (const post of compactProject.posts || []) {
    for (const image of post?.images || []) {
      image.src = assetUrl(image.src);
      image.thumbSrc = assetUrl(image.thumbSrc);
    }
  }
  compactProject.__morrowReadOnlySource = {
    kind: "legacy-inline-assets",
    assetCount: Number(shadow.assetCount) || 0,
    cacheHit: Boolean(shadow.cacheHit),
  };
  return compactProject;
}

function projectAssetSessionId(filePath, stat) {
  return crypto.createHash("sha256")
    .update(`project-assets:${path.resolve(filePath)}:${stat.mtimeMs}`)
    .digest("hex")
    .slice(0, 32);
}

function registerProjectAssetSession(filePath, stat) {
  const sessionId = projectAssetSessionId(filePath, stat);
  projectAssetSessions.set(sessionId, {
    directory: path.join(path.dirname(filePath), projectAssetDirectoryName),
    sourcePath: path.resolve(filePath),
    createdAt: Date.now(),
  });
  return sessionId;
}

function projectAssetUrl(sessionId, value) {
  const relative = String(value || "").replaceAll("\\", "/");
  if (!relative.startsWith(`${projectAssetDirectoryName}/`)) return value;
  return `/api/morrow/creation/project-assets/${sessionId}/${relative.slice(projectAssetDirectoryName.length + 1)}`;
}

async function hydrateExternalizedProjectAssets(project, filePath, stat) {
  const sessionId = registerProjectAssetSession(filePath, stat);
  if (project.profile && typeof project.profile === "object") {
    for (const field of ["avatar", "avatarOriginal", "cover", "coverOriginal"]) {
      project.profile[field] = projectAssetUrl(sessionId, project.profile[field]);
    }
  }
  for (const post of project.posts || []) {
    for (const image of post?.images || []) {
      image.src = projectAssetUrl(sessionId, image.src);
      image.thumbSrc = projectAssetUrl(sessionId, image.thumbSrc);
    }
  }
  return project;
}

function registerLibraryAssetSession() {
  if (!usesStructuredLibrary()) throw new Error("当前 Library 不可用");
  const sessionId = crypto.createHash("sha256")
    .update(`library-assets:${activeStructuredLibraryDirectory}`)
    .digest("hex")
    .slice(0, 32);
  libraryAssetSessions.set(sessionId, {
    directory: activeStructuredLibraryDirectory,
    createdAt: Date.now(),
  });
  return sessionId;
}

function libraryAssetUrl(sessionId, hash, variant = "master") {
  return `/api/morrow/creation/library-assets/${sessionId}/${variant}/${hash}`;
}

function hydrateCanonicalProjectAssets(project) {
  const sessionId = registerLibraryAssetSession();
  return hydrateMomentsProjectAssets(project, (hash, variant) => libraryAssetUrl(sessionId, hash, variant));
}

async function loadProjectForDesktop(filePath) {
  const resolved = path.resolve(String(filePath || ""));
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new Error("Project not found");
  const saveGuard = await projectFileFingerprint(resolved);
  if (stat.size <= legacyProjectInlineAssetThreshold) {
    const project = JSON.parse(await fs.readFile(resolved, "utf8"));
    const loaded = Number(project?.assetSchemaVersion) === 1
      ? hydrateCanonicalProjectAssets(project)
      : await hydrateExternalizedProjectAssets(project, resolved, stat);
    return { ...loaded, __morrowSaveGuard: { ...saveGuard, path: resolved } };
  }
  const loaded = await loadLegacyProjectShadow(resolved, stat);
  return { ...loaded, __morrowSaveGuard: { ...saveGuard, path: resolved } };
}

function projectSummary(project) {
  return {
    projectId: String(project?.projectId || ""),
    projectName: String(project?.projectName || "未命名项目"),
    nickname: String(project?.profile?.nickname || ""),
    postCount: Array.isArray(project?.posts) ? project.posts.length : 0,
    updatedAt: String(project?.updatedAt || project?.createdAt || ""),
  };
}

function normalizeProjectSummary(summary) {
  return {
    projectId: String(summary?.projectId || ""),
    projectName: String(summary?.projectName || "未命名项目"),
    nickname: String(summary?.nickname || ""),
    postCount: Number.isSafeInteger(summary?.postCount) && summary.postCount >= 0 ? summary.postCount : 0,
    updatedAt: String(summary?.updatedAt || ""),
  };
}

async function readProjectSummary(filePath) {
  const resolved = path.resolve(String(filePath || ""));
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new Error("Project not found");
  if (stat.size <= legacyProjectInlineAssetThreshold) {
    return projectSummary(JSON.parse(await fs.readFile(resolved, "utf8")));
  }
  const { cacheDirectory } = legacyProjectCacheCoordinates(resolved, stat);
  await fs.mkdir(path.dirname(cacheDirectory), { recursive: true });
  const output = await readChildOutput(startLegacyProjectWorker(resolved, cacheDirectory, "summary"), 256 * 1024);
  return normalizeProjectSummary(JSON.parse(output));
}

async function legacyProjectReadStatus(filePath) {
  const stat = await fs.stat(filePath);
  if (stat.size <= legacyProjectInlineAssetThreshold) return { needsShadowCache: false, shadowCacheReady: false };
  const { cacheDirectory } = legacyProjectCacheCoordinates(filePath, stat);
  const shadowCacheReady = await fs.access(path.join(cacheDirectory, "project.index.json")).then(() => true).catch(() => false);
  return { needsShadowCache: true, shadowCacheReady };
}

async function writeFileAtomic(filePath, contents) {
  const directory = path.dirname(filePath);
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.next-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
  try {
    await fs.writeFile(temporaryPath, contents, { flag: "wx" });
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

async function writeJsonAtomic(filePath, value) {
  await writeFileAtomic(filePath, JSON.stringify(value, null, 2));
}

function projectSnapshotWithoutRuntime(project) {
  const { __morrowSaveGuard: _saveGuard, __morrowReadOnlySource: _readOnlySource, expectedHash: _expectedHash, baseProject: _baseProject, ...snapshot } = project || {};
  return snapshot;
}

function projectCategoriesFilePath() {
  return path.join(activeStructuredLibraryDirectory || projectLibraryDirectory, projectCategoriesFileName);
}

function normalizeProjectCategoryName(value) {
  const name = String(value || "").trim();
  if (!name) throw new Error("请先填写分类名称");
  if (name.length > 80) throw new Error("分类名称不能超过 80 个字");
  if (name === "未分类" || /[\\/:*?"<>|]/.test(name)) throw new Error("分类名称包含不可用字符");
  return name;
}

async function readProjectCategories() {
  const source = await fs.readFile(projectCategoriesFilePath(), "utf8").then(JSON.parse).catch(() => null);
  const categories = Array.isArray(source?.categories)
    ? source.categories.filter((category) => category && typeof category.id === "string" && category.id && typeof category.name === "string" && category.name.trim()).map((category) => ({
      id: category.id,
      name: category.name.trim(),
      createdAt: category.createdAt || "",
      updatedAt: category.updatedAt || category.createdAt || "",
    }))
    : [];
  const categoryIds = new Set(categories.map((category) => category.id));
  const assignments = {};
  for (const [projectId, categoryId] of Object.entries(source?.assignments || {})) {
    if (typeof projectId === "string" && projectId && typeof categoryId === "string" && categoryIds.has(categoryId)) assignments[projectId] = categoryId;
  }
  const projectOrder = [];
  const seenProjectIds = new Set();
  for (const projectId of Array.isArray(source?.projectOrder) ? source.projectOrder : []) {
    const id = String(projectId || "").trim();
    if (id && !seenProjectIds.has(id)) {
      seenProjectIds.add(id);
      projectOrder.push(id);
    }
  }
  const pinnedProjectIds = [];
  const seenPinnedProjectIds = new Set();
  for (const projectId of Array.isArray(source?.pinnedProjectIds) ? source.pinnedProjectIds : []) {
    const id = String(projectId || "").trim();
    if (id && !seenPinnedProjectIds.has(id)) {
      seenPinnedProjectIds.add(id);
      pinnedProjectIds.push(id);
    }
  }
  return { schemaVersion: projectCategoriesSchemaVersion, categories, assignments, projectOrder, pinnedProjectIds };
}

async function writeProjectCategories(store) {
  await writeJsonAtomic(projectCategoriesFilePath(), {
    schemaVersion: projectCategoriesSchemaVersion,
    categories: store.categories,
    assignments: store.assignments,
    projectOrder: store.projectOrder,
    pinnedProjectIds: store.pinnedProjectIds,
    updatedAt: new Date().toISOString(),
  });
  return store;
}

function enqueueProjectCategoriesWrite(task) {
  const next = projectCategoriesSaveQueue.catch(() => {}).then(task);
  projectCategoriesSaveQueue = next;
  return next;
}

async function createProjectCategory(name) {
  const categoryName = normalizeProjectCategoryName(name);
  return enqueueProjectCategoriesWrite(async () => {
    const store = await readProjectCategories();
    if (store.categories.some((category) => category.name.toLocaleLowerCase() === categoryName.toLocaleLowerCase())) throw new Error("该分类名称已存在");
    const now = new Date().toISOString();
    const category = { id: crypto.randomUUID(), name: categoryName, createdAt: now, updatedAt: now };
    store.categories.push(category);
    await writeProjectCategories(store);
    return category;
  });
}

async function renameProjectCategory(categoryId, name) {
  const nextName = normalizeProjectCategoryName(name);
  return enqueueProjectCategoriesWrite(async () => {
    const store = await readProjectCategories();
    const category = store.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error("项目分类不存在");
    if (store.categories.some((item) => item.id !== categoryId && item.name.toLocaleLowerCase() === nextName.toLocaleLowerCase())) throw new Error("该分类名称已存在");
    category.name = nextName;
    category.updatedAt = new Date().toISOString();
    await writeProjectCategories(store);
    return category;
  });
}

async function deleteProjectCategory(categoryId) {
  return enqueueProjectCategoriesWrite(async () => {
    const store = await readProjectCategories();
    const category = store.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error("项目分类不存在");
    store.categories = store.categories.filter((item) => item.id !== categoryId);
    for (const [projectId, assignedCategoryId] of Object.entries(store.assignments)) {
      if (assignedCategoryId === categoryId) delete store.assignments[projectId];
    }
    await writeProjectCategories(store);
    return { categoryId, categoryName: category.name };
  });
}

async function assignProjectCategory(projectId, categoryId = "") {
  if (typeof projectId !== "string" || !projectId) throw new Error("项目 ID 无效");
  return enqueueProjectCategoriesWrite(async () => {
    if (!await findProjectFile(projectId, "")) throw new Error("项目不存在或已被移除");
    const store = await readProjectCategories();
    if (categoryId && !store.categories.some((category) => category.id === categoryId)) throw new Error("项目分类不存在");
    if (categoryId) store.assignments[projectId] = categoryId;
    else delete store.assignments[projectId];
    if (!store.projectOrder.includes(projectId)) store.projectOrder.push(projectId);
    await writeProjectCategories(store);
    const categoryName = store.categories.find((category) => category.id === categoryId)?.name || "";
    return { projectId, categoryId: categoryId || "", categoryName };
  });
}

async function reorderManagedProjects(projectId, beforeProjectId = "", categoryId = "") {
  if (typeof projectId !== "string" || !projectId) throw new Error("项目 ID 无效");
  return enqueueProjectCategoriesWrite(async () => {
    if (!await findProjectFile(projectId, "")) throw new Error("项目不存在或已被移除");
    if (beforeProjectId && !await findProjectFile(beforeProjectId, "")) throw new Error("目标项目不存在或已被移除");
    const store = await readProjectCategories();
    const order = store.projectOrder.filter((id) => id !== projectId);
    if (beforeProjectId && beforeProjectId !== projectId) {
      const targetIndex = order.indexOf(beforeProjectId);
      if (targetIndex >= 0) order.splice(targetIndex, 0, projectId);
      else order.push(projectId);
    } else order.push(projectId);
    store.projectOrder = order;
    if (categoryId === "uncategorized") delete store.assignments[projectId];
    else if (categoryId) {
      if (!store.categories.some((category) => category.id === categoryId)) throw new Error("项目分类不存在");
      store.assignments[projectId] = categoryId;
    }
    await writeProjectCategories(store);
    const categoryName = store.categories.find((category) => category.id === store.assignments[projectId])?.name || "";
    return { projectId, beforeProjectId, categoryId: store.assignments[projectId] || "", categoryName, projectOrder: store.projectOrder };
  });
}

async function pinManagedProject(projectId, pinned = true) {
  if (typeof projectId !== "string" || !projectId.trim()) throw new Error("项目 ID 无效");
  if (typeof pinned !== "boolean") throw new Error("项目置顶状态无效");
  return enqueueProjectCategoriesWrite(async () => {
    if (!await findProjectFile(projectId, "")) throw new Error("项目不存在或已被移除");
    const store = await readProjectCategories();
    const pinnedProjectIds = store.pinnedProjectIds.filter((id) => id !== projectId);
    if (pinned) pinnedProjectIds.unshift(projectId);
    store.pinnedProjectIds = pinnedProjectIds;
    await writeProjectCategories(store);
    return { projectId, pinned: Boolean(pinned), pinnedProjectIds: store.pinnedProjectIds, projectOrder: store.projectOrder };
  });
}

function legacyShadowAssetPath(value) {
  const match = String(value || "").match(/^\/api\/morrow\/creation\/legacy-project-assets\/([a-f0-9]{32})\/([^/?#]+)$/);
  if (!match) return "";
  const session = legacyProjectShadowSessions.get(match[1]);
  const fileName = path.basename(match[2]);
  if (!session || fileName !== match[2]) return "";
  const assetPath = path.join(session.directory, fileName);
  return isWithinDirectory(assetPath, session.directory) ? assetPath : "";
}

function projectSessionAssetPath(value) {
  const match = String(value || "").match(/^\/api\/morrow\/creation\/project-assets\/([a-f0-9]{32})\/([^/?#]+)$/);
  if (!match) return "";
  const session = projectAssetSessions.get(match[1]);
  const fileName = path.basename(match[2]);
  if (!session || fileName !== match[2]) return "";
  const assetPath = path.join(session.directory, fileName);
  return isWithinDirectory(assetPath, session.directory) ? assetPath : "";
}

function librarySessionAssetPath(value) {
  const match = String(value || "").match(/^\/api\/morrow\/creation\/library-assets\/([a-f0-9]{32})\/(master|thumbnail)\/([a-f0-9]{64})$/);
  if (!match) return "";
  const session = libraryAssetSessions.get(match[1]);
  if (!session || path.resolve(session.directory) !== path.resolve(activeStructuredLibraryDirectory)) return "";
  const relativePath = match[2] === "thumbnail" ? libraryThumbnailRef(match[3]) : libraryMasterRef(match[3]);
  return resolveLibraryAssetPath(session.directory, relativePath);
}

export async function resolveCreationLibraryMediaFile(source) {
  await ensureCreationSettingsLoaded();
  const originalSource = String(source || "").replace(/\/thumbnail\//, "/master/");
  const filePath = librarySessionAssetPath(originalSource);
  if (!filePath) throw new Error("图片预览会话已失效，请重新打开图片后再试");
  return filePath;
}

async function resolveEagleOriginalFile(original, { shouldCancel } = {}) {
  const sourcePath = path.resolve(String(original?.sourcePath || ""));
  const detected = detectEagleFileProvenance(sourcePath);
  const libraryIdentity = String(original?.libraryIdentity || detected?.libraryIdentity || "").trim();
  const eagleItemId = String(original?.eagleItemId || detected?.eagleItemId || "").trim();
  const candidates = [];
  if (sourcePath && imageExtensions.has(path.extname(sourcePath).toLowerCase())) candidates.push(sourcePath);
  if (libraryIdentity && eagleItemId) {
    const infoDirectory = path.join(libraryIdentity, "images", `${eagleItemId}.info`);
    const entries = await fs.readdir(infoDirectory, { withFileTypes: true }).catch(() => []);
    const sourceName = String(original?.sourceName || detected?.sourceName || "").trim();
    const imageEntries = entries
      .filter((entry) => entry.isFile() && imageExtensions.has(path.extname(entry.name).toLowerCase()) && !/(?:[_-](?:thumbnail|thumb))\.[^.]+$/i.test(entry.name))
      .sort((left, right) => (left.name === sourceName ? -1 : right.name === sourceName ? 1 : left.name.localeCompare(right.name)));
    for (const entry of imageEntries) candidates.push(path.join(infoDirectory, entry.name));
  }
  const uniqueCandidates = [...new Set(candidates)];
  for (const candidate of uniqueCandidates) {
    if (shouldCancel?.()) throw new Error("交付输出已取消");
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile() && Number.isSafeInteger(original?.bytes) && stat.size === original.bytes) return candidate;
  }
  return "";
}

async function deliveryOriginalResolver({ libraryDirectory = activeStructuredLibraryDirectory, cacheOriginals = false, shouldCancel, verifyContent = true } = {}) {
  if (!libraryDirectory) throw new Error("请先打开保存原图的 MORROW 资源库");
  const libraryRealRoot = await fs.realpath(libraryDirectory);
  const index = JSON.parse(await fs.readFile(path.join(libraryDirectory, "assets", "index.json"), "utf8").catch((error) => { if (error.code === "ENOENT") return '{"assets":{}}'; throw error; }));
  // This cache is scoped to one inspection, never to a later refresh. Binding
  // is still checked for every image before a shared file verification is used.
  const verifiedOriginals = cacheOriginals ? new Map() : null;
  return async (image) => {
    // Never infer originality from a display/master URL: legacy masters were
    // re-encoded. Only the immutable original reference survives this boundary.
    const original = image?.original || (image?.profileAsset ? await readLibraryAssetOriginal(libraryDirectory, image) : null);
    if (!original) throw new Error("此图片尚未关联可核验的原图，请重新关联原图");
    const asset = index.assets?.[image.hash];
    const recorded = asset?.originals || (asset?.original ? [asset.original] : []);
    const recordedOriginal = recorded.find((item) => item.sha256 === original.sha256 && item.ref === original.ref && item.bytes === original.bytes && item.extension === original.extension);
    if (!recordedOriginal) throw new Error("原图来源与此图片不匹配，请重新关联原图");
    const verificationKey = JSON.stringify([recordedOriginal.ref, recordedOriginal.sha256, recordedOriginal.bytes, recordedOriginal.extension]);
    let verification = verifiedOriginals?.get(verificationKey);
    if (!verification) {
      verification = (async () => {
        // Eagle is the authoritative local source for a dragged image. Its
        // .info id survives file renames and Eagle-folder moves, so delivery
        // can stay local and avoid a NAS round-trip. Existing projects that
        // have no resolvable Eagle source continue through the immutable
        // MORROW Library archive as a backwards-compatible fallback.
        const localSource = await resolveEagleOriginalFile(recordedOriginal, { shouldCancel });
        if (localSource) {
          if (verifyContent) {
            const digest = crypto.createHash("sha256");
            let bytes = 0;
            for await (const chunk of createReadStream(localSource)) {
              if (shouldCancel?.()) throw new Error("交付输出已取消");
              bytes += chunk.length;
              digest.update(chunk);
            }
            if (bytes !== recordedOriginal.bytes || digest.digest("hex") !== recordedOriginal.sha256) throw new Error("原图内容校验失败，请重新关联原图");
          }
          const fallbackFilePath = recordedOriginal.ref
            ? resolveLibraryAssetPath(libraryDirectory, recordedOriginal.ref)
            : "";
          return { filePath: localSource, fallbackFilePath, external: true };
        }
        if (recordedOriginal.storage === "external") throw new Error("Eagle 原图当前不可用，请打开对应资源库后重新关联原图");
        const filePath = await resolveLibraryOriginalFile(libraryDirectory, recordedOriginal, { shouldCancel, realRoot: libraryRealRoot, verifyContent });
        return { filePath, external: false };
      })().catch((error) => {
        if (error.code === "ENOENT") throw new Error("已归档的原图文件缺失，请重新关联原图");
        throw error;
      });
      verifiedOriginals?.set(verificationKey, verification);
    }
    const resolved = await verification;
    return {
      ...recordedOriginal,
      filePath: resolved.filePath,
      ...(resolved.fallbackFilePath ? { fallbackFilePath: resolved.fallbackFilePath } : {}),
      external: resolved.external,
      // resolveLibraryOriginalFile has already verified this exact file. The
      // strict inspection can safely reuse the fingerprint instead of reading
      // and hashing the same source a second time. Delivery itself verifies
      // the copied local target once, so it can skip a duplicate source scan.
      verifiedFingerprint: verifyContent ? { sha256: recordedOriginal.sha256, bytes: recordedOriginal.bytes } : undefined,
    };
  };
}

export async function inspectCreationOriginals({ images } = {}) {
  if (!Array.isArray(images) || images.length > 4096) throw new Error("原图检查列表无效或超过 4096 张限制");
  const keys = new Set();
  for (const entry of images) {
    if (!entry || typeof entry.key !== "string" || !entry.key || entry.key.length > 4096 || keys.has(entry.key)
      || !entry.image || typeof entry.image !== "object" || Array.isArray(entry.image)) throw new Error("原图检查图片身份不完整");
    keys.add(entry.key);
  }
  if (!images.length) return { results: [] };
  await ensureCreationSettingsLoaded();
  if (!usesStructuredLibrary()) {
    return { results: images.map(({ key }) => ({ key, status: "missing", message: "此图片尚未关联可核验的原图，请重新关联原图" })) };
  }
  const resolveOriginal = await deliveryOriginalResolver({ cacheOriginals: true, verifyContent: true });
  const results = [];
  for (const { key, image } of images) {
    try {
      await resolveOriginal(image);
      results.push({ key, status: "linked" });
    } catch (error) {
      results.push({ key, status: "missing", message: error?.message || "原图无法读取，请重新关联原图" });
    }
  }
  return { results };
}

// The publishing Host captures its own Library at the start of the batch.
// It verifies the local copy, avoiding an extra read of the source on a NAS.
export function createPublishOriginalResolver(libraryDirectory) {
  return deliveryOriginalResolver({ libraryDirectory, cacheOriginals: true, verifyContent: false });
}

export async function resolveCreationOriginal(image) {
  await ensureCreationSettingsLoaded();
  return (await deliveryOriginalResolver({ verifyContent: true }))(image);
}

export async function preflightCreationDelivery(project) {
  await ensureCreationSettingsLoaded();
  validateProjectSnapshot(project);
  const result = await preflightMomentsDelivery(project, await deliveryOriginalResolver({ cacheOriginals: true, verifyContent: true }), { verifySourceContent: true });
  return { ok: result.ok, issues: result.issues, groupCount: result.plan.groups.length, imageCount: result.originals.length };
}

export function cancelCreationDeliveryBegin(requestId) {
  const token = String(requestId || "").trim();
  if (token) canceledDeliveryBeginRequests.add(token);
  return { canceled: true };
}

export async function deliveryContext(projectId, preferredPath = "", required = false) {
  await ensureCreationSettingsLoaded();
  const library = activeStructuredLibraryDirectory || projectLibraryDirectory;
  const categories = projectId ? await readProjectCategories() : null;
  const categoryName = categories?.categories.find(item => item.id === categories.assignments[projectId])?.name || "";
  const file = (required || categoryName) && projectId ? await findProjectFile(projectId, preferredPath) : null;
  if (required && !file) throw new Error("请先在当前资源库保存项目，再进行自动交付");
  const summary = file ? await readProjectSummary(file) : null;
  if (library !== (activeStructuredLibraryDirectory || projectLibraryDirectory)) throw new Error("资源库已切换，请重新打开项目");
  const revision = file && required ? (await projectFileFingerprint(file)).expectedHash : "";
  return { dataRoot: morrowDataRoot, library, projectId, revision, categoryName, customer: summary?.projectName?.trim().normalize("NFC") || "" };
}

export async function beginCreationDelivery({ project, destination, requestId, selectedFolders, baiduCompatible, automatic }) {
  await ensureCreationSettingsLoaded();
  validateProjectSnapshot(project);
  const token = String(requestId || "").trim();
  const shouldCancel = () => Boolean(token && canceledDeliveryBeginRequests.has(token));
  try {
    if (shouldCancel()) throw new Error("交付输出已取消");
    return await beginMomentsDelivery({
      project,
      destination,
      automatic,
      selectedFolders,
      baiduCompatible: baiduCompatible === true,
      resolveOriginal: await deliveryOriginalResolver({ cacheOriginals: true, shouldCancel, verifyContent: false }),
      shouldCancel,
      verifySourceContent: false,
    });
  } finally {
    if (token) canceledDeliveryBeginRequests.delete(token);
  }
}

export { appendMomentsDelivery as appendCreationDelivery, finishMomentsDelivery as finishCreationDelivery, abortMomentsDelivery as abortCreationDelivery, abortAllMomentsDeliveries as abortAllCreationDeliveries };

async function resolveProjectImageSource(value) {
  const source = String(value || "");
  const dataMatch = source.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/);
  if (dataMatch) return Buffer.from(dataMatch[1], "base64");
  const filePath = legacyShadowAssetPath(source) || projectSessionAssetPath(source) || librarySessionAssetPath(source);
  if (filePath) return fs.readFile(filePath);
  throw new Error("图片来源不属于当前 Library");
}

function assetExtension(value) {
  const extension = path.extname(String(value || "").split(/[?#]/, 1)[0]).toLowerCase();
  return imageExtensions.has(extension) ? extension : ".jpg";
}

async function externalizeLegacyProjectAsset(value, assetDirectory) {
  const source = String(value || "");
  if (!source) return source;
  if (source.replaceAll("\\", "/").startsWith(`${projectAssetDirectoryName}/`)) return source;
  const cachedAssetPath = legacyShadowAssetPath(source);
  let binary = null;
  let extension = assetExtension(source);
  if (cachedAssetPath) {
    binary = await fs.readFile(cachedAssetPath);
    extension = assetExtension(cachedAssetPath);
  } else {
    const dataMatch = source.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/);
    if (!dataMatch) return source;
    binary = Buffer.from(dataMatch[1], "base64");
    extension = imageExtensionFromDataUrl(source);
  }
  const digest = crypto.createHash("sha256").update(binary).digest("hex");
  const fileName = `${digest}${extension}`;
  const outputPath = path.join(assetDirectory, fileName);
  try {
    await fs.access(outputPath);
  } catch {
    await fs.writeFile(outputPath, binary, { flag: "wx" }).catch(async (error) => {
      if (error?.code !== "EEXIST") throw error;
    });
  }
  return `${projectAssetDirectoryName}/${fileName}`;
}

async function externalizeLegacyProjectForSave(project, projectDirectory) {
  const stored = JSON.parse(JSON.stringify(project));
  delete stored.__morrowLegacyUpgrade;
  delete stored.__morrowReadOnlySource;
  const assetDirectory = path.join(projectDirectory, projectAssetDirectoryName);
  await fs.mkdir(assetDirectory, { recursive: true });
  if (stored.profile && typeof stored.profile === "object") {
    for (const field of ["avatar", "avatarOriginal", "cover", "coverOriginal"]) {
      stored.profile[field] = await externalizeLegacyProjectAsset(stored.profile[field], assetDirectory);
    }
  }
  for (const post of stored.posts || []) {
    for (const image of post?.images || []) {
      image.src = await externalizeLegacyProjectAsset(image.src, assetDirectory);
      image.thumbSrc = await externalizeLegacyProjectAsset(image.thumbSrc, assetDirectory);
    }
  }
  return stored;
}

async function preserveLegacyProjectBackup(sourcePath) {
  const directory = path.dirname(sourcePath);
  const extension = path.extname(sourcePath);
  const base = path.basename(sourcePath, extension);
  const backupPath = path.join(directory, `${base}.legacy-inline-${new Date().toISOString().replace(/[:.]/g, "-")}${extension}`);
  try {
    await fs.link(sourcePath, backupPath);
  } catch {
    await fs.copyFile(sourcePath, backupPath);
  }
  return backupPath;
}

async function listProjectJsonFiles(rootDirectory = projectLibraryDirectory) {
  const files = [];
  async function visit(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const childDirectories = [];
    for (const entry of entries) {
      if (entry.name.endsWith(".morrow-save.lock") || entry.name === "人物库" || entry.name === "导出图片" || entry.name === projectAssetDirectoryName || entry.name === projectCategoriesFileName || entry.name === captionLibraryFileName) continue;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) childDirectories.push(entryPath);
      else if (entry.isFile() && entry.name.endsWith(".json") && !entry.name.includes(".legacy-inline-")) files.push(entryPath);
    }
    // A Library may live on SMB/NAS. Walking project folders one by one makes
    // Finder metadata latency add up to minutes and leaves the modal stuck at
    // “正在读取项目…”. Read sibling project folders concurrently; summaries
    // are already read concurrently below and damaged records remain isolated.
    await Promise.all(childDirectories.map((childDirectory) => visit(childDirectory)));
  }
  await visit(rootDirectory);
  return files;
}

// Capture both roots together. A pending save belongs to this Library even
// when the user switches to a different one before its timer runs.
const captionStores = new Map();
function currentCaptionStore() {
  const directory = activeCaptionLibraryDirectory;
  const projects = projectLibraryDirectory;
  if (!directory) return null;
  const key = JSON.stringify([directory, projects]);
  if (!captionStores.has(key)) captionStores.set(key, createCaptionLibraryStore({
    directory,
    listProjectFiles: () => listProjectJsonFiles(projects),
    withLock: (filePath, task) => withProjectWriteLock(filePath, task, { createParent: false, waitMs: 5000, busyMessage: "文案库正在更新或首次汇总，请稍后重试" }),
    writeJsonAtomic,
  }));
  return captionStores.get(key);
}

function safeProjectName(value) {
  return String(value || "未命名项目").replace(/[\\/:*?"<>|]/g, "-").trim() || "未命名项目";
}

function validateDuplicateProjectName(value) {
  const name = String(value || "").trim();
  if (!name) throw new Error("请先填写新项目名称");
  if (name.length > 80) throw new Error("项目名称不能超过 80 个字");
  if (name === "." || name === ".." || /[\\/:*?"<>|]/.test(name)) {
    throw new Error("项目名称不能包含路径或文件名特殊字符");
  }
  return name;
}

function projectDirectoryFor(project) {
  return path.join(projectLibraryDirectory, safeProjectName(project.projectName || project.profile?.nickname));
}

async function projectNameIsAvailable(projectName) {
  const safeName = safeProjectName(projectName);
  for (const filePath of await listProjectJsonFiles()) {
    try {
      const summary = await readProjectSummary(filePath);
      if (safeProjectName(summary.projectName) === safeName) return false;
    } catch {
      // Damaged records cannot establish a valid name collision.
    }
  }
  return true;
}

async function duplicateManagedProject(projectId, preferredPath, projectName) {
  const captions = currentCaptionStore();
  if (typeof projectId !== "string" || !projectId) throw new Error("项目 ID 无效");
  const nextName = validateDuplicateProjectName(projectName);
  if (!await projectNameIsAvailable(nextName)) throw new Error("该项目名称已存在，请重新命名");
  const sourcePath = await findProjectFile(projectId, preferredPath);
  if (!sourcePath) throw new Error("原项目不存在或已被移除");
  const source = await loadProjectForDesktop(sourcePath);
  const sourceCategoryId = (await readProjectCategories()).assignments[projectId] || "";
  const now = new Date().toISOString();
  const duplicate = {
    ...source,
    projectId: crypto.randomUUID(),
    projectName: nextName,
    createdAt: now,
    updatedAt: now,
    sourceProjectId: projectId,
    exportDirectory: "",
  };
  delete duplicate.__morrowReadOnlySource;
  delete duplicate.__morrowLegacyUpgrade;
  const directory = projectDirectoryFor(duplicate);
  const filePath = path.join(directory, `${safeProjectName(nextName)}-朋友圈搭建方案.json`);
  if (await fs.stat(filePath).then(() => true).catch(() => false)) throw new Error("该项目名称已存在，请重新命名");
  await fs.mkdir(directory, { recursive: true });
  const { project: canonicalProject } = await persistMomentsProjectAssets(duplicate, {
    libraryDirectory: activeStructuredLibraryDirectory,
    resolveSource: resolveProjectImageSource,
  });
  const savedProject = { ...canonicalProject, updatedAt: now };
  await writeJsonAtomic(filePath, savedProject);
  if (sourceCategoryId) await assignProjectCategory(savedProject.projectId, sourceCategoryId);
  captions?.projectSaved(savedProject);
  return {
    projectId: savedProject.projectId,
    sourceProjectId: projectId,
    projectName: nextName,
    createdAt: savedProject.createdAt,
    updatedAt: savedProject.updatedAt,
    filePath,
    project: await loadProjectForDesktop(filePath),
  };
}

function clonePostForProjectCopy(post) {
  const cloned = JSON.parse(JSON.stringify(post || {}));
  cloned.id = crypto.randomUUID();
  cloned.images = (Array.isArray(cloned.images) ? cloned.images : []).map((image) => ({
    ...image,
    id: crypto.randomUUID(),
  }));
  // Social interactions belong to the source client/project and must never be
  // copied into another client's project by a content reuse operation.
  cloned.social = { likeIds: [], comments: [] };
  delete cloned.manualOrder;
  return cloned;
}

async function copyPostToManagedProject({ sourceProjectId, sourceFilePath = "", postId, targetProjectId, targetFilePath = "" } = {}) {
  const captions = currentCaptionStore();
  if (typeof sourceProjectId !== "string" || !sourceProjectId) throw new Error("源项目 ID 无效");
  if (typeof targetProjectId !== "string" || !targetProjectId) throw new Error("目标项目 ID 无效");
  if (sourceProjectId === targetProjectId) throw new Error("目标项目必须是其他项目");
  if (typeof postId !== "string" || !postId) throw new Error("朋友圈内容 ID 无效");

  const sourcePath = await findProjectFile(sourceProjectId, sourceFilePath);
  const targetPath = await findProjectFile(targetProjectId, targetFilePath);
  if (!sourcePath) throw new Error("源项目不存在或已被移除");
  if (!targetPath) throw new Error("目标项目不存在或已被移除");
  if (path.resolve(sourcePath) === path.resolve(targetPath)) throw new Error("目标项目必须是其他项目");

  const sourceGuard = await projectFileFingerprint(sourcePath);
  const targetGuard = await projectFileFingerprint(targetPath);
  const source = await loadProjectForDesktop(sourcePath);
  const sourcePost = (source.posts || []).find((post) => post.id === postId);
  if (!sourcePost) throw new Error("源项目中的朋友圈内容不存在");
  const copiedPost = clonePostForProjectCopy(sourcePost);
  const target = await loadProjectForDesktop(targetPath);

  const result = await enqueueProjectSave(targetPath, async () => {
    const currentTargetGuard = await projectFileFingerprint(targetPath);
    if (currentTargetGuard.expectedHash !== targetGuard.expectedHash) {
      throw new Error("目标项目在复制期间发生变化，请重新打开后再试");
    }
    const currentSourceGuard = await projectFileFingerprint(sourcePath);
    if (currentSourceGuard.expectedHash !== sourceGuard.expectedHash) {
      throw new Error("源项目在复制期间发生变化，请重新打开后再试");
    }
    const nextTarget = {
      ...target,
      posts: [...(target.posts || []), copiedPost],
      updatedAt: new Date().toISOString(),
    };
    delete nextTarget.__morrowSaveGuard;
    validateProjectSnapshot(nextTarget);
    const { project: canonicalProject } = await persistMomentsProjectAssets(nextTarget, {
      libraryDirectory: activeStructuredLibraryDirectory,
      resolveSource: resolveProjectImageSource,
    });
    const savedProject = { ...canonicalProject, exportDirectory: "", updatedAt: nextTarget.updatedAt };
    await writeJsonAtomic(targetPath, savedProject);
    const fingerprint = await projectFileFingerprint(targetPath);
    await appendProjectOperation(targetPath, {
      operation: "copy-post-to-project",
      sourceProjectId,
      sourcePostId: postId,
      targetProjectId,
      copiedPostId: copiedPost.id,
      at: savedProject.updatedAt,
      revision: fingerprint.expectedHash,
    });
    return { savedProject, fingerprint };
  });

  captions?.projectSaved(result.savedProject);
  return {
    sourceProjectId,
    sourcePostId: postId,
    targetProjectId,
    copiedPostId: copiedPost.id,
    targetProjectName: target.projectName || target.profile?.nickname || "未命名项目",
    filePath: targetPath,
    project: await loadProjectForDesktop(targetPath),
    saveGuard: { ...result.fingerprint, path: targetPath },
  };
}

async function renameManagedProject(projectId, preferredPath, projectName) {
  if (typeof projectId !== "string" || !projectId) throw new Error("项目 ID 无效");
  const nextName = validateDuplicateProjectName(projectName);
  const sourcePath = await findProjectFile(projectId, preferredPath);
  if (!sourcePath) throw new Error("原项目不存在或已被移除");
  const resolvedSource = path.resolve(sourcePath);
  if (!isWithinDirectory(resolvedSource, projectLibraryDirectory)) throw new Error("项目文件不在当前 MORROW 朋友圈库内");
  const sourceDirectory = path.dirname(resolvedSource);
  const current = await loadProjectForDesktop(resolvedSource);
  if (safeProjectName(current.projectName) === safeProjectName(nextName)) return { projectId, projectName: nextName, filePath: resolvedSource, project: current };
  if (!await projectNameIsAvailable(nextName)) throw new Error("该项目名称已存在，请重新命名");
  const targetDirectory = projectDirectoryFor({ projectName: nextName, profile: current.profile });
  const targetPath = path.join(targetDirectory, `${safeProjectName(nextName)}-朋友圈搭建方案.json`);
  const targetStat = await fs.stat(targetDirectory).catch(() => null);
  if (targetStat) {
    if (!targetStat.isDirectory()) throw new Error("该项目名称已存在，请重新命名");
    const targetEntries = await fs.readdir(targetDirectory, { withFileTypes: true });
    if (targetEntries.length) throw new Error("该项目名称已存在，请重新命名");
    // A previous interrupted rename can leave an empty destination directory.
    // It carries no project data and is safe to remove before retrying.
    await fs.rmdir(targetDirectory);
  }
  await fs.mkdir(path.dirname(targetDirectory), { recursive: true });
  await fs.rename(sourceDirectory, targetDirectory);
  const renamedProject = { ...current, projectName: nextName, updatedAt: new Date().toISOString() };
  const oldFileName = path.basename(resolvedSource);
  const movedPath = path.join(targetDirectory, oldFileName);
  const finalPath = path.join(targetDirectory, `${safeProjectName(nextName)}-朋友圈搭建方案.json`);
  if (movedPath !== finalPath) await fs.rename(movedPath, finalPath);
  await writeJsonAtomic(finalPath, renamedProject);
  return { projectId, projectName: nextName, filePath: finalPath, project: await loadProjectForDesktop(finalPath) };
}

async function deleteManagedProject(projectId, preferredPath) {
  if (typeof projectId !== "string" || !projectId) throw new Error("项目 ID 无效");
  const sourcePath = await findProjectFile(projectId, preferredPath);
  if (!sourcePath) throw new Error("原项目不存在或已被移除");
  const resolvedSource = path.resolve(sourcePath);
  if (!isWithinDirectory(resolvedSource, projectLibraryDirectory)) throw new Error("项目文件不在当前 MORROW 朋友圈库内");
  const projectDirectory = path.dirname(resolvedSource);
  if (path.resolve(projectDirectory) === path.resolve(projectLibraryDirectory)) throw new Error("项目目录无效，拒绝删除");
  const recycleRoot = path.join(activeStructuredLibraryDirectory || projectLibraryDirectory, "backups", "deleted-projects");
  await fs.mkdir(recycleRoot, { recursive: true });
  const project = await readProjectSummary(resolvedSource);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const recyclePath = path.join(recycleRoot, `${safeProjectName(project.projectName || project.profile?.nickname || projectId)}-${stamp}`);
  await fs.rename(projectDirectory, recyclePath);
  await enqueueProjectCategoriesWrite(async () => {
    const store = await readProjectCategories();
    delete store.assignments[projectId];
    store.projectOrder = store.projectOrder.filter((id) => id !== projectId);
    store.pinnedProjectIds = store.pinnedProjectIds.filter((id) => id !== projectId);
    await writeProjectCategories(store);
  });
  return { projectId, filePath: resolvedSource, recyclePath, projectName: project.projectName || projectId };
}

function projectExportDirectory(projectName) {
  if (usesStructuredLibrary()) return path.join(activeStructuredLibraryDirectory, "exports", "phone-screenshots", safeProjectName(projectName));
  return path.join(projectLibraryDirectory, safeProjectName(projectName), "导出图片");
}

async function chooseOneTimeExportDirectory(currentDirectory = "") {
  if (process.platform !== "darwin") return { directory: currentDirectory || downloadsDirectory };
  const script = [
    "on run argv",
    "set defaultFolder to POSIX file (item 1 of argv)",
    "return POSIX path of (choose folder with prompt \"选择本次图片导出文件夹\" default location defaultFolder)",
    "end run",
  ];
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", script.flatMap((line) => ["-e", line]).concat(currentDirectory || downloadsDirectory));
    const directory = stdout.trim().replace(/\/$/, "");
    return directory ? { directory } : null;
  } catch {
    return null;
  }
}

async function chooseCreationDirectory(prompt, currentDirectory) {
  if (process.platform !== "darwin") return null;
  const script = [
    "on run argv",
    "set defaultFolder to POSIX file (item 1 of argv)",
    "set dialogPrompt to item 2 of argv",
    "return POSIX path of (choose folder with prompt dialogPrompt default location defaultFolder)",
    "end run",
  ];
  try {
    const args = script.flatMap((line) => ["-e", line]).concat(currentDirectory, prompt);
    const { stdout } = await execFileAsync("/usr/bin/osascript", args);
    return stdout.trim().replace(/\/$/, "") || null;
  } catch {
    return null;
  }
}

async function createHostThumbnailDataUrl(dataUrl, maxEdge = 360) {
  const match = String(dataUrl || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
  if (!match) return "";
  if (process.platform !== "darwin") return "";
  const boundedEdge = Math.max(80, Math.min(720, Number(maxEdge) || 360));
  const temporaryRoot = process.env.TMPDIR || "/tmp";
  const temporaryDirectory = await fs.mkdtemp(path.join(temporaryRoot, "morrow-creation-thumb-"));
  const sourcePath = path.join(temporaryDirectory, `source${imageExtensionFromDataUrl(dataUrl)}`);
  const outputPath = path.join(temporaryDirectory, "thumbnail.jpg");
  try {
    await fs.writeFile(sourcePath, Buffer.from(match[1], "base64"));
    await execFileAsync("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", String(boundedEdge), sourcePath, "--out", outputPath]);
    const result = await fs.readFile(outputPath);
    return result.length > 100 && result.length < 750_000
      ? `data:image/jpeg;base64,${result.toString("base64")}`
      : "";
  } catch {
    return "";
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

function plannerContentRootDirectory() {
  return path.join(projectLibraryDirectory, "私域中台");
}

function plannerDateDirectory(payload = {}) {
  return path.join(
    plannerContentRootDirectory(),
    "发布日历",
    safeProjectName(payload.yearFolderName || "未排期"),
    safeProjectName(payload.monthFolderName || "未排期"),
    safeProjectName(payload.dateFolderName || payload.date || "未排期"),
  );
}

function plannerPostDirectory(payload = {}) {
  return path.join(plannerDateDirectory(payload), safeProjectName(payload.folderName || "未命名朋友圈"));
}

function peopleLibraryDirectory() {
  return path.join(projectLibraryDirectory, "人物库");
}

function peopleAvatarDirectory(gender) {
  return path.join(peopleLibraryDirectory(), peopleAvatarDirectories[gender] || peopleAvatarDirectories.female);
}

function socialLibraryFilePath() {
  return path.join(peopleLibraryDirectory(), "social-library.json");
}

async function ensurePeopleLibrary() {
  const directory = peopleLibraryDirectory();
  await fs.mkdir(directory, { recursive: true });
  await Promise.all(Object.values(peopleAvatarDirectories).map((folderName) => fs.mkdir(path.join(directory, folderName), { recursive: true })));
  return directory;
}

function isImageFile(fileName) {
  return imageExtensions.has(path.extname(fileName).toLowerCase());
}

function imageMimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  if (extension === ".gif") return "image/gif";
  return "image/jpeg";
}

function stablePersonId(gender, filePath) {
  return `avatar-${gender}-${crypto.createHash("sha1").update(filePath).digest("hex")}`;
}

async function readSocialLibraryJson() {
  try {
    return JSON.parse(await fs.readFile(socialLibraryFilePath(), "utf8"));
  } catch {
    return {};
  }
}

async function listPeopleAvatarFiles(gender) {
  const directory = peopleAvatarDirectory(gender);
  await fs.mkdir(directory, { recursive: true });
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && isImageFile(entry.name))
    .map((entry) => path.join(directory, entry.name))
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
}

async function imageFileToDataUrl(filePath) {
  const buffer = await fs.readFile(filePath);
  if (/\.(livp|libp)$/i.test(filePath)) return `data:image/jpeg;base64,${(await renderLibraryImagePreview(buffer, "avatar")).toString("base64")}`;
  return `data:${imageMimeType(filePath)};base64,${buffer.toString("base64")}`;
}

async function loadSocialLibraryData() {
  const directory = await ensurePeopleLibrary();
  const saved = await readSocialLibraryJson();
  const savedPeople = Array.isArray(saved.people) ? saved.people : [];
  const savedBySource = new Map(savedPeople.filter((person) => person.sourcePath).map((person) => [person.sourcePath, person]));
  const savedById = new Map(savedPeople.map((person) => [person.id, person]));
  const scannedPeople = [];

  for (const gender of Object.keys(peopleAvatarDirectories)) {
    const files = await listPeopleAvatarFiles(gender);
    for (const filePath of files) {
      const id = stablePersonId(gender, filePath);
      const previous = savedBySource.get(filePath) || savedById.get(id);
      const fileNamePerson = personNameFromAvatarFile(filePath);
      scannedPeople.push({
        id,
        name: previous?.name ? cleanPersonDisplayName(previous.name) : fileNamePerson,
        gender: previous?.gender || gender,
        avatar: await imageFileToDataUrl(filePath),
        sourcePath: filePath,
        sourceFileName: path.basename(filePath),
        fileNamePerson,
      });
    }
  }

  // Shared avatar people are derived from a read-only, versioned source. They are
  // intentionally never written back into social-library.json as local copies.
  const localExternalPeople = savedPeople.filter((person) => !person.sourcePath && !person.sourceIdentity && person.avatar);
  const sharedAvatarSource = await loadSharedAvatarSource({ cacheFile: sharedAvatarSourceCacheFile });
  const sharedPeople = annotateSharedAvatarMigration(sharedAvatarSource.people, [...localExternalPeople, ...scannedPeople]);
  return {
    // Eagle's published source is the only selectable people source.  Legacy
    // MORROW records remain on disk for recovery and migration evidence, but
    // must not silently reappear beside, or become a fallback for, team people.
    people: sharedPeople,
    namePools: { female: saved.namePools?.female || [], male: saved.namePools?.male || [] },
    directory,
    avatarDirectories: {
      female: path.join(directory, peopleAvatarDirectories.female),
      male: path.join(directory, peopleAvatarDirectories.male),
    },
    sharedAvatarSource: {
      state: sharedAvatarSource.state,
      sourceId: sharedAvatarSource.sourceId,
      libraryIdentity: sharedAvatarSource.libraryIdentity || "",
      manifestVersion: sharedAvatarSource.manifestVersion || 0,
      generatedAt: sharedAvatarSource.generatedAt || "",
      counts: sharedAvatarSource.counts,
      invalid: sharedAvatarSource.invalid,
      reason: sharedAvatarSource.reason || "",
      legacyPeopleRetained: localExternalPeople.length + scannedPeople.length,
    },
  };
}

async function writeSocialLibraryData(library) {
  await fs.mkdir(peopleLibraryDirectory(), { recursive: true });
  const people = Array.isArray(library.people)
    ? library.people
      .filter((person) => !person?.sourceIdentity)
      .map((person) => person.sourcePath ? { ...person, avatar: "" } : person)
    : [];
  const { sharedAvatarSource: _sharedAvatarSource, ...localLibrary } = library || {};
  await fs.writeFile(socialLibraryFilePath(), JSON.stringify({ ...localLibrary, people }, null, 2), "utf8");
  return true;
}

async function saveAvatarDataUrls(gender, files = []) {
  if (!peopleAvatarDirectories[gender]) throw new Error("Invalid gender");
  const directory = peopleAvatarDirectory(gender);
  await fs.mkdir(directory, { recursive: true });
  for (const file of files) {
    const match = String(file.dataUrl || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
    if (!match) continue;
    const safeName = path.basename(file.fileName || `头像-${Date.now()}.jpg`);
    const filePath = await nextAvailablePath(directory, safeName);
    await fs.writeFile(filePath, Buffer.from(match[1], "base64"));
  }
  return loadSocialLibraryData();
}

function safeAvatarFileStem(value) {
  return String(value || "小红书用户")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "小红书用户";
}

function normalizeImportedGender(value) {
  const gender = String(value || "").toLowerCase();
  if (["female", "woman", "girl", "女", "女生", "女性"].includes(gender)) return "female";
  if (["male", "man", "boy", "男", "男生", "男性"].includes(gender)) return "male";
  return "";
}

function imageExtensionFromContentType(contentType = "", fallback = "") {
  const type = String(contentType).toLowerCase();
  if (type.includes("png")) return ".png";
  if (type.includes("webp")) return ".webp";
  if (type.includes("gif")) return ".gif";
  const extension = path.extname(String(fallback).split(/[?#]/, 1)[0]).toLowerCase();
  return imageExtensions.has(extension) ? extension : ".jpg";
}

async function readImportedAvatarImage(item = {}) {
  const dataUrl = String(item.dataUrl || "").trim();
  const dataMatch = dataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataMatch) {
    return {
      buffer: Buffer.from(dataMatch[2], "base64"),
      extension: imageExtensionFromDataUrl(dataUrl),
    };
  }
  const avatarUrl = String(item.avatarUrl || "").trim();
  if (!/^https?:\/\//i.test(avatarUrl)) throw new Error("missing avatar url");
  const response = await fetch(avatarUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Referer: "https://www.xiaohongshu.com/",
    },
  });
  if (!response.ok) throw new Error(`avatar download failed: ${response.status}`);
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    extension: imageExtensionFromContentType(response.headers.get("content-type") || "", avatarUrl),
  };
}

async function importXhsAvatarItems(items = []) {
  await ensurePeopleLibrary();
  const saved = await readSocialLibraryJson();
  const savedPeople = Array.isArray(saved.people) ? saved.people : [];
  const existingByProfile = new Map(savedPeople.filter((person) => person.xhsProfileUrl).map((person) => [person.xhsProfileUrl, person]));
  const importedPeople = [...savedPeople];
  const summary = { found: items.length, importedFemale: 0, importedMale: 0, skippedUnknownGender: 0, skippedDuplicate: 0, failed: 0 };

  for (const item of items) {
    const gender = normalizeImportedGender(item.gender);
    if (!gender) {
      summary.skippedUnknownGender += 1;
      continue;
    }
    const profileUrl = String(item.profileUrl || "").trim();
    if (profileUrl && existingByProfile.has(profileUrl)) {
      summary.skippedDuplicate += 1;
      continue;
    }
    try {
      const image = await readImportedAvatarImage(item);
      const hashSource = profileUrl || item.avatarUrl || `${item.name || ""}-${Date.now()}`;
      const shortHash = crypto.createHash("sha1").update(hashSource).digest("hex").slice(0, 10);
      const targetDirectory = peopleAvatarDirectory(gender);
      await fs.mkdir(targetDirectory, { recursive: true });
      const fileName = `${safeAvatarFileStem(item.name)} - 小红书 - ${shortHash}${image.extension}`;
      const filePath = await nextAvailablePath(targetDirectory, fileName);
      await fs.writeFile(filePath, image.buffer);
      const person = {
        id: stablePersonId(gender, filePath),
        name: cleanPersonDisplayName(item.name) || personNameFromAvatarFile(filePath),
        gender,
        avatar: "",
        sourcePath: filePath,
        sourceFileName: path.basename(filePath),
        fileNamePerson: personNameFromAvatarFile(filePath),
        xhsProfileUrl: profileUrl,
        xhsAvatarUrl: String(item.avatarUrl || "").trim(),
        importedFrom: "xiaohongshu",
        importedAt: new Date().toISOString(),
      };
      importedPeople.push(person);
      if (profileUrl) existingByProfile.set(profileUrl, person);
      if (gender === "female") summary.importedFemale += 1;
      else summary.importedMale += 1;
    } catch {
      summary.failed += 1;
    }
  }

  await writeSocialLibraryData({ ...saved, people: importedPeople });
  const library = await loadSocialLibraryData();
  return { ...library, importSummary: summary };
}

function imageExtensionFromDataUrl(dataUrl = "") {
  const mime = String(dataUrl).match(/^data:image\/([a-zA-Z0-9.+-]+);base64,/)?.[1]?.toLowerCase();
  if (mime === "png") return ".png";
  if (mime === "webp") return ".webp";
  if (mime === "gif") return ".gif";
  return ".jpg";
}

function normalizedPlannerImageExtension(value = "") {
  const extension = path.extname(String(value).split(/[?#]/, 1)[0]).toLowerCase();
  return imageExtensions.has(extension) ? extension : ".jpg";
}

async function existingPlannerImagePath(source = "") {
  const value = String(source || "").trim();
  if (!value) return "";
  const candidates = [];
  if (value.startsWith("file://")) {
    try {
      candidates.push(decodeURIComponent(new URL(value).pathname));
    } catch {
      return "";
    }
  } else if (path.isAbsolute(value)) {
    candidates.push(value);
  }
  let pathname = "";
  try {
    pathname = decodeURIComponent(new URL(value, "http://127.0.0.1").pathname).replace(/^\/+/, "");
  } catch {
    pathname = value.replace(/^\/+/, "");
  }
  if (pathname) {
    candidates.push(
      path.resolve(applicationRoot, "public", pathname),
      path.resolve(applicationRoot, "dist", pathname),
    );
  }
  for (const candidate of [...new Set(candidates)]) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile() && isImageFile(candidate)) return candidate;
    } catch {
      // Continue through local public/dist candidates.
    }
  }
  return "";
}

async function readPlannerImageSource(source = "") {
  if (source?.livePhoto) {
    const original = await resolveCreationOriginal(source);
    return { buffer: await fs.readFile(original.filePath), extension: original.extension };
  }
  const value = String(typeof source === "object" ? source?.src || source?.thumbSrc || "" : source || "").trim();
  const dataMatch = value.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
  if (dataMatch) {
    return { buffer: Buffer.from(dataMatch[1], "base64"), extension: imageExtensionFromDataUrl(value) };
  }
  const localPath = await existingPlannerImagePath(value);
  if (localPath) {
    return { buffer: await fs.readFile(localPath), extension: normalizedPlannerImageExtension(localPath) };
  }
  if (/^https?:\/\//i.test(value)) {
    const response = await fetch(value);
    if (!response.ok) throw new Error(`图片下载失败：${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      extension: imageExtensionFromDataUrl(`data:${contentType};base64,`) || normalizedPlannerImageExtension(value),
    };
  }
  throw new Error("存在无法读取的图片，请重新添加后再提交");
}

async function removePlannerNumberedImages(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries
    .filter((entry) => entry.isFile() && /^\d{2}\.(?:jpe?g|png|webp|gif|heic|heif|livp|libp)$/i.test(entry.name))
    .map((entry) => fs.rm(path.join(directory, entry.name), { force: true })));
}

async function writePlannerPostFolderFiles(directory, payload = {}) {
  const images = Array.isArray(payload.images) ? payload.images : [];
  const resolvedImages = await Promise.all(images.map(readPlannerImageSource));
  await removePlannerNumberedImages(directory);
  const imagePaths = [];
  for (let index = 0; index < resolvedImages.length; index += 1) {
    const image = resolvedImages[index];
    const filePath = path.join(directory, `${String(index + 1).padStart(2, "0")}${image.extension}`);
    await fs.writeFile(filePath, image.buffer);
    imagePaths.push(filePath);
  }
  await fs.writeFile(path.join(directory, "文案.txt"), String(payload.text || ""), "utf8");
  await fs.writeFile(path.join(directory, "内容.json"), JSON.stringify({
    postId: payload.postId || "",
    date: payload.date || "",
    folderName: payload.folderName || "",
    text: payload.text || "",
    metadata: payload.metadata || {},
    imageCount: imagePaths.length,
    imageFiles: imagePaths.map((filePath) => path.basename(filePath)),
  }, null, 2), "utf8");
  return imagePaths;
}

async function revealPlannerPostFolder(directory, imagePaths = []) {
  if (process.platform !== "darwin" || !imagePaths.length) {
    if (process.platform === "darwin") execFile("/usr/bin/open", [directory], () => {});
    return;
  }
  const script = `
tell application "Finder"
  activate
  set imageFiles to {}
${imagePaths.map((filePath) => `  set end of imageFiles to POSIX file ${JSON.stringify(filePath)} as alias`).join("\n")}
  reveal imageFiles
end tell`;
  try {
    await execFileAsync("/usr/bin/osascript", ["-e", script]);
  } catch {
    execFile("/usr/bin/open", [directory], () => {});
  }
}

async function openPlannerPostFolder(payload = {}) {
  return syncPlannerPostFolder(payload, { reveal: true });
}

async function cleanupEmptyPlannerParents(directory) {
  const root = path.resolve(plannerContentRootDirectory());
  let parent = path.dirname(directory);
  while (parent !== root && parent.startsWith(`${root}${path.sep}`)) {
    const entries = await fs.readdir(parent).catch(() => ["keep"]);
    if (entries.length) break;
    await fs.rmdir(parent).catch(() => {});
    parent = path.dirname(parent);
  }
}

async function syncPlannerPostFolder(payload = {}, options = {}) {
  const directory = plannerPostDirectory(payload);
  const root = path.resolve(plannerContentRootDirectory());
  const previousDirectory = payload.directory ? path.resolve(payload.directory) : "";
  if (previousDirectory && previousDirectory !== root && !previousDirectory.startsWith(`${root}${path.sep}`)) {
    throw new Error("Invalid planner folder");
  }
  await fs.mkdir(directory, { recursive: true });
  const imagePaths = await writePlannerPostFolderFiles(directory, payload);
  if (previousDirectory && previousDirectory !== directory) {
    await fs.rm(previousDirectory, { recursive: true, force: true });
    await cleanupEmptyPlannerParents(previousDirectory);
  }
  if (options.reveal) await revealPlannerPostFolder(directory, imagePaths);
  return { directory, imagePaths, writtenImageCount: imagePaths.length };
}

async function deletePlannerPostFolder(payload = {}) {
  const directory = payload.directory ? path.resolve(payload.directory) : plannerPostDirectory(payload);
  const root = path.resolve(plannerContentRootDirectory());
  if (directory !== root && !directory.startsWith(`${root}${path.sep}`)) throw new Error("Invalid planner folder");
  await fs.rm(directory, { recursive: true, force: true });
  await cleanupEmptyPlannerParents(directory);
  return { directory, deleted: true };
}

async function nextAvailablePath(directory, fileName) {
  const extension = path.extname(fileName);
  const baseName = path.basename(fileName, extension);
  let candidate = path.join(directory, fileName);
  let copyNumber = 2;
  while (true) {
    try {
      await fs.access(candidate);
      candidate = path.join(directory, `${baseName} (${copyNumber})${extension}`);
      copyNumber += 1;
    } catch {
      return candidate;
    }
  }
}

function validChatId(chatId) {
  return typeof chatId === "string" && /^[a-zA-Z0-9-]+$/.test(chatId);
}

let chatArchiveMigrationChecked = false;

async function ensureChatArchiveDirectory() {
  const directoryAlreadyExists = await fs.stat(chatArchiveDirectory).then((stat) => stat.isDirectory()).catch(() => false);
  await fs.mkdir(chatArchiveDirectory, { recursive: true });
  if (!chatArchiveMigrationChecked) {
    chatArchiveMigrationChecked = true;
    if (!directoryAlreadyExists) {
      await fs.cp(legacyChatArchiveDirectory, chatArchiveDirectory, { recursive: true, force: false, errorOnExist: false }).catch(() => {});
    }
  }
  return chatArchiveDirectory;
}

function chatArchiveStem(record = {}) {
  const selfName = safeProjectName(record.chat?.self?.name || "我方");
  const peerName = safeProjectName(record.chat?.peer?.name || "对方");
  return `${selfName}和${peerName}的聊天记录`;
}

function chatArchiveFileName(record = {}) {
  return `${chatArchiveStem(record)}.json`;
}

async function listChatArchiveJsonFiles() {
  await ensureChatArchiveDirectory();
  const entries = await fs.readdir(chatArchiveDirectory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(chatArchiveDirectory, entry.name);
    if (entry.isDirectory()) {
      const childEntries = await fs.readdir(entryPath, { withFileTypes: true }).catch(() => []);
      for (const child of childEntries) {
        if (child.isFile() && child.name.endsWith(".json")) files.push(path.join(entryPath, child.name));
      }
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(entryPath);
    }
  }
  return files;
}

async function findChatArchiveFile(chatId, preferredPath = "") {
  if (!validChatId(chatId)) throw new Error("Invalid chat ID");
  const root = path.resolve(chatArchiveDirectory);
  if (preferredPath) {
    const candidate = path.resolve(preferredPath);
    if (candidate.startsWith(`${root}${path.sep}`)) {
      try {
        const record = JSON.parse(await fs.readFile(candidate, "utf8"));
        if (record.chatId === chatId) return candidate;
      } catch {
        // Fall through to ID discovery.
      }
    }
  }
  for (const filePath of await listChatArchiveJsonFiles()) {
    try {
      const record = JSON.parse(await fs.readFile(filePath, "utf8"));
      if (record.chatId === chatId) return filePath;
    } catch {
      // Ignore damaged records.
    }
  }
  return "";
}

async function writeChatArchiveDataUrl(dataUrl, directory, fileStem) {
  const match = String(dataUrl || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
  if (!match) return dataUrl;
  await fs.mkdir(directory, { recursive: true });
  const fileName = `${safeProjectName(fileStem)}${imageExtensionFromDataUrl(dataUrl)}`;
  await fs.writeFile(path.join(directory, fileName), Buffer.from(match[1], "base64"));
  return fileName;
}

async function externalizeChatArchiveAssets(record, directory) {
  const stored = JSON.parse(JSON.stringify(record));
  const assetDirectory = path.join(directory, "素材");
  const avatarDirectory = path.join(assetDirectory, "头像");
  const messageDirectory = path.join(assetDirectory, "消息图片");
  await fs.rm(assetDirectory, { recursive: true, force: true });
  for (const [side, fileStem] of [["self", "我方头像"], ["peer", "对方头像"]]) {
    const avatar = stored.chat?.[side]?.avatar;
    if (!String(avatar || "").startsWith("data:image/")) continue;
    const fileName = await writeChatArchiveDataUrl(avatar, avatarDirectory, fileStem);
    stored.chat[side].avatar = path.posix.join("素材", "头像", fileName);
    // Archives own a snapshot. A later removal from the read-only shared source
    // must never break a previously saved conversation.
    if (stored.chat[side].avatarSource) stored.chat[side].avatarSourceSnapshot = true;
  }
  const messages = Array.isArray(stored.chat?.messages) ? stored.chat.messages : [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.type !== "image" || !String(message.image || "").startsWith("data:image/")) continue;
    const fileName = await writeChatArchiveDataUrl(
      message.image,
      messageDirectory,
      `${String(index + 1).padStart(2, "0")}-${String(message.id || "图片").slice(0, 8)}`,
    );
    message.image = path.posix.join("素材", "消息图片", fileName);
  }
  return stored;
}

async function hydrateChatArchiveImage(value, directory) {
  const source = String(value || "");
  if (!source.startsWith("素材/")) return source;
  const filePath = path.resolve(directory, ...source.split("/"));
  if (!filePath.startsWith(`${path.resolve(directory)}${path.sep}`)) return "";
  try {
    const buffer = await fs.readFile(filePath);
    return `data:${imageMimeType(filePath)};base64,${buffer.toString("base64")}`;
  } catch {
    return "";
  }
}

async function hydrateChatArchive(record, filePath) {
  const hydrated = JSON.parse(JSON.stringify(record));
  const directory = path.dirname(filePath);
  if (hydrated.chat?.self) hydrated.chat.self.avatar = await hydrateChatArchiveImage(hydrated.chat.self.avatar, directory);
  if (hydrated.chat?.peer) hydrated.chat.peer.avatar = await hydrateChatArchiveImage(hydrated.chat.peer.avatar, directory);
  for (const message of hydrated.chat?.messages || []) {
    if (message.type === "image") message.image = await hydrateChatArchiveImage(message.image, directory);
  }
  return hydrated;
}

async function nextChatArchiveDirectory(record) {
  const stem = chatArchiveStem(record);
  let directory = path.join(chatArchiveDirectory, stem);
  let copyNumber = 2;
  while (true) {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    const jsonFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
    if (!jsonFiles.length) return directory;
    for (const entry of jsonFiles) {
      try {
        const existing = JSON.parse(await fs.readFile(path.join(directory, entry.name), "utf8"));
        if (existing.chatId === record.chatId) return directory;
      } catch {
        // A damaged JSON file still reserves this folder name.
      }
    }
    directory = path.join(chatArchiveDirectory, `${stem} (${copyNumber})`);
    copyNumber += 1;
  }
}

async function normalizeChatArchivePath(filePath, record) {
  const root = path.resolve(chatArchiveDirectory);
  const sourceDirectory = path.dirname(filePath);
  const targetDirectory = await nextChatArchiveDirectory(record);
  const targetFilePath = path.join(targetDirectory, chatArchiveFileName(record));
  if (path.resolve(sourceDirectory) === root) {
    await fs.mkdir(targetDirectory, { recursive: true });
    if (path.resolve(filePath) !== path.resolve(targetFilePath)) await fs.rename(filePath, targetFilePath);
    return targetFilePath;
  }
  let movedFilePath = filePath;
  if (path.resolve(sourceDirectory) !== path.resolve(targetDirectory)) {
    await fs.rename(sourceDirectory, targetDirectory);
    movedFilePath = path.join(targetDirectory, path.basename(filePath));
  }
  if (path.resolve(movedFilePath) !== path.resolve(targetFilePath)) await fs.rename(movedFilePath, targetFilePath);
  return targetFilePath;
}

async function saveChatArchive(record, preferredPath = "") {
  if (!validChatId(record?.chatId)) throw new Error("Invalid chat ID");
  await ensureChatArchiveDirectory();
  const previousPath = await findChatArchiveFile(record.chatId, preferredPath);
  const directory = await nextChatArchiveDirectory(record);
  await fs.mkdir(path.join(directory, "导出图片"), { recursive: true });
  const updatedAt = new Date().toISOString();
  const stored = await externalizeChatArchiveAssets({
    ...record,
    archiveSchemaVersion: Math.max(1, Number(record.archiveSchemaVersion) || 1),
    createdAt: record.createdAt || updatedAt,
    updatedAt,
  }, directory);
  const filePath = path.join(directory, chatArchiveFileName(record));
  await fs.writeFile(filePath, JSON.stringify(stored, null, 2), "utf8");
  if (previousPath && previousPath !== filePath) {
    const previousDirectory = path.dirname(previousPath);
    if (path.resolve(previousDirectory) === path.resolve(directory) || path.resolve(previousDirectory) === path.resolve(chatArchiveDirectory)) {
      await fs.unlink(previousPath).catch(() => {});
    } else {
      await fs.rm(previousDirectory, { recursive: true, force: true }).catch(() => {});
    }
  }
  return { chatId: record.chatId, filePath, directory, updatedAt };
}

async function listChatArchives() {
  const records = [];
  for (const discoveredFilePath of await listChatArchiveJsonFiles()) {
    try {
      const record = JSON.parse(await fs.readFile(discoveredFilePath, "utf8"));
      if (!validChatId(record.chatId)) continue;
      const filePath = await normalizeChatArchivePath(discoveredFilePath, record);
      const directory = path.dirname(filePath);
      records.push({
        chatId: record.chatId,
        selfName: record.chat?.self?.name || "我方",
        peerName: record.chat?.peer?.name || "对方",
        selfAvatar: await hydrateChatArchiveImage(record.chat?.self?.avatar, directory),
        peerAvatar: await hydrateChatArchiveImage(record.chat?.peer?.avatar, directory),
        startAt: record.chat?.startAt || "",
        durationMinutes: Number(record.chat?.durationMinutes) || 0,
        messageCount: Array.isArray(record.chat?.messages) ? record.chat.messages.length : 0,
        privacyCount: Array.isArray(record.chat?.privacyLayer?.items) ? record.chat.privacyLayer.items.length : 0,
        updatedAt: record.updatedAt || record.createdAt || "",
        filePath,
        directory,
      });
    } catch {
      // Ignore damaged records.
    }
  }
  return records.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
}

async function openChatArchive(chatId, preferredPath = "") {
  const filePath = await findChatArchiveFile(chatId, preferredPath);
  if (!filePath) throw new Error("Chat archive not found");
  const record = JSON.parse(await fs.readFile(filePath, "utf8"));
  return { record: await hydrateChatArchive(record, filePath), filePath, directory: path.dirname(filePath) };
}

async function revealChatArchive(chatId, preferredPath = "") {
  const filePath = await findChatArchiveFile(chatId, preferredPath);
  if (!filePath) throw new Error("Chat archive not found");
  const directory = path.dirname(filePath);
  await execFileAsync("/usr/bin/open", [directory]);
  return { filePath, directory };
}

async function revealExportedFile(filePath) {
  const resolvedPath = path.resolve(String(filePath || ""));
  const stats = await fs.stat(resolvedPath);
  if (!stats.isFile()) throw new Error("Exported image not found");
  await execFileAsync("open", ["-R", resolvedPath]);
  return { filePath: resolvedPath };
}

async function deleteChatArchive(chatId, preferredPath = "") {
  const filePath = await findChatArchiveFile(chatId, preferredPath);
  if (!filePath) throw new Error("Chat archive not found");
  const directory = path.dirname(filePath);
  if (path.resolve(directory) === path.resolve(chatArchiveDirectory)) await fs.rm(filePath, { force: true });
  else await fs.rm(directory, { recursive: true, force: true });
  return { chatId, filePath, directory, deleted: true };
}

async function handleMomentsApi(request, response) {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  applyLocalApiCors(request, response);
  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }
  await ensureCreationSettingsLoaded();
  const captions = currentCaptionStore();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  if (pathname === "/api/morrow/creation/caption-library" || pathname.startsWith("/api/morrow/creation/caption-library/")) {
    if (!captions) return sendJson(response, 409, { error: "请先打开有效的 Library" });
    const id = pathname.slice("/api/morrow/creation/caption-library/".length);
    const categoryId = id.startsWith("categories/") ? id.slice("categories/".length) : "";
    const usageId = id.endsWith("/usage") ? id.slice(0, -"/usage".length) : "";
    if (usageId && !usageId.includes("/") && request.method === "POST") sendJson(response, 200, await captions.recordUsage(usageId, await readJsonRequest(request)));
    else if (id === "categories" && request.method === "POST") sendJson(response, 200, await captions.addCategory(await readJsonRequest(request)));
    else if (categoryId && !categoryId.includes("/") && request.method === "PATCH") sendJson(response, 200, await captions.editCategory(categoryId, await readJsonRequest(request)));
    else if (categoryId && !categoryId.includes("/") && request.method === "DELETE") sendJson(response, 200, await captions.removeCategory(categoryId, await readJsonRequest(request)));
    else if (pathname === "/api/morrow/creation/caption-library" && request.method === "GET") sendJson(response, 200, await captions.list());
    else if (pathname === "/api/morrow/creation/caption-library" && request.method === "POST") sendJson(response, 200, await captions.add(await readJsonRequest(request)));
    else if (id && !id.includes("/") && request.method === "PATCH") sendJson(response, 200, await captions.edit(id, await readJsonRequest(request)));
    else if (id && !id.includes("/") && request.method === "DELETE") sendJson(response, 200, await captions.remove(id, await readJsonRequest(request)));
    else sendJson(response, 405, { error: "文案库请求方式无效" });
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/settings") {
    sendJson(response, 200, { projectDirectory: projectLibraryDirectory, exportDirectory: projectExportDirectory("未命名项目") });
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/projects") {
    const files = await listProjectJsonFiles();
    const categoryStore = await readProjectCategories();
    const categoryNames = new Map(categoryStore.categories.map((category) => [category.id, category.name]));
    // NAS-backed project folders have high per-request latency. Read project
    // summaries concurrently so the list duration is bounded by the slowest
    // project instead of the sum of every project's stat/read pair.
    const projects = (await Promise.all(files.map(async (filePath) => {
      try {
        const project = await readProjectSummary(filePath);
        if (!project.projectId) return null;
        const categoryId = categoryStore.assignments[project.projectId] || "";
        return { ...project, categoryId, categoryName: categoryNames.get(categoryId) || "", pinned: categoryStore.pinnedProjectIds.includes(project.projectId), ...await legacyProjectReadStatus(filePath), filePath };
      } catch {
        // Ignore damaged files so the rest of the library remains usable.
        return null;
      }
    }))).filter(Boolean);
    const orderIndex = new Map(categoryStore.projectOrder.map((projectId, index) => [projectId, index]));
    const pinnedIndex = new Map(categoryStore.pinnedProjectIds.map((projectId, index) => [projectId, index]));
    sendJson(response, 200, projects.sort((a, b) => {
      const aPinned = pinnedIndex.get(a.projectId) ?? Number.MAX_SAFE_INTEGER;
      const bPinned = pinnedIndex.get(b.projectId) ?? Number.MAX_SAFE_INTEGER;
      if (aPinned !== bPinned) return aPinned - bPinned;
      const aIndex = orderIndex.has(a.projectId) ? orderIndex.get(a.projectId) : Number.MAX_SAFE_INTEGER;
      const bIndex = orderIndex.has(b.projectId) ? orderIndex.get(b.projectId) : Number.MAX_SAFE_INTEGER;
      return aIndex !== bIndex ? aIndex - bIndex : String(b.updatedAt).localeCompare(String(a.updatedAt));
    }));
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/project-categories") {
    const store = await readProjectCategories();
    sendJson(response, 200, { categories: store.categories, assignments: store.assignments, projectOrder: store.projectOrder, pinnedProjectIds: store.pinnedProjectIds });
    return;
  }
  if (request.method === "POST" && ["/api/morrow/creation/project-category-create", "/api/morrow/creation/project-categories-create"].includes(pathname)) {
    const { name } = await readJsonRequest(request);
    sendJson(response, 200, await createProjectCategory(name));
    return;
  }
  if (request.method === "POST" && ["/api/morrow/creation/project-category-rename", "/api/morrow/creation/project-categories-rename"].includes(pathname)) {
    const { categoryId, name } = await readJsonRequest(request);
    sendJson(response, 200, await renameProjectCategory(categoryId, name));
    return;
  }
  if (request.method === "POST" && ["/api/morrow/creation/project-category-delete", "/api/morrow/creation/project-categories-delete"].includes(pathname)) {
    const { categoryId } = await readJsonRequest(request);
    sendJson(response, 200, await deleteProjectCategory(categoryId));
    return;
  }
  if (request.method === "POST" && ["/api/morrow/creation/project-category-assign", "/api/morrow/creation/project-categories-assign"].includes(pathname)) {
    const { projectId, categoryId } = await readJsonRequest(request);
    sendJson(response, 200, await assignProjectCategory(projectId, categoryId));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/project-reorder") {
    const { projectId, beforeProjectId, categoryId } = await readJsonRequest(request);
    sendJson(response, 200, await reorderManagedProjects(projectId, beforeProjectId, categoryId));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/project-pin") {
    const { projectId, pinned } = await readJsonRequest(request);
    sendJson(response, 200, await pinManagedProject(projectId, pinned));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/open-project") {
    const { projectId, filePath: preferredPath } = await readJsonRequest(request);
    if (preferredPath) {
      const candidate = path.resolve(preferredPath);
      if (candidate !== projectLibraryDirectory && candidate.startsWith(`${path.resolve(projectLibraryDirectory)}${path.sep}`)) {
        try {
          const loaded = await loadProjectForDesktop(candidate);
          if (loaded.projectId === projectId) {
            sendJson(response, 200, loaded);
            return;
          }
        } catch {
          // Fall through to ID discovery when the preferred path is stale.
        }
      }
    }
    const filePath = await findProjectFile(projectId, preferredPath);
    if (!filePath) return sendJson(response, 404, { error: "Project not found" });
    sendJson(response, 200, await loadProjectForDesktop(filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/duplicate-project") {
    const { projectId, filePath, projectName } = await readJsonRequest(request);
    sendJson(response, 200, await duplicateManagedProject(projectId, filePath, projectName));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/copy-post-to-project") {
    const { sourceProjectId, sourceFilePath, postId, targetProjectId, targetFilePath } = await readJsonRequest(request);
    sendJson(response, 200, await copyPostToManagedProject({ sourceProjectId, sourceFilePath, postId, targetProjectId, targetFilePath }));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/rename-project") {
    const { projectId, filePath, projectName } = await readJsonRequest(request);
    sendJson(response, 200, await renameManagedProject(projectId, filePath, projectName));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/delete-project") {
    const { projectId, filePath } = await readJsonRequest(request);
    sendJson(response, 200, await deleteManagedProject(projectId, filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/open-project-file") {
    const { filePath } = await readJsonRequest(request);
    const resolved = path.resolve(String(filePath || ""));
    if (!isWithinDirectory(resolved, projectLibraryDirectory)) {
      return sendJson(response, 400, { error: "项目文件不在当前 MORROW 朋友圈库内" });
    }
    sendJson(response, 200, await loadProjectForDesktop(resolved));
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/morrow/creation/legacy-project-assets/")) {
    const [, , , , , sessionId, fileName] = pathname.split("/");
    const session = legacyProjectShadowSessions.get(sessionId);
    const safeName = path.basename(String(fileName || ""));
    if (!session || !safeName || safeName !== fileName) {
      return sendJson(response, 404, { error: "兼容项目素材已失效，请重新打开项目" });
    }
    const assetPath = path.join(session.directory, safeName);
    if (!isWithinDirectory(assetPath, session.directory)) return sendJson(response, 400, { error: "Invalid asset path" });
    try {
      const image = await fs.readFile(assetPath);
      response.statusCode = 200;
      response.setHeader("Content-Type", imageMimeType(assetPath));
      response.setHeader("Cache-Control", "private, max-age=3600");
      response.end(image);
    } catch {
      sendJson(response, 404, { error: "兼容项目素材不存在" });
    }
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/morrow/creation/project-assets/")) {
    const [, , , , , sessionId, fileName] = pathname.split("/");
    const session = projectAssetSessions.get(sessionId);
    const safeName = path.basename(String(fileName || ""));
    if (!session || !safeName || safeName !== fileName) {
      return sendJson(response, 404, { error: "项目素材已失效，请重新打开项目" });
    }
    const assetPath = path.join(session.directory, safeName);
    if (!isWithinDirectory(assetPath, session.directory)) return sendJson(response, 400, { error: "Invalid asset path" });
    try {
      const image = await fs.readFile(assetPath);
      response.statusCode = 200;
      response.setHeader("Content-Type", imageMimeType(assetPath));
      response.setHeader("Cache-Control", "private, max-age=3600");
      response.end(image);
    } catch {
      sendJson(response, 404, { error: "项目素材不存在" });
    }
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/morrow/creation/library-assets/")) {
    const [, , , , , sessionId, variant, hash] = pathname.split("/");
    const session = libraryAssetSessions.get(sessionId);
    if (!session || !/^(master|thumbnail|live)$/.test(String(variant || "")) || !/^[a-f0-9]{64}$/.test(String(hash || ""))) {
      return sendJson(response, 404, { error: "Library 图片会话已失效，请重新打开项目" });
    }
    try {
      if (variant === "live") {
        await serveMediaFile(request, response, resolveLibraryAssetPath(session.directory, libraryLiveVideoRef(hash)), "video/mp4");
        return;
      }
      const relativePath = variant === "thumbnail" ? libraryThumbnailRef(hash) : libraryMasterRef(hash);
      const image = await fs.readFile(resolveLibraryAssetPath(session.directory, relativePath));
      response.statusCode = 200;
      response.setHeader("Content-Type", variant === "thumbnail" ? "image/webp" : "image/jpeg");
      response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      response.end(image);
    } catch {
      sendJson(response, 404, { error: "Library 图片不存在" });
    }
    return;
  }
  if (request.method === "POST" && (pathname === "/api/morrow/creation/import-project-images" || pathname === "/api/morrow/creation/import-project-image-data")) {
    const payload = await readJsonRequest(request);
    if (!usesStructuredLibrary()) return sendJson(response, 409, { error: "请先在资源库管理中打开顶层 .library" });
    const fromFiles = pathname.endsWith("import-project-images");
    const candidates = fromFiles ? payload.filePaths : payload.files;
    if (!Array.isArray(candidates) || !candidates.length || candidates.length > 9) throw new Error("每次请选择 1 至 9 张原图");
    const sessionId = registerLibraryAssetSession();
    const images = [];
    for (const candidate of candidates) {
      let sourcePath = "";
      let name;
      let buffer;
      if (fromFiles) {
        sourcePath = path.resolve(String(candidate || ""));
        const stat = await fs.stat(sourcePath).catch(() => null);
        if (!stat?.isFile() || !isImageFile(sourcePath)) throw new Error("选择的文件不是可读取图片");
        buffer = await fs.readFile(sourcePath);
        name = path.basename(sourcePath);
      } else {
        name = path.basename(String(candidate?.name || ""));
        const match = String(candidate?.dataUrl || "").match(/\.(livp|libp)$/i.test(name)
          ? /^data:(?:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+)?;base64,([a-zA-Z0-9+/=\s]+)$/
          : /^data:image\/[a-zA-Z0-9.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/);
        if (!isImageFile(name) || !match) throw new Error("上传内容必须是原始图片文件");
        buffer = Buffer.from(match[1], "base64");
      }
      const eagleProvenance = detectEagleFileProvenance(sourcePath);
      const asset = await storeLibraryImageBuffer({
        libraryDirectory: activeStructuredLibraryDirectory,
        buffer,
        kind: "content",
        // Eagle remains the authoritative local source for a dragged item.
        // Keep its immutable item identity in the project/index and avoid
        // uploading another full original into the NAS Library. Non-Eagle
        // imports retain the historical MORROW archive for offline fallback.
        preserveOriginal: !eagleProvenance,
        originalDescriptor: eagleProvenance ? { storage: "external", ...eagleProvenance } : null,
        provenance: { sourceId: fromFiles ? "morrow.desktop.file-picker.v1" : "morrow.browser.file-import.v1", ...eagleProvenance, sourcePath, sourceName: name, fingerprint: crypto.createHash("sha256").update(buffer).digest("hex") },
      });
      images.push({
        id: crypto.randomUUID(),
        assetId: asset.assetId,
        hash: asset.hash,
        original: asset.original,
        ...(asset.livePhoto ? { mediaType: "live-photo", livePhoto: { ...asset.livePhoto, video: { ...asset.livePhoto.video, src: libraryAssetUrl(sessionId, asset.livePhoto.video.hash, "live") } } } : {}),
        name,
        src: libraryAssetUrl(sessionId, asset.hash, "master"),
        thumbSrc: libraryAssetUrl(sessionId, asset.hash, "thumbnail"),
        thumbVersion: 3,
      });
    }
    sendJson(response, 200, { images });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/reveal-project") {
    const { projectId, filePath: preferredPath } = await readJsonRequest(request);
    const filePath = await findProjectFile(projectId, preferredPath);
    if (!filePath) return sendJson(response, 404, { error: "Project not found" });
    await execFileAsync("/usr/bin/open", ["-R", filePath]);
    sendJson(response, 200, { filePath });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/save-project") {
    const { project, baseProject = null, filePath: preferredPath, expectedHash, confirmRelocate = false } = await readJsonRequest(request);
    try { validateProjectSnapshot(project); } catch (error) { return sendJson(response, 409, { error: error.message, code: "PROJECT_SNAPSHOT_INVALID" }); }
    let existingPath = await findProjectFile(project.projectId, preferredPath);
    const personName = safeProjectName(project.projectName || project.profile?.nickname);
    const projectDirectory = projectDirectoryFor(project);
    const filePath = path.join(projectDirectory, `${personName}-朋友圈搭建方案.json`);
    let saveExpectedHash = String(expectedHash || "");
    let autoRelocated = false;
    if (existingPath && !saveExpectedHash) return sendJson(response, 409, { error: "项目版本信息缺失，请重新打开后保存", code: "PROJECT_REVISION_REQUIRED" });
    if (existingPath && !baseProject) {
      const current = await projectFileFingerprint(existingPath);
      if (current.expectedHash !== saveExpectedHash) return sendJson(response, 409, { error: "项目已被其他操作修改，请重新打开后再保存", code: "PROJECT_REVISION_CONFLICT", currentHash: current.expectedHash });
    }
    if (existingPath && path.resolve(existingPath) !== path.resolve(filePath) && !confirmRelocate) {
      let renamed;
      try {
        renamed = await renameManagedProject(project.projectId, existingPath, personName);
      } catch (error) {
        if (/项目名称已存在/.test(String(error?.message || ""))) {
          return sendJson(response, 409, { error: error.message, code: "PROJECT_RENAME_CONFLICT" });
        }
        throw error;
      }
      existingPath = renamed.filePath;
      saveExpectedHash = (await projectFileFingerprint(existingPath)).expectedHash;
      autoRelocated = true;
    }
    await fs.mkdir(projectDirectory, { recursive: true });
    if (!existingPath && await fs.access(filePath).then(() => true).catch(() => false)) {
      return sendJson(response, 409, { error: "目标项目已存在，拒绝覆盖", code: "PROJECT_OVERWRITE_REQUIRES_CONFIRMATION" });
    }
    if (existingPath && path.resolve(existingPath) !== path.resolve(filePath) && !confirmRelocate) {
      return sendJson(response, 409, { error: "项目路径变化需要显式确认，未删除原文件", code: "PROJECT_RELOCATE_REQUIRES_CONFIRMATION" });
    }
    const result = await enqueueProjectSave(filePath, () => withProjectWriteLock(filePath, async () => {
      let saveInput = projectSnapshotWithoutRuntime(project);
      let merged = false;
      if (existingPath) {
        const current = await projectFileFingerprint(existingPath);
        if (current.expectedHash !== saveExpectedHash) {
          if (!baseProject || baseProject.projectId !== project.projectId) {
            return { conflict: true, currentHash: current.expectedHash };
          }
          const currentProject = await loadProjectForDesktop(existingPath);
          saveInput = mergeConcurrentValue(
            projectSnapshotWithoutRuntime(baseProject),
            projectSnapshotWithoutRuntime(currentProject),
            saveInput,
          );
          merged = true;
        }
      }
      try { validateProjectSnapshot(saveInput); } catch (error) { throw Object.assign(error, { code: "PROJECT_SNAPSHOT_INVALID" }); }
      const { project: canonicalProject } = await persistMomentsProjectAssets(saveInput, {
        libraryDirectory: activeStructuredLibraryDirectory,
        resolveSource: resolveProjectImageSource,
      });
      const savedProject = { ...canonicalProject, exportDirectory: "", updatedAt: new Date().toISOString() };
      await writeJsonAtomic(filePath, savedProject);
      const fingerprint = await projectFileFingerprint(filePath);
      await appendProjectOperation(filePath, {
        operation: "save-project",
        projectId: project.projectId,
        at: savedProject.updatedAt,
        revision: fingerprint.expectedHash,
        merged,
      });
      return { savedProject, fingerprint, merged };
    }));
    if (result?.conflict) return sendJson(response, 409, { error: "项目已被其他操作修改，请重新打开后再保存", code: "PROJECT_REVISION_CONFLICT", currentHash: result.currentHash });
    // Re-read the canonical file before acknowledging success. This catches
    // persistence/asset normalization regressions and gives the renderer the
    // exact snapshot that a subsequent project switch will load.
    const persistedProject = await loadProjectForDesktop(filePath);
    captions?.projectSaved(persistedProject);
    sendJson(response, 200, {
      projectId: project.projectId,
      updatedAt: result.savedProject.updatedAt,
      filePath,
      autoRelocated,
      merged: Boolean(result.merged),
      project: persistedProject,
      saveGuard: { ...result.fingerprint, path: filePath },
    });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/choose-export-directory") {
    const { projectName, currentDirectory } = await readJsonRequest(request);
    sendJson(response, 200, { directory: currentDirectory || projectExportDirectory(projectName) });
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/downloads-directory") {
    sendJson(response, 200, { directory: downloadsDirectory });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/choose-one-time-export-directory") {
    const { currentDirectory } = await readJsonRequest(request);
    sendJson(response, 200, await chooseOneTimeExportDirectory(currentDirectory));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/reveal-exported-file") {
    const { filePath } = await readJsonRequest(request);
    sendJson(response, 200, await revealExportedFile(filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/export-settings") {
    const { projectName, directory } = await readJsonRequest(request);
    sendJson(response, 200, { directory: directory || projectExportDirectory(projectName) });
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/social-library") {
    sendJson(response, 200, await loadSocialLibraryData());
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/social-library-save") {
    const library = await readJsonRequest(request);
    sendJson(response, 200, { saved: await writeSocialLibraryData(library) });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/social-import") {
    const { gender, files } = await readJsonRequest(request);
    sendJson(response, 200, await saveAvatarDataUrls(gender, files));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/xhs-avatar-import") {
    const { items } = await readJsonRequest(request);
    sendJson(response, 200, await importXhsAvatarItems(Array.isArray(items) ? items : []));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/planner-post-folder-open") {
    sendJson(response, 200, await openPlannerPostFolder(await readJsonRequest(request)));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/planner-post-folder-sync") {
    sendJson(response, 200, await syncPlannerPostFolder(await readJsonRequest(request)));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/planner-post-folder-delete") {
    sendJson(response, 200, await deletePlannerPostFolder(await readJsonRequest(request)));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/save-image") {
    const { dataUrl, fileName, options = {} } = await readJsonRequest(request);
    const directory = options.directory || projectExportDirectory(options.projectName);
    await fs.mkdir(directory, { recursive: true });
    const filePath = await nextAvailablePath(directory, path.basename(fileName));
    const match = String(dataUrl || "").match(/^data:image\/(?:jpeg|png);base64,([a-zA-Z0-9+/=\s]+)$/);
    if (!match) throw new Error("只允许保存 MORROW 生成的 JPEG 或 PNG 图片");
    await fs.writeFile(filePath, Buffer.from(match[1], "base64"));
    sendJson(response, 200, { filePath });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/thumbnail") {
    const { dataUrl, maxEdge } = await readJsonRequest(request);
    sendJson(response, 200, { dataUrl: await createHostThumbnailDataUrl(dataUrl, maxEdge) });
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/chat-archives") {
    sendJson(response, 200, await listChatArchives());
    return;
  }
  if (request.method === "GET" && pathname === "/api/morrow/creation/chat-archive-settings") {
    sendJson(response, 200, { directory: await ensureChatArchiveDirectory() });
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/chat-archive-save") {
    const { record, filePath } = await readJsonRequest(request);
    sendJson(response, 200, await saveChatArchive(record, filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/chat-archive-open") {
    const { chatId, filePath } = await readJsonRequest(request);
    sendJson(response, 200, await openChatArchive(chatId, filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/chat-archive-reveal") {
    const { chatId, filePath } = await readJsonRequest(request);
    sendJson(response, 200, await revealChatArchive(chatId, filePath));
    return;
  }
  if (request.method === "POST" && pathname === "/api/morrow/creation/chat-archive-delete") {
    const { chatId, filePath } = await readJsonRequest(request);
    sendJson(response, 200, await deleteChatArchive(chatId, filePath));
    return;
  }
  sendJson(response, 404, { error: "Not found" });
}

async function readMacSystemStatus() {
  let battery = null;
  let charging = false;
  let lowPowerMode = false;
  let wifiConnected = false;
  let signalBars = 0;
  try {
    const { stdout } = await execFileAsync("/usr/bin/pmset", ["-g", "batt"]);
    battery = Number(stdout.match(/(\d+)%/)?.[1] ?? NaN);
    if (Number.isNaN(battery)) battery = null;
    charging = /\b(charging|charged|finishing charge)\b/i.test(stdout) && !/\bdischarging\b/i.test(stdout);
    const source = stdout.match(/Now drawing from '([^']+)'/)?.[1] || "Battery Power";
    const { stdout: settings } = await execFileAsync("/usr/bin/pmset", ["-g", "custom"]);
    const escapedSource = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const section = settings.match(new RegExp(`${escapedSource}:([\\s\\S]*?)(?=\\n\\S|$)`))?.[1] || "";
    lowPowerMode = /lowpowermode\s+1/.test(section);
  } catch {
    battery = null;
  }
  if (battery == null) battery = stableDesktopBatteryFallback();
  try {
    const { stdout } = await execFileAsync("/usr/sbin/system_profiler", ["SPAirPortDataType", "-json"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    const report = JSON.parse(stdout);
    const interfaces = report.SPAirPortDataType?.flatMap((item) => item.spairport_airport_interfaces || []) || [];
    const active = interfaces.find((item) => item.spairport_status_information === "spairport_status_connected");
    wifiConnected = Boolean(active);
    const rssi = Number(active?.spairport_current_network_information?.spairport_signal_noise?.match(/-?\d+/)?.[0]);
    signalBars = !wifiConnected || Number.isNaN(rssi) ? 0 : rssi >= -60 ? 4 : rssi >= -67 ? 3 : rssi >= -75 ? 2 : 1;
  } catch {
    wifiConnected = false;
    signalBars = 0;
  }
  return { battery, charging, lowPowerMode, online: wifiConnected, wifiConnected, signalBars };
}

export function createCreationApiMiddleware() {
  return async function creationApiMiddleware(request, response, next) {
    try {
      const pathname = new URL(request.url, "http://127.0.0.1").pathname;
      if (pathname === "/api/morrow/creation/system-status") {
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify(process.platform === "darwin" ? await readMacSystemStatus() : { battery: null, charging: false, lowPowerMode: false, online: true, wifiConnected: true, signalBars: 3 }));
        return;
      }
      if (pathname.startsWith("/api/morrow/creation/")) {
        await handleMomentsApi(request, response);
        return;
      }
      next();
    } catch (error) {
      sendJson(response, Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500, { error: error.message || "MORROW 创作服务失败" });
    }
  };
}

export async function warmCreationHost() {
  await ensureCreationSettingsLoaded();
  await Promise.all([
    fs.mkdir(projectLibraryDirectory, { recursive: true }),
    fs.mkdir(chatArchiveDirectory, { recursive: true }),
  ]);
  return { projectLibraryDirectory, chatArchiveDirectory };
}

export async function getCreationHostPaths() {
  return warmCreationHost();
}

export async function openCreationProjectFile(filePath) {
  await ensureCreationSettingsLoaded();
  const resolved = path.resolve(String(filePath || ""));
  if (!isWithinDirectory(resolved, projectLibraryDirectory)) throw new Error("项目文件不在当前 MORROW 朋友圈库内");
  return loadProjectForDesktop(resolved);
}

export async function duplicateCreationProject({ projectId, filePath = "", projectName } = {}) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return duplicateManagedProject(projectId, filePath, projectName);
}

export async function copyCreationPostToProject({ sourceProjectId, sourceFilePath = "", postId, targetProjectId, targetFilePath = "" } = {}) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return copyPostToManagedProject({ sourceProjectId, sourceFilePath, postId, targetProjectId, targetFilePath });
}

export async function listCreationProjectCategories() {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  const store = await readProjectCategories();
  return { categories: store.categories, assignments: store.assignments, projectOrder: store.projectOrder, pinnedProjectIds: store.pinnedProjectIds };
}

export async function createCreationProjectCategory(name) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return createProjectCategory(name);
}

export async function renameCreationProjectCategory(categoryId, name) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return renameProjectCategory(categoryId, name);
}

export async function deleteCreationProjectCategory(categoryId) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return deleteProjectCategory(categoryId);
}

export async function assignCreationProjectCategory(projectId, categoryId = "") {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return assignProjectCategory(projectId, categoryId);
}

export async function reorderCreationProjects(projectId, beforeProjectId = "", categoryId = "") {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return reorderManagedProjects(projectId, beforeProjectId, categoryId);
}

export async function pinCreationProject(projectId, pinned = true) {
  await ensureCreationSettingsLoaded();
  await fs.mkdir(projectLibraryDirectory, { recursive: true });
  return pinManagedProject(projectId, pinned);
}

export async function importCreationPeopleAvatarPaths(gender, sourcePaths = []) {
  await ensureCreationSettingsLoaded();
  if (!peopleAvatarDirectories[gender]) throw new Error("Invalid gender");
  const targetDirectory = peopleAvatarDirectory(gender);
  await fs.mkdir(targetDirectory, { recursive: true });
  for (const sourcePath of sourcePaths.filter(Boolean)) {
    if (!isImageFile(sourcePath)) continue;
    const targetPath = await nextAvailablePath(targetDirectory, path.basename(sourcePath));
    if (/\.(livp|libp)$/i.test(sourcePath)) {
      const buffer = await fs.readFile(sourcePath);
      await renderLibraryImagePreview(buffer, "avatar");
      await fs.writeFile(targetPath, buffer, { flag: "wx" });
      continue;
    }
    try {
      await fs.rename(sourcePath, targetPath);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      await fs.copyFile(sourcePath, targetPath);
      await fs.unlink(sourcePath);
    }
  }
  return loadSocialLibraryData();
}
