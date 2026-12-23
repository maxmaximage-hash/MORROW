import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { purgeExpiredAssetRecords } from "../modules/private-domain/asset-trash.js";
import { createLicenseService } from "../modules/private-domain/license/server.mjs";
import {
  watermarkSchema,
  normalizeMorrowExportOptions,
  prepareMorrowPublishedImage,
  renderMorrowThumbnail,
  renderMorrowWatermarkPreviewPayload,
  renderMorrowWatermarkVectorPreviewPayload,
} from "../modules/private-domain/watermark/host.server.mjs";
import {
  preparePublishMaterialsDirectory,
  scheduleDetachedTask,
} from "./publish-materials-transaction.mjs";
import { stableDesktopBatteryFallback } from "./system-status.mjs";
import {
  libraryMasterRef,
  libraryThumbnailRef,
  libraryLiveVideoRef,
  detectEagleFileProvenance,
  fingerprintLibraryFile,
  renderLibraryImagePreview,
  resolveLibraryAssetPath,
  storeLibraryImageBuffer,
} from "../modules/shared/media/library-image-store.mjs";
import { watermarkStagedPhoto } from "./live-photo-watermark.mjs";
import { writeIphoneLivePackage } from "./iphone-live-package.mjs";
import { prepareIphoneBatch, validateIphoneBatch } from "./iphone-share.mjs";
import { serveMediaFile } from "../modules/shared/media/serve-media.mjs";
import { isPublishLivePhoto } from "../modules/shared/media/live-photo-client.mjs";
import { creationLibraryAssetHash } from "../modules/shared/media/creation-asset-transfer.mjs";
import { normalizeMediaAnnotationMap, pruneMediaAnnotationMap, stableMediaIdentity } from "../modules/shared/media-annotation/index.mjs";
import { mergeConcurrentValue } from "../modules/shared/persistence/concurrent-merge.mjs";
import mediaAnnotationNode from "../modules/shared/media-annotation/quad-node.cjs";
const { renderMediaAnnotationBuffer } = mediaAnnotationNode;
import {
  finderSidebarArguments,
  isPinnedSidebarMarker,
  PUBLISH_FOLDER_NAME,
} from "./finder-sidebar-contract.mjs";

const execFileAsync = promisify(execFile);
const applicationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const morrowDataRoot = path.resolve(process.env.MORROW_DATA_ROOT || path.join(process.env.HOME || "/Users/max", "引力环球", "软件开发中台", "MORROW", "data"));
const settingsFile = path.join(morrowDataRoot, ".morrow-settings.json");
const imagePickerSettingsFile = path.join(morrowDataRoot, ".image-picker.json");
const localPublishMaterialsDirectory = path.join(morrowDataRoot, PUBLISH_FOLDER_NAME);
const publishMaterialsSidebarMarker = path.join(morrowDataRoot, ".publish-folder-finder-sidebar.json");
const morrowLicenseService = createLicenseService({ dataRoot: morrowDataRoot });

// HTTP and native desktop operations share the same authoritative checker.
export async function requireValidMorrowLicense(service = morrowLicenseService) {
  const license = await service.check();
  if (!license.valid) {
    const error = new Error(license.message || "MORROW 授权已失效");
    error.code = "MORROW_LICENSE_INVALID";
    error.status = 423;
    error.license = license;
    throw error;
  }
  return license;
}
const nativePickerSource = path.join(applicationRoot, "native", "morrow-image-picker.swift");
const packagedNativePickerBinary = path.join(applicationRoot, "native", "bin", "morrow-image-picker");
const nativeFinderSidebarSource = path.join(applicationRoot, "native", "morrow-finder-sidebar.m");
const packagedNativeFinderSidebarBinary = path.join(applicationRoot, "native", "bin", "morrow-finder-sidebar");
const nativeRuntimeDirectory = path.join(morrowDataRoot, ".runtime");
const nativePickerBinary = path.join(nativeRuntimeDirectory, "morrow-image-picker");
const nativeFinderSidebarBinary = path.join(nativeRuntimeDirectory, "morrow-finder-sidebar");
const imageExtensions = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic", ".heif", ".livp", ".libp"]);
const videoExtensions = new Set([".mp4", ".mov", ".m4v", ".webm", ".ogv"]);
const watermarkImageExtensions = new Set([".jpg", ".jpeg", ".png", ".webp", ".svg"]);
const rootAssetFields = ["contentType", "text", "images", "location", "visibility", "tags", "mediaAnnotations", "assetModel", "imageSetId", "adStatus", "copyVariants"];
const validSlotIds = new Set(["afternoon", "evening", "late"]);
const imageBrowserItemLimit = 500;
const imageBrowserComputerRoot = "__MORROW_COMPUTER__";
const automaticBackupIntervalMs = 15 * 60 * 1000;
const mediaRetentionMs = 30 * 24 * 60 * 60 * 1000;
let activeLibraryDirectory = "";
let activeLibraryLoaded = false;
let activeLibrarySessionId = crypto.randomUUID();
let activeLibraryIdentity = { libraryId: "", createdAt: "", inode: 0, revision: 0 };
let librarySaveQueue = Promise.resolve();
let nativePickerBuildPromise = null;
let nativeFinderSidebarBuildPromise = null;
let systemFontCatalogPromise = null;
const lastAutomaticBackupAt = new Map();
const thumbnailBuilds = new Map();

function normalizeSlotId(slotId) {
  if (slotId === "dawn") return "late";
  return validSlotIds.has(slotId) ? slotId : "afternoon";
}

function libraryPath(...parts) {
  // .library is the canonical portable container.  Keep the legacy names only
  // as an on-disk compatibility layer for existing .morrow libraries.
  const aliases = isStructuredLibrary(activeLibraryDirectory) ? {
    originals: ["assets", "sha256"],
    thumbnails: ["derivatives", "thumbnails"],
    "publish-history": ["records", "publish-history"],
    "publish-staging": [".runtime", "publish-staging"],
    "watermark-assets": ["assets", "watermarks"],
  } : {};
  const [first, ...rest] = parts;
  return path.join(activeLibraryDirectory, ...(aliases[first] || [first]), ...rest);
}

function libraryPathFor(directory, ...parts) {
  const aliases = (isStructuredLibrary(directory) || String(directory).endsWith(".library.tmp")) ? {
    originals: ["assets", "sha256"],
    thumbnails: ["derivatives", "thumbnails"],
    "publish-history": ["records", "publish-history"],
    "publish-staging": [".runtime", "publish-staging"],
    "watermark-assets": ["assets", "watermarks"],
  } : {};
  const [first, ...rest] = parts;
  return path.join(directory, ...(aliases[first] || [first]), ...rest);
}

function librarySuffix(directory) {
  return String(directory || "").endsWith(".library") ? ".library" : ".morrow";
}

function libraryNameFromDirectory(directory) {
  return path.basename(directory, librarySuffix(directory));
}

function isStructuredLibrary(directory) {
  return librarySuffix(directory) === ".library";
}

function publishMaterialsDirectory() {
  // This is an ephemeral Finder handoff, not Library data. Keep it on the
  // local SSD so NAS locks and latency cannot block the publish workflow.
  return localPublishMaterialsDirectory;
}

function legacyNasPublishMaterialsDirectories() {
  if (!isStructuredLibrary(activeLibraryDirectory)) return [];
  return [
    libraryPath("exports", PUBLISH_FOLDER_NAME),
    libraryPath("exports", "publish-materials"),
  ];
}

function validateLibraryDirectory(directory) {
  if (!String(directory || "").trim()) throw new Error("请先选择一个 MORROW Library");
  const resolved = path.resolve(directory);
  if (!resolved.endsWith(".library") && !resolved.endsWith(".morrow")) {
    throw new Error("请选择 MORROW Library（.library 或兼容的旧版 .morrow）");
  }
  return resolved;
}

async function inspectLibraryDirectory(directory) {
  const resolved = validateLibraryDirectory(directory);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat?.isDirectory()) return null;
  let manifest = {};
  try { manifest = JSON.parse(await fs.readFile(path.join(resolved, "manifest.json"), "utf8")); } catch { manifest = {}; }
  const record = await fs.stat(path.join(resolved, "records", "library.json")).catch(() => null);
  return {
    directory: resolved,
    inode: Number(stat.ino || 0),
    manifest,
    libraryId: String(manifest.libraryId || ""),
    createdAt: String(manifest.createdAt || ""),
    hasRecord: Boolean(record?.isFile()),
  };
}

async function siblingLibraryCandidates(directory) {
  const parents = [...new Set([morrowDataRoot, path.dirname(directory)].map((value) => path.resolve(value)))];
  const candidates = [];
  for (const parent of parents) {
    const entries = await fs.readdir(parent, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.endsWith(".library")) continue;
      const inspected = await inspectLibraryDirectory(path.join(parent, entry.name));
      if (inspected) candidates.push(inspected);
    }
  }
  return [...new Map(candidates.map((candidate) => [candidate.directory, candidate])).values()];
}

async function writeActiveLibrarySettings(directory = activeLibraryDirectory, identity = activeLibraryIdentity) {
  await fs.mkdir(morrowDataRoot, { recursive: true });
  // Creation Host reads this pointer independently while saves are running.
  // Replace it atomically so readers never observe a truncated JSON file.
  await writeJsonAtomic(settingsFile, {
    activeLibrary: directory,
    activeLibraryId: identity.libraryId,
    activeLibraryCreatedAt: identity.createdAt,
    activeLibraryInode: identity.inode,
    activeLibraryRevision: identity.revision,
    updatedAt: new Date().toISOString(),
  });
}

async function ensureLibraryIdentity(directory, name = "") {
  const resolved = validateLibraryDirectory(directory);
  let manifest = {};
  try {
    manifest = JSON.parse(await fs.readFile(path.join(resolved, "manifest.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("无法读取资源库标识文件 manifest.json，请检查文件和访问权限。");
  }
  const normalizedManifest = {
    ...manifest,
    format: "morrow-library",
    schemaVersion: Math.max(isStructuredLibrary(resolved) ? 5 : 4, Number(manifest.schemaVersion || 1)),
    libraryId: manifest.libraryId || crypto.randomUUID(),
    name: name || libraryNameFromDirectory(resolved),
    createdAt: manifest.createdAt || new Date().toISOString(),
    application: "MORROW",
    revision: Math.max(0, Number(manifest.revision || 0)),
  };
  if (JSON.stringify(normalizedManifest) !== JSON.stringify(manifest)) {
    await writeJsonAtomic(path.join(resolved, "manifest.json"), normalizedManifest);
  }
  const stat = await fs.stat(resolved);
  return { libraryId: normalizedManifest.libraryId, createdAt: normalizedManifest.createdAt, inode: Number(stat.ino || 0), revision: normalizedManifest.revision };
}

async function recoverConfiguredLibrary(settings, configured) {
  const inspected = await inspectLibraryDirectory(configured);
  const configuredId = String(settings.activeLibraryId || "");
  if (inspected && ((configuredId && inspected.libraryId === configuredId) || (!configuredId && inspected.hasRecord))) return inspected;
  const candidates = await siblingLibraryCandidates(configured);
  let recovered = null;
  if (configuredId) recovered = candidates.find((candidate) => candidate.libraryId === configuredId) || null;
  if (!recovered && settings.activeLibraryCreatedAt) {
    recovered = candidates.find((candidate) => candidate.createdAt === settings.activeLibraryCreatedAt && candidate.hasRecord) || null;
  }
  if (!recovered && !configuredId) {
    const expectedName = libraryNameFromDirectory(configured);
    const matching = candidates.filter((candidate) => candidate.hasRecord && candidate.manifest.name === expectedName);
    if (matching.length === 1) recovered = matching[0];
  }
  return recovered;
}

async function configuredLibrary() {
  const settings = await fs.readFile(settingsFile, "utf8").then(JSON.parse).catch(() => null);
  if (!settings?.activeLibrary) throw new Error("请选择已有资源库或新建资源库。");
  const configured = validateLibraryDirectory(settings.activeLibrary);
  const recovered = await recoverConfiguredLibrary(settings, configured);
  if (!recovered) throw new Error("找不到上次使用的资源库，请连接磁盘或网络后点击“打开”，也可以从访达重新选择。");
  return recovered;
}

async function commitLibrary(directory, identity, newSession = false) {
  // Creation Studio follows this settings file. Do not point it at a candidate
  // until the contents have been read and the settings update has succeeded.
  await writeActiveLibrarySettings(directory, identity);
  activeLibraryDirectory = directory;
  activeLibraryIdentity = identity;
  if (newSession) activeLibrarySessionId = crypto.randomUUID();
  activeLibraryLoaded = true;
  return directory;
}

async function loadActiveLibraryDirectory() {
  if (activeLibraryLoaded) return activeLibraryDirectory;
  await readCurrentLibrary();
  return activeLibraryDirectory;
}

async function resolveActiveLibraryRename() {
  await loadActiveLibraryDirectory();
  const session = activeLibrarySessionId;
  const current = await inspectLibraryDirectory(activeLibraryDirectory);
  if (session !== activeLibrarySessionId) throw new Error("资源库已切换，请重试。");
  if (current && current.libraryId === activeLibraryIdentity.libraryId) {
    activeLibraryIdentity = { libraryId: current.libraryId, createdAt: current.createdAt, inode: current.inode, revision: Number(current.manifest?.revision || 0) };
    return activeLibraryDirectory;
  }
  const candidates = await siblingLibraryCandidates(activeLibraryDirectory);
  const renamed = candidates.find((candidate) => candidate.libraryId && candidate.libraryId === activeLibraryIdentity.libraryId)
    || candidates.find((candidate) => activeLibraryIdentity.inode && candidate.inode === activeLibraryIdentity.inode)
    || null;
  if (!renamed) throw new Error("暂时无法访问资源库，请检查磁盘或网络连接，或从访达重新选择。");
  const identity = await ensureLibraryIdentity(renamed.directory);
  if (session !== activeLibrarySessionId) throw new Error("资源库已切换，请重试。");
  return commitLibrary(renamed.directory, identity);
}

function activeLibraryResponse(state) {
  return { directory: activeLibraryDirectory, sessionId: activeLibrarySessionId, revision: activeLibraryIdentity.revision, state };
}

async function ensureLibrary(options = {}) {
  await resolveActiveLibraryRename();
  await Promise.all([
    fs.mkdir(libraryPath("records"), { recursive: true }),
    fs.mkdir(libraryPath("originals"), { recursive: true }),
    fs.mkdir(libraryPath("thumbnails"), { recursive: true }),
    fs.mkdir(libraryPath("publish-history"), { recursive: true }),
    fs.mkdir(libraryPath("publish-staging"), { recursive: true }),
    fs.mkdir(libraryPath("watermark-assets"), { recursive: true }),
    fs.mkdir(libraryPath("backups"), { recursive: true }),
    ...(isStructuredLibrary(activeLibraryDirectory) ? [
      fs.mkdir(libraryPath("records", "creation", "moments"), { recursive: true }),
      fs.mkdir(libraryPath("records", "creation", "chats"), { recursive: true }),
      fs.mkdir(libraryPath("records", "revisions"), { recursive: true }),
      fs.mkdir(libraryPath("derivatives", "preview-cache"), { recursive: true }),
      fs.mkdir(libraryPath("exports", "phone-screenshots"), { recursive: true }),
      fs.mkdir(libraryPath("external-sources"), { recursive: true }),
      fs.mkdir(libraryPath("locks"), { recursive: true }),
    ] : []),
    fs.mkdir(publishMaterialsDirectory(), { recursive: true }),
  ]);
  activeLibraryIdentity = await ensureLibraryIdentity(activeLibraryDirectory, options.name);
  await writeActiveLibrarySettings();
  return activeLibraryDirectory;
}

async function initializeLibraryDirectory(directory, name) {
  const resolved = path.resolve(directory);
  if (!resolved.endsWith(".library") && !resolved.endsWith(".library.tmp")) throw new Error("创建临时 Library 目录无效");
  await fs.mkdir(resolved, { recursive: false });
  try {
    const directories = [
      ["records"],
      ["originals"],
      ["thumbnails"],
      ["publish-history"],
      ["publish-staging"],
      ["watermark-assets"],
      ["backups"],
      ["records", "creation", "moments"],
      ["records", "creation", "chats"],
      ["records", "revisions"],
      ["derivatives", "preview-cache"],
      ["exports", "phone-screenshots"],
      ["exports", PUBLISH_FOLDER_NAME],
      ["external-sources"],
      ["locks"],
    ];
    await Promise.all(directories.map((parts) => fs.mkdir(libraryPathFor(resolved, ...parts), { recursive: true })));
    const createdAt = new Date().toISOString();
    const manifest = {
      format: "morrow-library",
      schemaVersion: 5,
      libraryId: crypto.randomUUID(),
      name,
      createdAt,
      application: "MORROW",
      revision: 0,
    };
    await fs.writeFile(path.join(resolved, "manifest.json"), JSON.stringify(manifest, null, 2), { encoding: "utf8", flag: "wx" });
    const initialState = {
      profile: {},
      theme: "light",
      watermark: {},
      planner: { posts: [], assets: [], tags: [], templates: [], publishEvents: [] },
      savedAt: createdAt,
    };
    await Promise.all([
      fs.writeFile(libraryPathFor(resolved, "records", "library.json"), JSON.stringify(initialState, null, 2), { encoding: "utf8", flag: "wx" }),
      fs.writeFile(libraryPathFor(resolved, "publish-history", "events.json"), "[]\n", { encoding: "utf8", flag: "wx" }),
    ]);
    await fs.mkdir(publishMaterialsDirectory(), { recursive: true });
    return manifest;
  } catch (error) {
    await fs.rm(resolved, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function ensurePublishCollectionContext() {
  // Publishing reads original assets from the active Library, but its staging
  // and Finder handoff are local runtime data. Do not revalidate or create the
  // full NAS Library tree for every collection request.
  if (!activeLibraryLoaded) await loadActiveLibraryDirectory();
  await fs.mkdir(publishMaterialsDirectory(), { recursive: true });
  return activeLibraryDirectory;
}

function sendJson(response, statusCode, value) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(value));
}

async function readJsonRequest(request) {
  const chunks = [];
  let size = 0;
  const configuredLimit = Number(process.env.MORROW_MAX_JSON_REQUEST_BYTES);
  const requestLimit = Number.isFinite(configuredLimit) && configuredLimit > 0
    ? configuredLimit
    // Normal saves send only the current state. Legacy inline images are
    // normalized when a Library is opened, so conflict retries stay within
    // this bounded request limit as well.
    : 120 * 1024 * 1024;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > requestLimit) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function safeName(value, fallback = "未命名") {
  return String(value || fallback).replace(/[\\/:*?"<>|]/g, "-").trim() || fallback;
}

function extensionFromMime(mime = "") {
  if (/png/i.test(mime)) return ".png";
  if (/webp/i.test(mime)) return ".webp";
  if (/gif/i.test(mime)) return ".gif";
  if (/hei[cf]/i.test(mime)) return ".heic";
  return ".jpg";
}

function extensionFromSource(value = "") {
  const extension = path.extname(String(value).split(/[?#]/, 1)[0]).toLowerCase();
  return imageExtensions.has(extension) ? extension : ".jpg";
}

function extensionFromMediaSource(value = "") {
  const extension = path.extname(String(value).split(/[?#]/, 1)[0]).toLowerCase();
  return videoExtensions.has(extension) ? extension : extensionFromSource(value);
}

function imageContentType(filePath = "") {
  switch (path.extname(filePath).toLowerCase()) {
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".avif": return "image/avif";
    case ".heic": return "image/heic";
    case ".heif": return "image/heif";
    case ".svg": return "image/svg+xml";
    default: return "image/jpeg";
  }
}

function videoContentType(filePath = "") {
  switch (path.extname(filePath).toLowerCase()) {
    case ".mov": return "video/quicktime";
    case ".webm": return "video/webm";
    case ".ogv": return "video/ogg";
    default: return "video/mp4";
  }
}

function canonicalMediaHash(fileName = "") {
  return path.basename(String(fileName || "")).match(/^([a-f0-9]{64})\.jpg$/)?.[1] || "";
}

async function mediaOriginalPath(fileName, directory = activeLibraryDirectory) {
  const safeFileName = path.basename(fileName);
  const hash = canonicalMediaHash(safeFileName);
  if (hash && isStructuredLibrary(directory)) {
    const canonical = resolveLibraryAssetPath(directory, libraryMasterRef(hash));
    if (await fs.stat(canonical).then((stat) => stat.isFile()).catch(() => false)) return canonical;
  }
  return libraryPathFor(directory, "originals", safeFileName);
}

async function mediaLibraryDirectory() {
  if (activeLibraryDirectory) return activeLibraryDirectory;
  const settings = await fs.readFile(settingsFile, "utf8").then(JSON.parse).catch(() => null);
  if (!settings?.activeLibrary) throw new Error("请先打开 MORROW 资源库");
  const configured = validateLibraryDirectory(settings.activeLibrary);
  const recovered = await recoverConfiguredLibrary(settings, configured);
  if (!recovered) throw new Error("当前 Library 已被移动，请重新打开资源库");
  return recovered.directory;
}

async function existingMediaFile(candidate, directory = "") {
  let resolved;
  try {
    resolved = await fs.realpath(candidate);
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || !imageExtensions.has(path.extname(resolved).toLowerCase())) throw new Error("invalid-media");
  } catch {
    throw new Error("图片原文件不存在、已被移动或格式不受支持");
  }
  if (directory) {
    const root = await fs.realpath(directory);
    if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error("图片文件不在当前 MORROW Library 内");
  }
  return resolved;
}

// Resolve existing media only. Revealing a file never imports or generates it.
export async function resolveMorrowMediaFile(source) {
  if (typeof source !== "string" || !source.trim()) throw new Error("图片来源为空，无法在访达中显示");
  const value = source.trim();
  if (value.startsWith("file:")) {
    let filePath;
    try { filePath = fileURLToPath(value); } catch { throw new Error("图片本地文件地址无效"); }
    return existingMediaFile(filePath);
  }
  const portableHash = creationLibraryAssetHash(value);
  let pathname = value;
  if (/^https?:/i.test(value)) {
    let url;
    try { url = new URL(value); } catch { throw new Error("图片地址无效"); }
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      throw new Error("这张图片没有可定位的本地文件，请先导入 MORROW 资源库");
    }
    pathname = url.pathname;
  } else if (value.startsWith("/api/")) {
    pathname = value.split(/[?#]/, 1)[0];
  }
  const managed = pathname.match(/^\/api\/morrow\/(?:media|thumbnail)\/([^/]+)$/);
  const creation = pathname.match(/^\/api\/morrow\/creation\/library-assets\/[a-f0-9]{32}\/(?:master|thumbnail)\/([a-f0-9]{64})$/);
  if (portableHash || managed || creation) {
    const directory = await mediaLibraryDirectory();
    let filePath;
    if (creation) {
      const { resolveCreationLibraryMediaFile } = await import("../modules/creation-studio/host/creation-host.mjs");
      filePath = await resolveCreationLibraryMediaFile(pathname);
    } else if (portableHash) {
      if (!isStructuredLibrary(directory)) throw new Error("当前 Library 不支持这张模拟器图片");
      filePath = resolveLibraryAssetPath(directory, libraryMasterRef(portableHash));
    } else {
      let fileName;
      try { fileName = decodeURIComponent(managed[1]); } catch { throw new Error("图片文件地址无效"); }
      if (!fileName || path.basename(fileName) !== fileName || /[\\\0]/.test(fileName)) throw new Error("图片文件地址无效");
      filePath = await mediaOriginalPath(fileName, directory);
    }
    return existingMediaFile(filePath, directory);
  }
  if (value.startsWith("/api/") || /^https?:/i.test(value)) throw new Error("这张图片没有可定位的 MORROW 本地文件");
  if (path.isAbsolute(value)) return existingMediaFile(value);
  throw new Error("这张图片没有可定位的本地文件，请先导入 MORROW 资源库");
}

async function mediaThumbnailPath(fileName) {
  const safeFileName = path.basename(fileName);
  const hash = canonicalMediaHash(safeFileName);
  if (hash && isStructuredLibrary(activeLibraryDirectory)) {
    const canonical = resolveLibraryAssetPath(activeLibraryDirectory, libraryThumbnailRef(hash));
    if (await fs.stat(canonical).then((stat) => stat.isFile()).catch(() => false)) return canonical;
  }
  return libraryPath("thumbnails", `${safeFileName}.webp`);
}

async function ensureMediaThumbnail(fileName) {
  const safeFileName = path.basename(fileName);
  const thumbnailPath = await mediaThumbnailPath(safeFileName);
  try {
    const stat = await fs.stat(thumbnailPath);
    if (stat.isFile() && stat.size > 0) return thumbnailPath;
  } catch {
    // Build the thumbnail below.
  }
  const buildKey = `${activeLibraryDirectory}:${safeFileName}`;
  if (!thumbnailBuilds.has(buildKey)) {
    const build = (async () => {
      const sourcePath = await mediaOriginalPath(safeFileName);
      const temporaryPath = `${thumbnailPath}.next-${process.pid}-${crypto.randomUUID()}`;
      await renderMorrowThumbnail(sourcePath, temporaryPath);
      await fs.rename(temporaryPath, thumbnailPath);
      return thumbnailPath;
    })().finally(() => thumbnailBuilds.delete(buildKey));
    thumbnailBuilds.set(buildKey, build);
  }
  return thumbnailBuilds.get(buildKey);
}

async function localImagePath(source = "") {
  const value = String(source || "").trim();
  const candidates = [];
  if (value.startsWith("file://")) {
    try { candidates.push(decodeURIComponent(new URL(value).pathname)); } catch { return ""; }
  } else if (path.isAbsolute(value)) {
    candidates.push(value);
  }
  let pathname = "";
  try { pathname = decodeURIComponent(new URL(value, "http://127.0.0.1").pathname).replace(/^\/+/, ""); } catch { pathname = value.replace(/^\/+/, ""); }
  if (pathname) candidates.push(path.resolve(applicationRoot, "public", pathname), path.resolve(applicationRoot, "dist", pathname));
  for (const candidate of [...new Set(candidates)]) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile() && imageExtensions.has(path.extname(candidate).toLowerCase())) return candidate;
    } catch {
      // Try the next local candidate.
    }
  }
  return "";
}

async function readImageSource(source = "") {
  const value = String(typeof source === "object" ? source?.src || source?.thumbSrc || "" : source || "").trim();
  const creationLibraryHash = creationLibraryAssetHash(value) || value.match(/^\/api\/morrow\/creation\/library-assets\/[a-f0-9]{32}\/(?:master|thumbnail)\/([a-f0-9]{64})$/)?.[1];
  if (creationLibraryHash) {
    if (!isStructuredLibrary(activeLibraryDirectory)) throw new Error("当前 Library 不支持模拟器图片交接");
    const filePath = resolveLibraryAssetPath(activeLibraryDirectory, libraryMasterRef(creationLibraryHash));
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) throw new Error("模拟器图片在当前 Library 中不存在");
    return { filePath, extension: ".jpg", storedFile: `${creationLibraryHash}.jpg` };
  }
  const watermarkFile = value.match(/^\/api\/morrow\/watermark-media\/([^/?#]+)$/)?.[1];
  if (watermarkFile) {
    const filePath = libraryPath("watermark-assets", path.basename(watermarkFile));
    return { filePath, extension: path.extname(watermarkFile).toLowerCase(), storedFile: watermarkFile };
  }
  const storedFile = value.match(/^\/api\/morrow\/media\/([^/?#]+)$/)?.[1];
  if (storedFile) {
    const filePath = await mediaOriginalPath(storedFile);
    return { filePath, extension: extensionFromSource(storedFile), storedFile };
  }
  const dataMatch = value.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataMatch) return { buffer: Buffer.from(dataMatch[2], "base64"), extension: extensionFromMime(dataMatch[1]) };
  const filePath = await localImagePath(value);
  if (filePath) return { filePath, extension: extensionFromSource(filePath) };
  if (/^https?:\/\//i.test(value)) {
    const response = await fetch(value);
    if (!response.ok) throw new Error(`图片下载失败：${response.status}`);
    return { buffer: Buffer.from(await response.arrayBuffer()), extension: extensionFromMime(response.headers.get("content-type") || "") || extensionFromSource(value) };
  }
  throw new Error("存在无法读取的图片，请重新添加后再保存");
}

async function imageSourceBuffer(source) {
  return source.buffer || fs.readFile(source.filePath);
}

async function imageSourceByteLength(source) {
  if (source.buffer) return source.buffer.length;
  const stat = await fs.stat(source.filePath);
  return stat.size;
}

async function readVideoSource(source = "") {
  const value = String(source || "").trim();
  const storedFile = value.match(/^\/api\/morrow\/video\/([^/?#]+)$/)?.[1];
  if (storedFile) {
    const filePath = libraryPath("videos", path.basename(storedFile));
    return { buffer: await fs.readFile(filePath), extension: extensionFromMediaSource(storedFile), storedFile };
  }
  const dataMatch = value.match(/^data:(video\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataMatch) return { buffer: Buffer.from(dataMatch[2], "base64"), extension: extensionFromMediaSource(dataMatch[1]) };
  const filePath = await localMediaPath(value);
  if (filePath) return { buffer: await fs.readFile(filePath), extension: extensionFromMediaSource(filePath) };
  throw new Error("存在无法读取的视频，请重新添加后再保存");
}

async function localMediaPath(source = "") {
  const value = String(source || "").trim();
  const candidates = [];
  if (value.startsWith("file://")) {
    try { candidates.push(decodeURIComponent(new URL(value).pathname)); } catch { return ""; }
  } else if (path.isAbsolute(value)) candidates.push(value);
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile() && videoExtensions.has(path.extname(candidate).toLowerCase())) return candidate;
    } catch { /* next candidate */ }
  }
  return "";
}

async function resolveWatermarkImagePath(source = "", directory = activeLibraryDirectory) {
  const value = String(source || "").trim();
  const watermarkFile = value.match(/^\/api\/morrow\/watermark-media\/([^/?#]+)$/)?.[1];
  if (watermarkFile) {
    const filePath = libraryPathFor(directory, "watermark-assets", path.basename(watermarkFile));
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) throw new Error("图形水印素材不存在，请重新选择");
    return filePath;
  }
  const localPath = await localImagePath(value);
  if (localPath) return localPath;
  const image = await readImageSource(value);
  const hash = crypto.createHash("sha256").update(image.buffer).digest("hex");
  const extension = watermarkImageExtensions.has(image.extension) ? image.extension : ".png";
  const fileName = `${hash}${extension}`;
  const filePath = libraryPathFor(directory, "watermark-assets", fileName);
  await fs.mkdir(libraryPathFor(directory, "watermark-assets"), { recursive: true });
  try { await fs.access(filePath); } catch { await fs.writeFile(filePath, image.buffer); }
  return filePath;
}

async function storeImage(source) {
  const storedFile = String(source || "").trim().match(/^\/api\/morrow\/media\/([^/?#]+)$/)?.[1];
  if (storedFile) return path.basename(storedFile);
  const image = await readImageSource(source);
  if (image.storedFile) return image.storedFile;
  if (isStructuredLibrary(activeLibraryDirectory)) {
    const asset = await storeLibraryImageBuffer({ libraryDirectory: activeLibraryDirectory, buffer: await imageSourceBuffer(image), kind: "content" });
    return `${asset.hash}.jpg`;
  }
  const buffer = await imageSourceBuffer(image);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const fileName = `${hash}${image.extension}`;
  const filePath = libraryPath("originals", fileName);
  try { await fs.access(filePath); } catch { await fs.writeFile(filePath, buffer); }
  return fileName;
}

async function storeVideo(source) {
  const storedFile = String(source || "").trim().match(/^\/api\/morrow\/video\/([^/?#]+)$/)?.[1];
  if (storedFile) return path.basename(storedFile);
  const video = await readVideoSource(source);
  const hash = crypto.createHash("sha256").update(video.buffer).digest("hex");
  const extension = videoExtensions.has(video.extension) ? video.extension : ".mp4";
  const fileName = `${hash}${extension}`;
  const filePath = libraryPath("videos", fileName);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try { await fs.access(filePath); } catch { await fs.writeFile(filePath, video.buffer, { flag: "wx" }).catch((error) => { if (error?.code !== "EEXIST") throw error; }); }
  return fileName;
}

async function storeMedia(value) {
  const source = typeof value === "string" ? value : value?.src || value?.thumbSrc || "";
  const sourceName = String(value?.name || value?.sourceName || (source.startsWith("data:") ? "" : source)).split(/[?#]/, 1)[0];
  const livePackage = /\.(livp|libp)$/i.test(sourceName);
  if (value?.livePhoto) {
    const hash = String(value.livePhoto?.video?.hash || "");
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Live 动态内容引用无效");
    await fs.access(resolveLibraryAssetPath(activeLibraryDirectory, libraryLiveVideoRef(hash)));
    const storedFile = await storeImage(source);
    return { ...value, src: `/api/morrow/media/${storedFile}`, thumbSrc: `/api/morrow/thumbnail/${storedFile}`, mediaType: "live-photo",
      livePhoto: { ...value.livePhoto, video: { ...value.livePhoto.video, src: `/api/morrow/live-photo/${hash}` } } };
  }
  const isVideo = typeof value === "object" ? value?.mediaType === "video" || String(value?.mimeType || "").startsWith("video/") : /\.(?:mp4|mov|m4v|webm|ogv)(?:[?#].*)?$/i.test(source);
  if (isVideo && !livePackage) {
    const fileName = await storeVideo(source);
    return { src: `/api/morrow/video/${fileName}`, mediaType: "video", mimeType: videoContentType(fileName) };
  }
  if (!isStructuredLibrary(activeLibraryDirectory)) {
    if (livePackage) throw new Error("请在资源库管理中打开 .library 后导入 Live 照片");
    return `/api/morrow/media/${await storeImage(source)}`;
  }
  // Already stored sources refer to preview masters. Never import those as
  // originals, including when a simulator session becomes a persistent URL.
  const existing = source.match(/^\/api\/morrow\/media\/([^/?#]+)$/)?.[1];
  // FileReader may label HEIC or Live Photos as generic binary data.
  const data = source.match(/^data:(?:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+)?;base64,([a-zA-Z0-9+/=\s]+)$/);
  const image = existing ? { storedFile: path.basename(existing) }
    : data ? { buffer: Buffer.from(data[1], "base64") } : await readImageSource(source);
  if (image.storedFile) {
    const src = `/api/morrow/media/${image.storedFile}`;
    if (!value?.original) return src;
    const hash = canonicalMediaHash(image.storedFile);
    if (!hash || (value.hash && value.hash !== hash)) throw new Error("图片来源与预览不匹配，请重新关联原图");
    return { ...value, src, hash, thumbSrc: `/api/morrow/thumbnail/${image.storedFile}` };
  }
  const sourcePath = image.filePath || "";
  const external = detectEagleFileProvenance(sourcePath);
  const name = path.basename(sourceName);
  const asset = await storeLibraryImageBuffer({
    libraryDirectory: activeLibraryDirectory,
    buffer: await imageSourceBuffer(image),
    kind: "content",
    preserveOriginal: !external,
    originalDescriptor: external ? { storage: "external", ...external } : null,
    provenance: { sourceId: "morrow.media-import.v1", ...external, sourcePath, sourceName: name },
  });
  return {
    id: value?.id || value?.mediaId || crypto.randomUUID(), name,
    assetId: asset.assetId, hash: asset.hash, original: asset.original,
    mediaType: asset.livePhoto ? "live-photo" : "image",
    src: `/api/morrow/media/${asset.hash}.jpg`, thumbSrc: `/api/morrow/thumbnail/${asset.hash}.jpg`,
    ...(asset.livePhoto ? { livePhoto: { ...asset.livePhoto, video: { ...asset.livePhoto.video, src: `/api/morrow/live-photo/${asset.livePhoto.video.hash}` } } } : {}),
  };
}

async function importCreationAssetImages(images = []) {
  await ensureLibrary();
  const imported = [];
  for (const source of Array.isArray(images) ? images.slice(0, 9) : []) {
    imported.push(await storeMedia(source));
  }
  return imported;
}

async function importMomentsMedia(media = []) {
  await ensureLibrary();
  const imported = [];
  for (const source of Array.isArray(media) ? media.slice(0, 9) : []) imported.push(await storeMedia(source));
  return imported;
}

async function ensureNativeImagePicker() {
  if (process.platform !== "darwin") throw new Error("当前系统暂不支持 MORROW 原生图片选择");
  const packagedBinaryStat = await fs.stat(packagedNativePickerBinary).catch(() => null);
  if (packagedBinaryStat?.isFile()) return packagedNativePickerBinary;
  if (nativePickerBuildPromise) return nativePickerBuildPromise;
  nativePickerBuildPromise = (async () => {
    await fs.mkdir(nativeRuntimeDirectory, { recursive: true });
    const sourceStat = await fs.stat(nativePickerSource);
    let binaryStat = null;
    try { binaryStat = await fs.stat(nativePickerBinary); } catch { binaryStat = null; }
    if (!binaryStat || binaryStat.mtimeMs < sourceStat.mtimeMs) {
      const nextBinary = `${nativePickerBinary}.next-${process.pid}`;
      await execFileAsync("/usr/bin/swiftc", ["-O", nativePickerSource, "-o", nextBinary], {
        timeout: 2 * 60 * 1000,
        maxBuffer: 8 * 1024 * 1024,
      });
      await fs.chmod(nextBinary, 0o755);
      await fs.rename(nextBinary, nativePickerBinary);
    }
    return nativePickerBinary;
  })().catch((error) => {
    nativePickerBuildPromise = null;
    throw error;
  });
  return nativePickerBuildPromise;
}

async function ensureNativeFinderSidebar() {
  if (process.platform !== "darwin") throw new Error("当前系统暂不支持固定访达侧栏");
  const packagedBinaryStat = await fs.stat(packagedNativeFinderSidebarBinary).catch(() => null);
  if (packagedBinaryStat?.isFile()) return packagedNativeFinderSidebarBinary;
  if (nativeFinderSidebarBuildPromise) return nativeFinderSidebarBuildPromise;
  nativeFinderSidebarBuildPromise = (async () => {
    await fs.mkdir(nativeRuntimeDirectory, { recursive: true });
    const sourceStat = await fs.stat(nativeFinderSidebarSource);
    const binaryStat = await fs.stat(nativeFinderSidebarBinary).catch(() => null);
    if (!binaryStat || binaryStat.mtimeMs < sourceStat.mtimeMs) {
      const nextBinary = `${nativeFinderSidebarBinary}.next-${process.pid}`;
      await execFileAsync("/usr/bin/clang", [
        "-O", "-fobjc-arc", "-framework", "Foundation", "-framework", "CoreServices",
        nativeFinderSidebarSource, "-o", nextBinary,
      ], {
        timeout: 2 * 60 * 1000,
        maxBuffer: 8 * 1024 * 1024,
      });
      await fs.chmod(nextBinary, 0o755);
      await fs.rename(nextBinary, nativeFinderSidebarBinary);
    }
    return nativeFinderSidebarBinary;
  })().catch((error) => {
    nativeFinderSidebarBuildPromise = null;
    throw error;
  });
  return nativeFinderSidebarBuildPromise;
}

async function imagePickerStartDirectory() {
  try {
    const saved = JSON.parse(await fs.readFile(imagePickerSettingsFile, "utf8"));
    const directory = String(saved.directory || "");
    if ((await fs.stat(directory)).isDirectory()) return directory;
  } catch {
    // Use a stable local directory on first launch.
  }
  const desktop = path.join(process.env.HOME || "/Users/max", "Desktop");
  try {
    if ((await fs.stat(desktop)).isDirectory()) return desktop;
  } catch {
    // Fall back to the home directory.
  }
  return process.env.HOME || "/Users/max";
}

async function rememberImagePickerDirectory(filePaths = []) {
  const directory = filePaths[0] ? path.dirname(filePaths[0]) : "";
  if (!directory) return;
  await fs.mkdir(morrowDataRoot, { recursive: true });
  await fs.writeFile(imagePickerSettingsFile, JSON.stringify({ directory, updatedAt: new Date().toISOString() }, null, 2), "utf8");
}

function imageBrowserAllowedRoots() {
  const home = path.resolve(process.env.HOME || "/Users/max");
  return [home, path.resolve("/Users"), path.resolve("/Applications"), path.resolve("/Volumes")];
}

async function resolveImageBrowserPath(inputPath, expectedType = "directory") {
  const requested = path.resolve(String(inputPath || await imagePickerStartDirectory()));
  const resolved = await fs.realpath(requested);
  const allowed = imageBrowserAllowedRoots().some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  if (!allowed) throw new Error("只能浏览个人目录或外接磁盘中的图片");
  const stat = await fs.stat(resolved);
  if (expectedType === "directory" && !stat.isDirectory()) throw new Error("目录不存在");
  if (expectedType === "file" && (!stat.isFile() || !imageExtensions.has(path.extname(resolved).toLowerCase()))) {
    throw new Error("图片文件不存在或格式不受支持");
  }
  return resolved;
}

async function imageBrowserRoots() {
  const home = process.env.HOME || "/Users/max";
  const candidates = [
    { name: "桌面", path: path.join(home, "Desktop") },
    { name: "下载", path: path.join(home, "Downloads") },
    { name: "图片", path: path.join(home, "Pictures") },
    { name: "个人目录", path: home },
    { name: "外接磁盘", path: "/Volumes" },
  ];
  const roots = [{ name: "这台 Mac", path: imageBrowserComputerRoot }];
  for (const candidate of candidates) {
    try {
      const directory = await resolveImageBrowserPath(candidate.path);
      const handle = await fs.opendir(directory);
      await handle.close();
      roots.push({ name: candidate.name, path: directory });
    } catch {
      // Hide shortcuts that do not exist or cannot be read.
    }
  }
  return roots;
}

async function browseLocalImages(directory) {
  if (directory === imageBrowserComputerRoot) {
    const systemDirectories = [
      { name: "应用程序", path: "/Applications" },
      { name: "用户", path: "/Users" },
      { name: "外接磁盘", path: "/Volumes" },
    ];
    const directories = [];
    for (const candidate of systemDirectories) {
      try {
        await resolveImageBrowserPath(candidate.path);
        directories.push(candidate);
      } catch {
        // Hide unavailable top-level locations.
      }
    }
    return {
      directory: imageBrowserComputerRoot,
      displayPath: "这台 Mac",
      parent: "",
      roots: await imageBrowserRoots(),
      directories,
      images: [],
      truncated: false,
    };
  }
  const fallbackDirectories = [
    await imagePickerStartDirectory(),
    path.join(process.env.HOME || "/Users/max", "Downloads"),
    path.join(process.env.HOME || "/Users/max", "Pictures"),
    process.env.HOME || "/Users/max",
  ];
  const candidates = directory ? [directory] : [...new Set(fallbackDirectories)];
  let resolvedDirectory = "";
  let entries = null;
  let lastError = null;
  for (const candidate of candidates) {
    try {
      resolvedDirectory = await resolveImageBrowserPath(candidate);
      entries = await fs.readdir(resolvedDirectory, { withFileTypes: true });
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!entries) throw lastError || new Error("没有可读取的图片目录");
  const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
  const directories = [];
  const images = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const entryPath = path.join(resolvedDirectory, entry.name);
    if (entry.isDirectory()) directories.push({ name: entry.name, path: entryPath });
    else if (entry.isFile() && imageExtensions.has(path.extname(entry.name).toLowerCase())) images.push({ name: entry.name, path: entryPath });
  }
  directories.sort((a, b) => collator.compare(a.name, b.name));
  images.sort((a, b) => collator.compare(a.name, b.name));
  const allowedRoot = imageBrowserAllowedRoots().find((root) => resolvedDirectory === root || resolvedDirectory.startsWith(`${root}${path.sep}`));
  const visibleDirectories = directories.slice(0, imageBrowserItemLimit);
  const visibleImages = images.slice(0, Math.max(0, imageBrowserItemLimit - visibleDirectories.length));
  return {
    directory: resolvedDirectory,
    displayPath: resolvedDirectory,
    parent: allowedRoot && resolvedDirectory !== allowedRoot ? path.dirname(resolvedDirectory) : "",
    roots: await imageBrowserRoots(),
    directories: visibleDirectories,
    images: visibleImages,
    truncated: directories.length + images.length > imageBrowserItemLimit,
  };
}

async function importLocalImages(paths = [], limit = 9) {
  await ensureLibrary();
  const safeLimit = Math.max(1, Math.min(9, Math.round(Number(limit) || 9)));
  const uniquePaths = [...new Set(Array.isArray(paths) ? paths : [])].slice(0, safeLimit);
  const imagePaths = [];
  for (const filePath of uniquePaths) imagePaths.push(await resolveImageBrowserPath(filePath, "file"));
  const images = [];
  for (const filePath of imagePaths) images.push(await storeMedia(filePath));
  await rememberImagePickerDirectory(imagePaths);
  return { images };
}

async function pickLocalImages(limit = 9) {
  if (process.platform !== "darwin") throw new Error("当前系统暂不支持 MORROW 原生图片选择");
  await ensureLibrary();
  const safeLimit = Math.max(1, Math.min(9, Math.round(Number(limit) || 9)));
  let stdout = "";
  try {
    const pickerBinary = await ensureNativeImagePicker();
    ({ stdout } = await execFileAsync(pickerBinary, [await imagePickerStartDirectory()], {
      timeout: 10 * 60 * 1000,
      maxBuffer: 2 * 1024 * 1024,
    }));
  } catch (error) {
    throw error;
  }
  const selectedPaths = stdout.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (!selectedPaths.length) return { canceled: true, images: [], ignoredCount: 0 };
  await rememberImagePickerDirectory(selectedPaths);
  const imagePaths = selectedPaths.filter((filePath) => imageExtensions.has(path.extname(filePath).toLowerCase())).slice(0, safeLimit);
  const images = [];
  for (const filePath of imagePaths) images.push(await storeMedia(filePath));
  return {
    canceled: false,
    images,
    ignoredCount: Math.max(0, selectedPaths.length - imagePaths.length),
  };
}

async function pickWatermarkImage() {
  if (process.platform !== "darwin") throw new Error("当前系统暂不支持 MORROW 原生图片选择");
  await ensureLibrary();
  const pickerBinary = await ensureNativeImagePicker();
  const { stdout } = await execFileAsync(pickerBinary, [await imagePickerStartDirectory()], {
    timeout: 10 * 60 * 1000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const filePath = stdout.split(/\r?\n/).map((value) => value.trim()).find(Boolean);
  if (!filePath) return { canceled: true, image: "" };
  const extension = path.extname(filePath).toLowerCase();
  if (!watermarkImageExtensions.has(extension)) throw new Error("图形水印只支持 PNG、JPEG、WebP 或 SVG");
  const buffer = await fs.readFile(filePath);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const fileName = `${hash}${extension}`;
  await fs.mkdir(libraryPath("watermark-assets"), { recursive: true });
  await fs.writeFile(libraryPath("watermark-assets", fileName), buffer).catch(async (error) => {
    if (error.code !== "EEXIST") throw error;
  });
  await rememberImagePickerDirectory([filePath]);
  return { canceled: false, image: `/api/morrow/watermark-media/${fileName}` };
}

async function normalizeImages(entity = {}) {
  const mediaFiles = [];
  const normalized = [];
  for (const source of (entity.images || []).slice(0, 9)) {
    const media = await storeMedia(source);
    if (typeof source === "object" && source && typeof media === "object" && media) {
      normalized.push({ ...source, ...media, id: source.id || source.mediaId || stableMediaIdentity(source) });
    } else if (typeof source === "object" && source) {
      normalized.push({ ...source, src: media, id: source.id || source.mediaId || stableMediaIdentity({ ...source, src: media }) });
    } else if (media?.original) {
      // Keep the annotation key of legacy inline strings during normalization.
      normalized.push({ ...media, id: stableMediaIdentity(source) });
    } else {
      normalized.push(media);
    }
    mediaFiles.push(path.basename(new URL(typeof media === "string" ? media : media.src, "http://127.0.0.1").pathname));
  }
  return {
    ...entity,
    images: normalized,
    mediaAnnotations: pruneMediaAnnotationMap(entity.mediaAnnotations, normalized, entity.assetId || entity.id || "asset"),
    mediaFiles,
  };
}

function normalizeAssetModel(asset = {}) {
  if (asset.contentType !== "ad" && asset.contentType !== "advertisement") return asset;
  const sourceVariants = Array.isArray(asset.copyVariants) && asset.copyVariants.length
    ? asset.copyVariants
    : [{ id: `copy-${asset.id || "legacy"}-1`, label: "文案 A", text: asset.text || "" }];
  const copyVariants = sourceVariants.map((variant, index) => ({
    id: variant?.id || `copy-${asset.id || "legacy"}-${index + 1}`,
    label: String(variant?.label || `文案 ${String.fromCharCode(65 + (index % 26))}`),
    text: String(variant?.text || ""),
    createdAt: variant?.createdAt || asset.createdAt || "",
    updatedAt: variant?.updatedAt || asset.updatedAt || "",
  }));
  return {
    ...asset,
    assetModel: "content-scheme-v2",
    imageSetId: asset.imageSetId || `image-set-${asset.id || "legacy"}`,
    adStatus: asset.adStatus === "paused" ? "paused" : "active",
    copyVariants,
    text: copyVariants.find((variant) => variant.text.trim())?.text || asset.text || "",
  };
}

async function normalizePost(post = {}) {
  const normalized = await normalizeImages(post);
  normalized.slot = normalizeSlotId(normalized.slot);
  delete normalized.assetDirectory;
  if (!post.scheduleSnapshot) return normalized;
  const normalizedScheduleSnapshot = await normalizeImages(post.scheduleSnapshot);
  normalizedScheduleSnapshot.slot = normalizeSlotId(normalizedScheduleSnapshot.slot || normalized.slot);
  const scheduled = {
    ...normalized,
    scheduleSnapshot: normalizedScheduleSnapshot,
  };
  delete scheduled.scheduleClearedAt;
  delete scheduled.draftVisible;
  if (scheduled.assetId && scheduled.scheduleSnapshot.status !== "published") {
    rootAssetFields.forEach((field) => {
      delete scheduled[field];
      delete scheduled.scheduleSnapshot[field];
    });
  }
  return scheduled;
}

async function normalizeProfile(profile = {}) {
  const normalized = { ...profile };
  for (const key of ["avatar", "avatarOriginal", "cover", "coverOriginal"]) {
    if (!normalized[key]) continue;
    normalized[key] = `/api/morrow/media/${await storeImage(normalized[key])}`;
    const sourceMeta = normalized[`${key}Source`];
    if (/^[a-f0-9]{64}$/.test(String(sourceMeta?.livePhoto?.video?.hash || ""))) {
      normalized[`${key}Source`] = { ...sourceMeta, livePhoto: { ...sourceMeta.livePhoto, video: { ...sourceMeta.livePhoto.video, src: `/api/morrow/live-photo/${sourceMeta.livePhoto.video.hash}` } } };
    }
  }
  return normalized;
}

function publicationStats(posts, assetId) {
  const publishedDates = posts
    .filter((post) => post.assetId === assetId && post.scheduleSnapshot?.status === "published")
    .map((post) => post.scheduleSnapshot.publishedAt || post.publishedAt || post.scheduleSnapshot.submittedAt || "")
    .filter(Boolean)
    .sort();
  return { useCount: publishedDates.length, lastPublishedAt: publishedDates.at(-1) || "", firstPublishedAt: publishedDates[0] || "" };
}

function eventSnapshot(post = {}, asset = {}) {
  const frozen = post.scheduleSnapshot?.status === "published";
  const source = frozen ? post.scheduleSnapshot : Object.keys(asset || {}).length ? asset : post;
  const schedule = post.scheduleSnapshot || post;
  return {
    contentType: source.contentType || asset.contentType || "share",
    text: source.text || asset.text || "",
    images: [...(source.images || asset.images || [])],
    mediaAnnotations: normalizeMediaAnnotationMap(source.mediaAnnotations || asset.mediaAnnotations, source.images || asset.images || [], asset.id || post.assetId || post.id || "asset"),
    location: source.location || asset.location || "",
    tags: [...(source.tags || asset.tags || [])],
    date: schedule.date || post.date || "",
    slot: normalizeSlotId(schedule.slot || post.slot),
    status: schedule.status || post.status || "",
    publishedAt: schedule.publishedAt || post.publishedAt || "",
    copyVariantId: schedule.copyVariantId || post.copyVariantId || "",
    copyVariantLabel: schedule.copyVariantLabel || post.copyVariantLabel || "",
  };
}

async function normalizePublishEvents(events, posts, assets, normalizeHistory) {
  const postsById = new Map(posts.map((post) => [post.id, post]));
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const normalized = (Array.isArray(events) ? events : []).flatMap((event) => {
    const post = event.postId ? postsById.get(event.postId) : null;
    const asset = event.assetId ? assetsById.get(event.assetId) : null;
    const globalEvent = !event.postId && !event.assetId;
    if (!globalEvent && !post && !asset && !event.snapshot) return [];
    if (!normalizeHistory) return [event];
    const missingPost = Boolean(event.postId && !post);
    const missingAsset = Boolean(event.assetId && !asset);
    return [{
      ...event,
      postId: missingPost ? "" : event.postId,
      assetId: missingAsset ? "" : event.assetId,
      legacyPostId: missingPost ? event.postId : event.legacyPostId,
      legacyAssetId: missingAsset ? event.assetId : event.legacyAssetId,
      snapshot: event.snapshot || eventSnapshot(post || {}, asset || {}),
      orphaned: Boolean(!globalEvent && (missingPost || missingAsset)),
    }];
  });
  if (!normalizeHistory) return normalized;
  return Promise.all(normalized.map(async (event) => ({
    ...event,
    // Historical publish snapshots may still contain inline data URLs even
    // after posts/assets have been normalized. Store those originals once and
    // persist only stable Library media references in the JSON record.
    snapshot: await normalizeImages(event.snapshot || {}),
  })));
}

function eventReferencesRemovedRecords(event, removedAssetIds, removedPostIds) {
  return removedAssetIds.has(event.assetId)
    || removedAssetIds.has(event.legacyAssetId)
    || removedPostIds.has(event.postId)
    || removedPostIds.has(event.legacyPostId);
}

function collectMediaFileNames(values = []) {
  return new Set((Array.isArray(values) ? values : [values])
    .map((value) => path.basename(String(value || "").trim()))
    .filter((value) => imageExtensions.has(path.extname(value).toLowerCase())));
}

async function normalizeLibraryState(state = {}, { normalizeHistory = true } = {}) {
  const sourcePosts = Array.isArray(state?.planner?.posts) ? state.planner.posts : [];
  const sourceAssets = Array.isArray(state?.planner?.assets) ? state.planner.assets : [];
  const templates = Array.isArray(state?.planner?.templates) ? state.planner.templates : [];
  const { purgeMediaFiles: _purgeMediaFiles, smartFolders: _smartFolders, ...plannerState } = state.planner || {};
  const { retainedAssets: assets, purgedIds } = purgeExpiredAssetRecords(sourceAssets);
  const purgedPostIds = new Set(sourcePosts.filter((post) => purgedIds.has(post.assetId)).map((post) => post.id));
  const posts = purgedIds.size
    ? sourcePosts.filter((post) => !purgedIds.has(post.assetId))
    : sourcePosts;
  const sourcePublishEvents = Array.isArray(state?.planner?.publishEvents)
    ? state.planner.publishEvents.filter((event) => !eventReferencesRemovedRecords(event, purgedIds, purgedPostIds))
    : [];
  const normalizedPosts = await Promise.all(posts.map(normalizePost));
  const normalizedAssets = (await Promise.all(assets.map(normalizeImages)))
    .map(normalizeAssetModel)
    .map((asset) => {
      const { firstPublishedAt, ...stats } = publicationStats(normalizedPosts, asset.id);
      const normalizedAsset = { ...asset, ...stats };
      if (firstPublishedAt) normalizedAsset.lockedAt = asset.lockedAt || firstPublishedAt;
      else delete normalizedAsset.lockedAt;
      return normalizedAsset;
    });
  const normalizedTemplates = await Promise.all(templates.map(normalizeImages));
  // Historical publish snapshots may still contain large inline images. Keep
  // those bytes unchanged during normal saves so an SMB index lock on another
  // device cannot block or fail an otherwise unrelated edit. History media
  // migration is deliberately outside the automatic save path.
  const publishEvents = await normalizePublishEvents(sourcePublishEvents, normalizedPosts, normalizedAssets, normalizeHistory);
  return {
    ...state,
    profile: await normalizeProfile(state.profile || {}),
    planner: {
      ...plannerState,
      posts: normalizedPosts,
      assets: normalizedAssets,
      templates: normalizedTemplates,
      publishEvents,
    },
  };
}

async function readLibraryState(directory) {
  // Reading a Library must never synchronously rewrite historical media. Older
  // Libraries can contain large inline images in publish-history snapshots;
  // migrating those images over SMB can take minutes or fail while another
  // device is indexing the same Library. Return the verified record first so
  // the renderer shows the user's existing content. The normal save path still
  // normalizes inline media before it writes a new revision.
  let state;
  try {
    state = JSON.parse(await fs.readFile(libraryPathFor(directory, "records", "library.json"), "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("资源库的 library.json 无法解析，请检查文件或备份。");
    throw new Error("无法读取资源库的 records/library.json，请检查磁盘连接和访问权限。");
  }
  if (!Array.isArray(state?.planner?.posts) || !Array.isArray(state.planner.assets)) {
    throw new Error("资源库缺少有效的排期或内容列表，未载入空白数据。");
  }
  const assets = Array.isArray(state.planner.assets) ? state.planner.assets : [];
  const { retainedAssets, purgedIds } = purgeExpiredAssetRecords(assets);
  if (!purgedIds.size) return state;
  const sourcePosts = Array.isArray(state.planner.posts) ? state.planner.posts : [];
  const purgedPostIds = new Set(sourcePosts.filter((post) => purgedIds.has(post.assetId)).map((post) => post.id));
  const posts = sourcePosts.filter((post) => !purgedIds.has(post.assetId));
  const publishEvents = Array.isArray(state.planner.publishEvents)
    ? state.planner.publishEvents.filter((event) => !eventReferencesRemovedRecords(event, purgedIds, purgedPostIds))
    : [];
  // Filter expired trash for display. Only a normal save should write a revision.
  return { ...state, planner: { ...state.planner, assets: retainedAssets, posts, publishEvents } };
}

async function backupLibraryRecord() {
  const now = Date.now();
  const lastBackup = lastAutomaticBackupAt.get(activeLibraryDirectory) || 0;
  if (now - lastBackup < automaticBackupIntervalMs) return;
  const recordFile = libraryPath("records", "library.json");
  try {
    const source = await fs.readFile(recordFile);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const backupFile = libraryPath("backups", `library-${stamp}.json`);
    try { await fs.access(backupFile); } catch { await fs.writeFile(backupFile, source); }
    lastAutomaticBackupAt.set(activeLibraryDirectory, now);
  } catch {
    // The first save has nothing to back up.
  }
}

async function writeJsonAtomic(filePath, value) {
  const temporaryFile = `${filePath}.next-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  await fs.writeFile(temporaryFile, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temporaryFile, filePath);
}

const libraryWriteLockTtlMs = 30 * 60 * 1000;
const libraryWriteLockWaitMs = 30 * 1000;

async function withLibraryWriteLock(task) {
  const lockDirectory = libraryPath("locks", "library-save.lock");
  await fs.mkdir(path.dirname(lockDirectory), { recursive: true });
  const deadline = Date.now() + libraryWriteLockWaitMs;
  while (true) {
    try {
      await fs.mkdir(lockDirectory);
      await fs.writeFile(path.join(lockDirectory, "owner.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), "utf8");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const lockStat = await fs.stat(lockDirectory).catch(() => null);
      if (lockStat && Date.now() - lockStat.mtimeMs > libraryWriteLockTtlMs) {
        await fs.rm(lockDirectory, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) throw new Error("Library 正在由另一台电脑保存，请稍后重试");
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  try {
    return await task();
  } finally {
    await fs.rm(lockDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

function collectReferencedMedia(value, references = new Set()) {
  if (typeof value === "string") {
    const fileName = value.match(/^\/api\/morrow\/media\/([^/?#]+)$/)?.[1];
    if (fileName) references.add(path.basename(fileName));
    return references;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectReferencedMedia(item, references));
    return references;
  }
  if (value && typeof value === "object") Object.values(value).forEach((item) => collectReferencedMedia(item, references));
  return references;
}

async function maintainMediaRetention(record, forcePurge = new Set()) {
  const references = collectReferencedMedia(record);
  const retentionFile = libraryPath("records", "media-retention.json");
  let retention = {};
  try { retention = JSON.parse(await fs.readFile(retentionFile, "utf8")); } catch { retention = {}; }
  const now = Date.now();
  const files = await fs.readdir(libraryPath("originals"), { withFileTypes: true });
  for (const entry of files) {
    if (!entry.isFile() || !imageExtensions.has(path.extname(entry.name).toLowerCase())) continue;
    if (references.has(entry.name)) {
      delete retention[entry.name];
      continue;
    }
    const orphanedAt = Number(retention[entry.name]?.orphanedAt || now);
    if (forcePurge.has(entry.name) || now - orphanedAt >= mediaRetentionMs) {
      await fs.rm(libraryPath("originals", entry.name), { force: true });
      await fs.rm(libraryPath("thumbnails", `${entry.name}.webp`), { force: true });
      delete retention[entry.name];
    } else {
      retention[entry.name] = { orphanedAt, purgeAt: orphanedAt + mediaRetentionMs };
    }
  }
  await writeJsonAtomic(retentionFile, retention);
}

async function listLibraries() {
  // A temporarily unmounted external Library must remain selectable. Reading
  // the list must not itself open the remembered path or create a blank Library.
  const remembered = await fs.readFile(settingsFile, "utf8").then(JSON.parse)
    .then((settings) => validateLibraryDirectory(settings.activeLibrary)).catch(() => "");
  if (activeLibraryDirectory) await resolveActiveLibraryRename().catch(() => {});
  await fs.mkdir(morrowDataRoot, { recursive: true });
  const entries = await fs.readdir(morrowDataRoot, { withFileTypes: true });
  const libraries = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith(".library")) continue;
    const directory = path.join(morrowDataRoot, entry.name);
    const inspected = await inspectLibraryDirectory(directory);
    if (!inspected || (!inspected.hasRecord && directory !== activeLibraryDirectory)) continue;
    const manifest = inspected.manifest;
    libraries.push({
      directory,
      name: libraryNameFromDirectory(entry.name),
      libraryId: inspected.libraryId,
      updatedAt: manifest.updatedAt || manifest.createdAt || "",
      active: directory === activeLibraryDirectory,
    });
  }
  const recent = activeLibraryDirectory || remembered;
  if (recent && !libraries.some((library) => library.directory === recent)) {
    libraries.push({
      directory: recent,
      name: libraryNameFromDirectory(recent),
      libraryId: activeLibraryIdentity.libraryId,
      updatedAt: activeLibraryIdentity.createdAt,
      active: recent === activeLibraryDirectory,
      external: path.dirname(recent) !== morrowDataRoot,
    });
  }
  // A migrated .morrow sibling is retained on disk as a recovery copy, but it
  // must not look like a second everyday Library in the normal UI.
  const structuredIds = new Set(libraries
    .filter((library) => librarySuffix(library.directory) === ".library")
    .map((library) => library.libraryId)
    .filter(Boolean));
  return libraries
    .filter((library) => library.active || librarySuffix(library.directory) === ".library" || !structuredIds.has(library.libraryId))
    .sort((a, b) => Number(b.active) - Number(a.active) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function createLibrary(name) {
  const libraryName = safeName(name, "新朋友圈资产库").replace(/\.library$/i, "").trim() || "新朋友圈资产库";
  const directory = validateLibraryDirectory(path.join(morrowDataRoot, `${libraryName}.library`));
  try {
    await fs.mkdir(morrowDataRoot, { recursive: true });
  } catch (error) {
    throw new Error(`创建 Library 失败：${error.message || "无法写入目标目录"}`);
  }
  const existing = await fs.lstat(directory).catch(() => null);
  if (existing) throw new Error("同名 Library 已经存在");
  const stageDirectory = path.join(morrowDataRoot, `.library-create-${crypto.randomUUID()}.library.tmp`);
  let renamed = false;
  try {
    await initializeLibraryDirectory(stageDirectory, libraryName);
    // The completed tree becomes visible in one filesystem operation. The
    // active pointer is updated only after this rename succeeds.
    await fs.rename(stageDirectory, directory);
    renamed = true;
    return await activateLibrary(directory);
  } catch (error) {
    await fs.rm(stageDirectory, { recursive: true, force: true }).catch(() => {});
    if (renamed) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw new Error(`创建 Library 失败：${error.message || "无法初始化目录"}`);
  }
}

async function prepareLibrary(target) {
  const candidate = await inspectLibraryDirectory(target);
  if (!candidate) throw new Error("找不到这个资源库，请检查磁盘或网络连接后重试。");
  const state = await readLibraryState(target);
  const identity = await ensureLibraryIdentity(target);
  if (candidate.libraryId && (candidate.libraryId !== identity.libraryId || Number(candidate.manifest.revision || 0) !== identity.revision)) {
    throw new Error("读取期间资源库已更新，请重新打开。");
  }
  return { state, identity };
}

async function activateLibrary(directory, response) {
  const target = validateLibraryDirectory(directory);
  // Keep the commit outside the race so a late NAS read can never switch
  // the Library behind the user's back after the operation timed out.
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("打开资源库超时，请检查磁盘或网络连接后重试。")), 20_000);
  });
  try {
    const { state, identity } = await Promise.race([prepareLibrary(target), timeout]);
    if (response?.destroyed) throw new Error("本次读取已取消。");
    await commitLibrary(target, identity, true);
    return activeLibraryResponse(state);
  } finally {
    clearTimeout(timer);
  }
}

async function readCurrentLibrary(response) {
  if (!activeLibraryLoaded) {
    const { directory } = await configuredLibrary();
    // A manual open or another startup request may win during path recovery.
    return queueLibraryOperation(() => activeLibraryLoaded
      ? readCurrentLibrary(response)
      : activateLibrary(directory, response));
  }
  const directory = await resolveActiveLibraryRename();
  const sessionId = activeLibrarySessionId;
  const revision = activeLibraryIdentity.revision;
  const state = await readLibraryState(directory);
  if (sessionId !== activeLibrarySessionId) throw new Error("资源库已切换，请重试。");
  return { directory, sessionId, revision, state };
}

function openLibrary(directory, response) {
  return queueLibraryOperation(() => activateLibrary(directory, response));
}

async function revealLibrary(directory) {
  const target = validateLibraryDirectory(directory);
  const stat = await fs.stat(target).catch(() => null);
  if (!stat?.isDirectory()) throw new Error("找不到这个 Library");
  if (process.platform !== "darwin") throw new Error("当前系统暂不支持在访达中显示");
  await execFileAsync("/usr/bin/open", ["-R", target]);
  return { directory: target };
}

async function pickAndOpenLibrary(response) {
  await fs.mkdir(morrowDataRoot, { recursive: true });
  const escapedRoot = morrowDataRoot.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const script = [
    `set selectedFolder to choose folder with prompt "选择要打开的 MORROW Library（.library；旧版 .morrow 仍可打开）" default location POSIX file "${escapedRoot}"`,
    "POSIX path of selectedFolder",
  ];
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", script.flatMap((line) => ["-e", line]), {
      timeout: 5 * 60 * 1000,
      maxBuffer: 1024 * 1024,
    });
    const directory = String(stdout || "").trim().replace(/\/$/, "");
    if (!directory) return { cancelled: true };
    return openLibrary(directory, response);
  } catch (error) {
    const message = `${error?.stderr || ""} ${error?.message || ""}`;
    if (message.includes("-128") || message.toLowerCase().includes("user canceled")) return { cancelled: true };
    throw new Error("无法打开 Library 选择器");
  }
}

async function createManualBackup() {
  await librarySaveQueue;
  await ensureLibrary();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const backupRoot = path.join(morrowDataRoot, "Library Backups");
  await fs.mkdir(backupRoot, { recursive: true });
  const backupDirectory = path.join(backupRoot, `${libraryNameFromDirectory(activeLibraryDirectory)}-${stamp}-${crypto.randomBytes(2).toString("hex")}${librarySuffix(activeLibraryDirectory)}`);
  await fs.cp(activeLibraryDirectory, backupDirectory, {
    recursive: true,
    errorOnExist: true,
    filter: (source) => !source.includes(`${path.sep}publish-staging${path.sep}`) && !source.endsWith(`${path.sep}publish-staging`),
  });
  return { directory: backupDirectory };
}

async function saveLibraryState(state, expectedRevision, baseState) {
  await ensureLibrary();
  return withLibraryWriteLock(async () => {
    // Read the manifest and record only after acquiring the cross-process lock.
    // This serializes two computers writing the same NAS Library while still
    // allowing stale sessions to merge unrelated changes.
    const manifest = JSON.parse(await fs.readFile(libraryPath("manifest.json"), "utf8"));
    const currentRevision = Math.max(0, Number(manifest.revision || 0));
    const currentState = JSON.parse(await fs.readFile(libraryPath("records", "library.json"), "utf8").catch(() => "{}"));
    let nextState = state;
    if (Number.isFinite(Number(expectedRevision)) && Number(expectedRevision) !== currentRevision) {
      if (!baseState || typeof baseState !== "object") {
        const error = new Error("这个 Library 已被另一台电脑更新。请使用基线重试保存，或重新加载最新版本。");
        error.status = 409;
        error.code = "LIBRARY_REVISION_CONFLICT";
        throw error;
      }
      nextState = mergeConcurrentValue(baseState, currentState, state);
    }
    const forcePurgeMedia = collectMediaFileNames(nextState?.planner?.purgeMediaFiles || []);
    const normalized = await normalizeLibraryState(nextState, { normalizeHistory: false });
    await backupLibraryRecord();
    const savedAt = new Date().toISOString();
    const record = { ...normalized, savedAt };
    await writeJsonAtomic(libraryPath("records", "library.json"), record);
    await writeJsonAtomic(libraryPath("publish-history", "events.json"), record.planner?.publishEvents || []);
    const nextRevision = currentRevision + 1;
    await writeJsonAtomic(libraryPath("manifest.json"), { ...manifest, updatedAt: savedAt, revision: nextRevision });
    activeLibraryIdentity = { ...activeLibraryIdentity, revision: nextRevision };
    if (isStructuredLibrary(activeLibraryDirectory)) {
      await fs.appendFile(libraryPath("records", "operation-log.ndjson"), `${JSON.stringify({ type: "library-save", revision: nextRevision, at: savedAt, libraryId: activeLibraryIdentity.libraryId, merge: Boolean(baseState && Number(expectedRevision) !== currentRevision) })}\n`, "utf8");
    }
    await maintainMediaRetention(record, forcePurgeMedia);
    return record;
  });
}

function queueLibraryOperation(action) {
  const queued = librarySaveQueue.then(action);
  librarySaveQueue = queued.catch(() => {});
  return queued;
}

function enqueueLibrarySave(state, sessionId, expectedRevision, baseState) {
  const targetDirectory = activeLibraryDirectory;
  const targetSessionId = activeLibrarySessionId;
  if (!sessionId || sessionId !== targetSessionId) throw new Error("Library 已切换，这次旧会话保存已取消");
  return queueLibraryOperation(async () => {
    if (activeLibraryDirectory !== targetDirectory || activeLibrarySessionId !== targetSessionId) throw new Error("Library 已切换，这次旧会话保存已取消");
    return saveLibraryState(state, expectedRevision, baseState);
  });
}

async function tryOpenPublishMaterialsForSidebar() {
  const directory = publishMaterialsDirectory();
  if (process.platform !== "darwin") return { attempted: false, pinned: false, supported: false };
  const directoryStat = await fs.stat(directory).catch(() => null);
  const directoryIdentity = directoryStat ? `${directoryStat.dev}:${directoryStat.ino}` : "";
  let marker = null;
  try { marker = JSON.parse(await fs.readFile(publishMaterialsSidebarMarker, "utf8")); } catch { marker = null; }
  if (isPinnedSidebarMarker(marker, directory, directoryIdentity)) {
    return { attempted: false, pinned: true, supported: true, displayName: PUBLISH_FOLDER_NAME };
  }

  try {
    const helper = await ensureNativeFinderSidebar();
    await execFileAsync(helper, finderSidebarArguments(directory, legacyNasPublishMaterialsDirectories()), {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    await fs.mkdir(morrowDataRoot, { recursive: true });
    await fs.writeFile(publishMaterialsSidebarMarker, JSON.stringify({
      status: "pinned",
      directory,
      directoryIdentity,
      displayName: PUBLISH_FOLDER_NAME,
      pinnedAt: new Date().toISOString(),
    }, null, 2), "utf8");
    return { attempted: true, pinned: true, supported: true, displayName: PUBLISH_FOLDER_NAME };
  } catch (error) {
    // Do not write a permanent failure marker: a later app start may have the
    // necessary Finder session available.  Preparing content still succeeds.
    return {
      attempted: true,
      pinned: false,
      supported: true,
      displayName: PUBLISH_FOLDER_NAME,
      error: String(error?.stderr || error?.message || "无法固定访达侧栏"),
    };
  }
}

function schedulePublishMaterialsFinderEffects(directory, imagePaths, reveal) {
  return scheduleDetachedTask(async () => {
    if (directory === publishMaterialsDirectory()) await tryOpenPublishMaterialsForSidebar();
    if (!reveal || process.platform !== "darwin") return;
    if (imagePaths.length) {
      const script = `tell application "Finder"\nactivate\nset imageFiles to {}\n${imagePaths.map((filePath) => `set end of imageFiles to POSIX file ${JSON.stringify(filePath)} as alias`).join("\n")}\nreveal imageFiles\nend tell`;
      await execFileAsync("/usr/bin/osascript", ["-e", script], {
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      }).catch(() => new Promise((resolve) => execFile("/usr/bin/open", [directory], () => resolve())));
    } else {
      await new Promise((resolve) => execFile("/usr/bin/open", [directory], () => resolve()));
    }
  }, (error) => {
    console.warn("[MORROW publish] Finder background task failed:", error?.message || error);
  });
}

async function uniqueExportPath(requestedPath) {
  const extension = path.extname(requestedPath);
  const stem = requestedPath.slice(0, -extension.length);
  let candidate = requestedPath;
  for (let index = 2; await fs.access(candidate).then(() => true).catch(() => false); index += 1) {
    candidate = `${stem}-${index}${extension}`;
  }
  return candidate;
}

async function exportWatermarkedImages(payload = {}) {
  const images = Array.isArray(payload.images) ? payload.images.slice(0, 9) : [];
  const indexOffset = Math.max(0, Number(payload.indexOffset) || 0);
  if (!images.length) throw new Error("当前没有可导出的预览图片");
  const requestedDirectory = String(payload.directory || "").trim();
  if (!requestedDirectory) throw new Error("请选择有效的图片导出文件夹");
  const directory = path.resolve(requestedDirectory);
  if (!path.isAbsolute(directory) || directory === path.parse(directory).root) throw new Error("请选择有效的图片导出文件夹");
  const exportOptions = normalizeMorrowExportOptions(payload.exportOptions);
  const annotationMap = payload.metadata?.mediaAnnotations?.byMediaId || payload.metadata?.mediaAnnotations || {};
  await fs.mkdir(directory, { recursive: true });
  const results = [];
  for (let index = 0; index < images.length; index += 1) {
    const source = await readImageSource(images[index]);
    const sourceBuffer = await imageSourceBuffer(source);
    const mediaId = stableMediaIdentity(images[index], index, payload.assetId || payload.postId || "asset");
    const annotation = annotationMap[mediaId] || null;
    const hasPrivacy = Boolean(
      annotation?.privacy?.enabled !== false
      && Array.isArray(annotation?.privacy?.regions)
      && annotation.privacy.regions.length,
    );
    const hasText = Boolean(annotation?.textVisible !== false && annotation?.text?.some((item) => String(item?.text || "").trim()));
    const privacyRendered = hasPrivacy || hasText
      ? await renderMediaAnnotationBuffer(sourceBuffer, annotation)
      : { buffer: sourceBuffer };
    const rendered = await prepareMorrowPublishedImage(privacyRendered.buffer, hasPrivacy || hasText ? ".png" : source.extension, payload.watermark, {
      resolveImagePath: resolveWatermarkImagePath,
      temporaryRoot: libraryPath(".runtime", "watermark"),
      ...exportOptions,
      quality: exportOptions.compressionMode === "size" ? 100 : exportOptions.quality,
      maxFileSizeMb: exportOptions.compressionMode === "size" ? exportOptions.maxFileSizeMb : 0,
      maxOutputBytes: exportOptions.compressionMode === "quality" ? sourceBuffer.length : 0,
      forceFormat: true,
    });
    const limitBytes = exportOptions.compressionMode === "size"
      ? Math.floor(exportOptions.maxFileSizeMb * 1_000_000)
      : 0;
    if (limitBytes && rendered.buffer.length > limitBytes) {
      throw new Error(`图片 ${indexOffset + index + 1} 导出结果超过 ${exportOptions.maxFileSizeMb} MB 上限`);
    }
    const outputIndex = indexOffset + index + 1;
    const baseName = safeName(`MORROW-${String(outputIndex).padStart(2, "0")}${exportOptions.suffix}`, `MORROW-${outputIndex}`);
    const requestedPath = path.join(directory, `${baseName}${rendered.extension}`);
    const outputPath = exportOptions.collisionMode === "overwrite" ? requestedPath : await uniqueExportPath(requestedPath);
    await fs.writeFile(outputPath, rendered.buffer);
    results.push({
      ok: true,
      fileName: path.basename(outputPath),
      outputPath,
      sourceBytes: sourceBuffer.length,
      outputBytes: rendered.buffer.length,
    });
  }
  return { directory, results };
}

async function replacePublishStaging(payload = {}, reveal = false, onProgress = async () => {}) {
  if (payload.destination === "iphone") {
    return prepareIphoneBatch(() => collectPublishOriginals(payload, reveal, onProgress));
  }
  return collectPublishOriginals(payload, reveal, onProgress);
}

async function collectPublishOriginals(payload, reveal, onProgress) {
  const requestStartedAt = performance.now();
  const images = Array.isArray(payload.images) ? payload.images : [];
  const iphone = payload.destination === "iphone";
  if (iphone && !images.length) throw new Error("请先添加要投送的照片");
  if (!String(payload.text || "").trim() && !images.length) throw new Error("请先添加图片或填写配文，再发布归集");
  if (images.length > 9) throw new Error("一次最多归集 9 张照片");
  const imageCount = images.length;
  const progressTotal = imageCount + 2;
  const stageTimings = { sourceMs: 0, transformMs: 0, writeMs: 0 };
  const watermark = watermarkSchema.normalizeWatermark(payload.watermark || {});
  const applyWatermark = watermark.enabled && watermark.opacity > 0 && watermarkSchema.hasWatermarkContent(watermark);
  await onProgress({ current: 0, total: progressTotal, message: "正在启动发布归集" });

  const ensureStartedAt = performance.now();
  const libraryDirectory = await ensurePublishCollectionContext();
  const ensureMs = performance.now() - ensureStartedAt;
  const stagingRoot = path.join(morrowDataRoot, ".runtime", "publish-staging");
  const directory = path.join(stagingRoot, iphone ? "iphone" : "current");
  const materialsDirectory = iphone ? path.join(morrowDataRoot, "iPhone 发布文件夹") : publishMaterialsDirectory();
  const annotationMap = payload.metadata?.mediaAnnotations?.byMediaId || payload.metadata?.mediaAnnotations || {};
  const unlinked = [];
  const masked = [];
  for (const [index, value] of images.entries()) {
    const key = stableMediaIdentity(value, index, payload.assetId || payload.postId || "asset");
    const privacy = annotationMap[key]?.privacy;
    if (privacy?.enabled !== false && privacy?.regions?.length) masked.push(index + 1);
    const src = typeof value === "string" ? value : value?.src || value?.thumbSrc || "";
    // In structured Libraries these URLs always refer to derived posters or
    // reduced masters. Even an apparently full-size JPEG cannot prove identity.
    if (!value?.original && (isPublishLivePhoto(value) || (isStructuredLibrary(libraryDirectory)
      && !src.startsWith("/api/morrow/video/")))) unlinked.push(index + 1);
  }
  if (masked.length) {
    throw new Error(`第 ${masked.join("、")} 张${masked.length === 1 && isPublishLivePhoto(images[masked[0] - 1]) ? " Live 照片" : "图片"}已启用隐私打码。原件会暴露未打码画面，请换成已打码的文件后再归集。`);
  }
  if (unlinked.length) {
    throw new Error(`第 ${unlinked.join("、")} 张缺少原图或 Live 原包，请将原件拖回对应图片位置，再重新归集。上次的文件已保留。`);
  }
  await onProgress({ current: 0, total: progressTotal, message: applyWatermark ? "正在为照片和 Live 封面添加水印" : "正在归集发布素材" });
  const preparedAt = new Date().toISOString();
  // Resolve once per batch. The poster alone cannot distinguish two packages.
  const resolveOriginal = images.some(image => image?.original)
    ? await (await import("../modules/creation-studio/host/creation-host.mjs")).createPublishOriginalResolver(libraryDirectory)
    : null;
  const prepared = await preparePublishMaterialsDirectory({
    targetDirectory: materialsDirectory,
    images,
    concurrency: applyWatermark ? 2 : 3,
    processImage: async ({ image: imageValue, index, nextDirectory }) => {
      const live = isPublishLivePhoto(imageValue);
      try {
        const sourceStartedAt = performance.now();
        const src = typeof imageValue === "string" ? imageValue : imageValue?.src;
        const video = String(src).match(/^\/api\/morrow\/video\/([a-f0-9]{64})\.(mp4|mov|m4v|webm|ogv)$/i);
        const original = imageValue?.original ? await resolveOriginal(imageValue) : null;
        const image = original || (video
          ? { filePath: libraryPath("videos", video[1] + "." + video[2]), extension: "." + video[2] }
          : await readImageSource(imageValue));
        const extension = String(image.extension || "").toLowerCase();
        if (!/^\.(jpe?g|jpe|png|webp|gif|tiff?|heic|heif|avif|bmp|livp|libp)$/.test(extension) && !video) {
          throw new Error("不支持此原件格式，请重新选择原件");
        }
        if (live !== /^\.(livp|libp)$/.test(extension)) throw new Error("来源格式不匹配，请重新关联原件");
        const sourceBytes = original?.bytes || await imageSourceByteLength(image);
        const stem = String(index + 1).padStart(2, "0");
        const sourcePath = path.join(nextDirectory, stem + extension);
        stageTimings.sourceMs += performance.now() - sourceStartedAt;

        const writeStartedAt = performance.now();
        if (image.filePath) await fs.copyFile(image.filePath, sourcePath, fs.constants.COPYFILE_EXCL);
        else await fs.writeFile(sourcePath, image.buffer, { flag: "wx" });
        const copied = await fingerprintLibraryFile(sourcePath);
        const digest = original?.sha256 || video?.[1] || (image.storedFile || "").match(/^([a-f0-9]{64})\./)?.[1];
        if (!sourceBytes || copied.bytes !== sourceBytes || (digest && copied.sha256 !== digest)) {
          throw new Error("原件内容校验失败，请重新关联原图或 Live 原包");
        }
        stageTimings.writeMs += performance.now() - writeStartedAt;
        // Both destinations use the same full-resolution image and preview
        // preset. Only movie streams bypass the active watermark.
        let marked;
        if (applyWatermark && !video) {
          const started = performance.now();
          marked = await watermarkStagedPhoto(sourcePath, watermark, {
            resolveImagePath: source => resolveWatermarkImagePath(source, libraryDirectory),
            temporaryRoot: path.join(stagingRoot, "watermarks"),
          });
          stageTimings.transformMs += performance.now() - started;
        }
        const bundleStarted = performance.now();
        let fileName = stem + extension;
        if (iphone && live) {
          fileName = stem + ".pvt";
          await writeIphoneLivePackage(sourcePath, path.join(nextDirectory, fileName));
          await fs.unlink(sourcePath);
        }
        stageTimings.writeMs += performance.now() - bundleStarted;
        return { fileName, sourceBytes, outputBytes: marked?.outputBytes ?? copied.bytes, transformed: Boolean(marked),
          width: marked?.width ?? 0, height: marked?.height ?? 0 };
      } catch (error) {
        const label = live ? " Live 照片原包" : "原图";
        throw new Error(`第 ${index + 1} 张${label}归集失败：${error.message}`, { cause: error });
      }
    },
    writeAncillaryFiles: iphone ? validateIphoneBatch : undefined,
    onImageComplete: async ({ completed }) => {
      await onProgress({
        current: completed,
        total: progressTotal,
        message: `正在归集图片 ${completed}/${imageCount}`,
      });
    },
    onCleanupDeferred: ({ directory: deferredDirectory, error }) => {
      console.warn("[MORROW publish] previous folder cleanup deferred:", deferredDirectory, error?.code || error?.message || error);
    },
  });
  const imageOutputs = prepared.imageOutputs;
  const imagePaths = imageOutputs.map((output) => path.join(materialsDirectory, output.fileName));

  // Keep the legacy internal staging contract for diagnostics and clipboard
  // metadata, but never store a second copy of the complete image set there.
  const metadataStartedAt = performance.now();
  await preparePublishMaterialsDirectory({
    targetDirectory: directory,
    images: [],
    processImage: async () => null,
    writeAncillaryFiles: async (nextDirectory) => {
      await Promise.all([
        fs.writeFile(path.join(nextDirectory, "文案.txt"), String(payload.text || ""), "utf8"),
        fs.writeFile(path.join(nextDirectory, "内容.json"), JSON.stringify({
          postId: payload.postId, date: payload.date, text: payload.text, metadata: payload.metadata,
          preparedAt,
          imageFiles: imageOutputs.map((output) => output.fileName),
          destination: iphone ? "iphone" : "originals",
          imageOutputs,
        }, null, 2), "utf8"),
      ]);
    },
  }).catch((error) => {
    console.warn("[MORROW publish] metadata refresh failed:", error?.message || error);
  });
  const metadataMs = performance.now() - metadataStartedAt;

  await onProgress({ current: imageCount + 1, total: progressTotal, message: "正在完成发布素材" });
  const finder = iphone && payload.desktopShare ? { scheduled: false } : schedulePublishMaterialsFinderEffects(materialsDirectory, imagePaths, reveal);
  const timings = {
    ...prepared.timings,
    sourceMs: Math.round(stageTimings.sourceMs * 100) / 100,
    transformMs: Math.round(stageTimings.transformMs * 100) / 100,
    writeMs: Math.round(stageTimings.writeMs * 100) / 100,
    ensureMs: Math.round(ensureMs * 100) / 100,
    metadataMs: Math.round(metadataMs * 100) / 100,
    responseMs: Math.round((performance.now() - requestStartedAt) * 100) / 100,
  };
  console.info("[MORROW publish] prepared", {
    imageCount,
    transformedCount: imageOutputs.filter((output) => output.transformed).length,
    maxConcurrency: prepared.maxConcurrency,
    timings,
  });
  await onProgress({ current: progressTotal, total: progressTotal, message: iphone ? "iPhone 投送文件已准备好" : "发布素材准备完成" });
  return {
    directory,
    materialsDirectory,
    imagePaths,
    writtenImageCount: imagePaths.length,
    finder,
    maxConcurrency: prepared.maxConcurrency,
    timings,
  };
}

async function streamPublishStaging(response, payload) {
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Accel-Buffering", "no");
  const writeEvent = (event) => response.write(`${JSON.stringify(event)}\n`);
  try {
    const result = await replacePublishStaging(payload, true, async (progress) => {
      writeEvent({ type: "progress", ...progress });
    });
    writeEvent({ type: "result", result });
  } catch (error) {
    writeEvent({ type: "error", error: error.message || "发布归集失败" });
  } finally {
    response.end();
  }
}

async function readMacSystemStatus() {
  let battery = null;
  let wifiConnected = false;
  let signalBars = 0;
  try {
    const { stdout } = await execFileAsync("/usr/bin/pmset", ["-g", "batt"]);
    battery = Number(stdout.match(/(\d+)%/)?.[1] ?? NaN);
    if (Number.isNaN(battery)) battery = null;
  } catch { battery = null; }
  if (battery == null) battery = stableDesktopBatteryFallback();
  try {
    const { stdout } = await execFileAsync("/usr/sbin/system_profiler", ["SPAirPortDataType", "-json"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    const interfaces = JSON.parse(stdout).SPAirPortDataType?.flatMap((item) => item.spairport_airport_interfaces || []) || [];
    const active = interfaces.find((item) => item.spairport_status_information === "spairport_status_connected");
    wifiConnected = Boolean(active);
    const rssi = Number(active?.spairport_current_network_information?.spairport_signal_noise?.match(/-?\d+/)?.[0]);
    signalBars = !wifiConnected || Number.isNaN(rssi) ? 0 : rssi >= -60 ? 4 : rssi >= -67 ? 3 : rssi >= -75 ? 2 : 1;
  } catch { wifiConnected = false; signalBars = 0; }
  return { battery, charging: false, lowPowerMode: false, online: wifiConnected, wifiConnected, signalBars };
}

function fontWeightFromStyle(value = "") {
  const style = String(value).toLowerCase();
  if (/ultra.?light|extra.?light|极细|超细/.test(style)) return 100;
  if (/thin|纤细/.test(style)) return 200;
  if (/light|细体|细字/.test(style)) return 300;
  if (/medium|中黑|中等/.test(style)) return 500;
  if (/semi.?bold|demi.?bold|中粗/.test(style)) return 600;
  if (/extra.?bold|ultra.?bold|特粗|超粗/.test(style)) return 800;
  if (/black|heavy|黑体|重体/.test(style)) return 900;
  if (/bold|粗体/.test(style)) return 700;
  return 400;
}

async function readSystemFontCatalog() {
  if (systemFontCatalogPromise) return systemFontCatalogPromise;
  systemFontCatalogPromise = (async () => {
    if (process.platform !== "darwin") return [];
    const { stdout } = await execFileAsync("/usr/sbin/system_profiler", ["SPFontsDataType", "-json"], {
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const groups = new Map();
    for (const file of JSON.parse(stdout).SPFontsDataType || []) {
      for (const face of file.typefaces || []) {
        if (face.enabled === "no" || face.valid === "no" || !face.family) continue;
        const family = String(face.family);
        const styleLabel = String(face.style || "常规体");
        const record = {
          label: styleLabel,
          fullName: String(face.fullname || face._name || family),
          postscriptName: String(face._name || face.fullname || family),
          fontPath: String(file.path || ""),
          weight: fontWeightFromStyle(styleLabel),
          style: /italic|oblique|斜体/i.test(`${styleLabel} ${face.fullname || ""} ${face._name || ""}`) ? "italic" : "normal",
        };
        if (!groups.has(family)) groups.set(family, []);
        const faces = groups.get(family);
        if (!faces.some((item) => item.postscriptName === record.postscriptName)) faces.push(record);
      }
    }
    return [...groups.entries()]
      .map(([family, faces]) => ({ family, faces: faces.sort((a, b) => a.weight - b.weight || a.style.localeCompare(b.style)) }))
      .sort((a, b) => a.family.localeCompare(b.family, "zh-CN"));
  })().catch((error) => {
    systemFontCatalogPromise = null;
    throw error;
  });
  return systemFontCatalogPromise;
}

export function warmMorrowHost() {
  return Promise.allSettled([
    ensureNativeImagePicker(),
  ]);
}

export function createMorrowApiMiddleware({ licenseService: injectedLicenseService } = {}) {
  const licenseService = injectedLicenseService || morrowLicenseService;
  return async (request, response, next) => {
        try {
          const requestUrl = new URL(request.url, "http://127.0.0.1");
          const pathname = requestUrl.pathname;
          if (request.method === "GET" && pathname === "/api/system-status") return sendJson(response, 200, process.platform === "darwin" ? await readMacSystemStatus() : { battery: null, online: true, wifiConnected: true, signalBars: 3 });
          if (request.method === "GET" && pathname === "/api/font-file") {
            const requestedPath = String(requestUrl.searchParams.get("path") || "");
            const fonts = await readSystemFontCatalog();
            const allowedPaths = new Set(fonts.flatMap((font) => (font.faces || []).map((face) => face.fontPath).filter(Boolean)));
            if (!allowedPaths.has(requestedPath)) throw new Error("字体文件不在 MORROW 已读取的系统字体目录中");
            const buffer = await fs.readFile(requestedPath);
            const extension = path.extname(requestedPath).toLowerCase();
            response.statusCode = 200;
            response.setHeader("Content-Type", extension === ".woff2" ? "font/woff2" : extension === ".woff" ? "font/woff" : extension === ".otf" ? "font/otf" : extension === ".ttc" ? "font/collection" : "font/ttf");
            response.setHeader("Cache-Control", "private, max-age=86400");
            response.end(buffer);
            return;
          }
          if (request.method === "POST" && pathname === "/api/watermark-preview-layout") {
            await requireValidMorrowLicense(licenseService);
            const payload = await readJsonRequest(request);
            return sendJson(response, 200, await renderMorrowWatermarkPreviewPayload(
              payload.settings,
              payload.width,
              payload.height,
              resolveWatermarkImagePath,
            ));
          }
          if (request.method === "POST" && pathname === "/api/watermark-preview-vector") {
            await requireValidMorrowLicense(licenseService);
            const payload = await readJsonRequest(request);
            return sendJson(response, 200, await renderMorrowWatermarkVectorPreviewPayload(
              payload.settings,
              payload.width,
              payload.height,
              resolveWatermarkImagePath,
            ));
          }
          if (request.method === "GET" && pathname === "/api/morrow/license-status") return sendJson(response, 200, await licenseService.check());
          if (request.method === "POST" && pathname === "/api/morrow/license-activate") {
            const result = await licenseService.activate((await readJsonRequest(request)).token);
            return sendJson(response, 200, result);
          }
          if (request.method === "GET" && pathname === "/api/morrow/license-admin") {
            return sendJson(response, 200, {
              deviceCode: (await licenseService.deviceInfo()).display,
              records: await licenseService.listIssued(),
            });
          }
          if (request.method === "POST" && pathname === "/api/morrow/license-admin-issue") {
            const record = await licenseService.issue(await readJsonRequest(request));
            return sendJson(response, 200, { record, records: await licenseService.listIssued() });
          }
          if (request.method === "POST" && pathname === "/api/morrow/license-admin-revoke") {
            const result = await licenseService.revoke(await readJsonRequest(request));
            return sendJson(response, 200, { ...result, records: await licenseService.listIssued() });
          }
          if (pathname.startsWith("/api/morrow/")) {
            await requireValidMorrowLicense(licenseService);
          }
          if (request.method === "GET" && pathname === "/api/morrow/fonts") return sendJson(response, 200, { fonts: await readSystemFontCatalog() });
          if (request.method === "GET" && pathname === "/api/morrow/library") {
            return sendJson(response, 200, await readCurrentLibrary(response));
          }
          if (request.method === "GET" && pathname === "/api/morrow/libraries") {
            const libraries = await listLibraries();
            return sendJson(response, 200, { root: morrowDataRoot, active: activeLibraryDirectory, sessionId: activeLibraryLoaded ? activeLibrarySessionId : "", libraries });
          }
          if (request.method === "POST" && pathname === "/api/morrow/library-create") {
            const { name } = await readJsonRequest(request);
            return sendJson(response, 200, await queueLibraryOperation(() => createLibrary(name)));
          }
          if (request.method === "POST" && pathname === "/api/morrow/library-open") return sendJson(response, 200, await openLibrary((await readJsonRequest(request)).directory, response));
          if (request.method === "POST" && pathname === "/api/morrow/library-reveal") return sendJson(response, 200, await revealLibrary((await readJsonRequest(request)).directory));
          if (request.method === "POST" && pathname === "/api/morrow/library-pick-open") return sendJson(response, 200, await pickAndOpenLibrary(response));
          if (request.method === "POST" && pathname === "/api/morrow/library-backup") return sendJson(response, 200, await createManualBackup());
          if (request.method === "POST" && pathname === "/api/morrow/library-save") {
            const payload = await readJsonRequest(request);
            await ensureLibrary();
            return sendJson(response, 200, activeLibraryResponse(await enqueueLibrarySave(payload.state || {}, payload.sessionId, payload.expectedRevision, payload.baseState)));
          }
          if (request.method === "POST" && pathname === "/api/morrow/creation-asset-import") {
            const payload = await readJsonRequest(request);
            return sendJson(response, 200, { images: await importCreationAssetImages(payload.images) });
          }
          if (request.method === "POST" && pathname === "/api/morrow/moments-media-import") {
            const payload = await readJsonRequest(request);
            return sendJson(response, 200, { media: await importMomentsMedia(payload.media) });
          }
          if (request.method === "POST" && pathname === "/api/morrow/images-pick") return sendJson(response, 200, await pickLocalImages((await readJsonRequest(request)).limit));
          if (request.method === "POST" && pathname === "/api/morrow/watermark-image-pick") return sendJson(response, 200, await pickWatermarkImage());
          if (request.method === "POST" && pathname === "/api/morrow/files-browse") return sendJson(response, 200, await browseLocalImages((await readJsonRequest(request)).directory));
          if (request.method === "POST" && pathname === "/api/morrow/images-import") {
            const payload = await readJsonRequest(request);
            return sendJson(response, 200, await importLocalImages(payload.paths, payload.limit));
          }
          if (request.method === "GET" && pathname === "/api/morrow/file-preview") {
            const filePath = await resolveImageBrowserPath(requestUrl.searchParams.get("path"), "file");
            const original = await fs.readFile(filePath);
            const isLive = /\.(livp|libp)$/i.test(filePath);
            const buffer = isLive ? await renderLibraryImagePreview(original) : original;
            response.statusCode = 200;
            response.setHeader("Content-Type", isLive ? "image/jpeg" : imageContentType(filePath));
            response.setHeader("Cache-Control", "private, max-age=300");
            response.end(buffer);
            return;
          }
          if (request.method === "GET" && pathname.startsWith("/api/morrow/media/")) {
            await resolveActiveLibraryRename();
            const fileName = path.basename(decodeURIComponent(pathname.slice("/api/morrow/media/".length)));
            const filePath = await mediaOriginalPath(fileName);
            const buffer = await fs.readFile(filePath);
            response.statusCode = 200;
            response.setHeader("Content-Type", imageContentType(fileName));
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            response.end(buffer);
            return;
          }
          if (request.method === "GET" && pathname.startsWith("/api/morrow/live-photo/")) {
            await resolveActiveLibraryRename();
            const hash = pathname.slice("/api/morrow/live-photo/".length);
            if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Live 动态内容引用无效");
            await serveMediaFile(request, response, resolveLibraryAssetPath(activeLibraryDirectory, libraryLiveVideoRef(hash)), "video/mp4");
            return;
          }
          if (request.method === "GET" && pathname.startsWith("/api/morrow/video/")) {
            await resolveActiveLibraryRename();
            const fileName = path.basename(decodeURIComponent(pathname.slice("/api/morrow/video/".length)));
            if (!videoExtensions.has(path.extname(fileName).toLowerCase()) || fileName !== path.basename(fileName)) throw new Error("视频资源引用无效");
            const filePath = libraryPath("videos", fileName);
            const buffer = await fs.readFile(filePath);
            response.statusCode = 200;
            response.setHeader("Content-Type", videoContentType(fileName));
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            response.end(buffer);
            return;
          }
          if (request.method === "GET" && pathname.startsWith("/api/morrow/thumbnail/")) {
            await resolveActiveLibraryRename();
            const fileName = path.basename(decodeURIComponent(pathname.slice("/api/morrow/thumbnail/".length)));
            const buffer = await fs.readFile(await ensureMediaThumbnail(fileName));
            response.statusCode = 200;
            response.setHeader("Content-Type", "image/webp");
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            response.end(buffer);
            return;
          }
          if (request.method === "GET" && pathname.startsWith("/api/morrow/watermark-media/")) {
            await resolveActiveLibraryRename();
            const fileName = path.basename(decodeURIComponent(pathname.slice("/api/morrow/watermark-media/".length)));
            if (!watermarkImageExtensions.has(path.extname(fileName).toLowerCase())) throw new Error("不支持的图形水印格式");
            const filePath = libraryPath("watermark-assets", fileName);
            const buffer = await fs.readFile(filePath);
            response.statusCode = 200;
            response.setHeader("Content-Type", imageContentType(fileName));
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            response.end(buffer);
            return;
          }
          if (request.method === "POST" && pathname === "/api/morrow/watermark-export") return sendJson(response, 200, await exportWatermarkedImages(await readJsonRequest(request)));
          if (request.method === "POST" && pathname === "/api/morrow/publish-staging-open-progress") return streamPublishStaging(response, await readJsonRequest(request));
          if (request.method === "POST" && pathname === "/api/morrow/publish-staging-open") return sendJson(response, 200, await replacePublishStaging(await readJsonRequest(request), true));
          next();
        } catch (error) {
          if (error.code === "MORROW_LICENSE_INVALID" || error.status === 423) {
            return sendJson(response, 423, { error: error.message || "MORROW 授权已失效", license: error.license });
          }
          if (error.code === "LIBRARY_REVISION_CONFLICT" || error.status === 409) {
            return sendJson(response, 409, { error: error.message || "Library 版本冲突", code: error.code || "LIBRARY_REVISION_CONFLICT" });
          }
          sendJson(response, 500, { error: error.message || "MORROW 本地服务失败" });
        }
      };
}
