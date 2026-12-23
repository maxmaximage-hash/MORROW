import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createLivePhotoVideoPreview, readLivePhotoPackage } from "./live-photo-package.mjs";

// The production host already loads the shared watermark renderer. Reuse its
// exact Sharp runtime so Electron never loads two libvips dylibs in one process.
const require = createRequire(import.meta.url);
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharp = watermarkRuntimeRequire("sharp");
const execFileAsync = promisify(execFile);

export const LIBRARY_IMAGE_SCHEMA_VERSION = 1;
export const LIBRARY_MASTER_MAX_EDGE = 2048;
export const LIBRARY_MASTER_JPEG_QUALITY = 88;
export const LIBRARY_THUMB_MAX_EDGE = 512;
export const LIBRARY_THUMB_WEBP_QUALITY = 82;

const sha256Pattern = /^[a-f0-9]{64}$/;
const lockStaleMs = 2 * 60 * 1000;
const lockWaitMs = 10 * 1000;

export function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function libraryAssetId(hash) {
  if (!sha256Pattern.test(String(hash || ""))) throw new Error("图片内容哈希无效");
  return `sha256:${hash}`;
}

export function libraryMasterRef(hash) {
  return `assets/sha256/${hash.slice(0, 2)}/${hash}.jpg`;
}

export function libraryThumbnailRef(hash) {
  return `derivatives/thumbnails/${hash.slice(0, 2)}/${hash}.webp`;
}

export function libraryLiveVideoRef(hash) {
  if (!sha256Pattern.test(String(hash || ""))) throw new Error("Live Photo 动态资源引用无效");
  return `derivatives/live-photos/${hash.slice(0, 2)}/${hash}.mp4`;
}

export function isCanonicalLibraryAsset(value) {
  const hash = String(value?.hash || "");
  return sha256Pattern.test(hash) && value?.assetId === libraryAssetId(hash);
}

function safeLibraryPath(libraryDirectory, relativePath) {
  const root = path.resolve(String(libraryDirectory || ""));
  if (!root.endsWith(".library")) throw new Error("图片只能存入 MORROW 顶层 .library");
  const normalized = String(relativePath || "").replaceAll("\\", "/");
  if (!normalized || path.isAbsolute(normalized) || normalized.split("/").includes("..")) throw new Error("图片资源引用越界");
  const resolved = path.resolve(root, normalized);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error("图片资源引用越界");
  return resolved;
}

export function resolveLibraryAssetPath(libraryDirectory, relativePath) {
  return safeLibraryPath(libraryDirectory, relativePath);
}

/**
 * Return the immutable original descriptor recorded for a canonical asset.
 * Profile assets persist only their asset id/hash in the project JSON; the
 * original descriptor (including Eagle provenance) lives in the Library
 * index alongside the asset. Delivery uses this adapter to resolve both
 * profile pictures and post images through one source-of-truth path.
 */
export async function readLibraryAssetOriginal(libraryDirectory, assetReference) {
  const hash = String(assetReference?.hash || "").trim();
  const assetId = String(assetReference?.assetId || "").trim();
  if (!sha256Pattern.test(hash) || assetId !== libraryAssetId(hash)) throw new Error("图片资产引用无效");
  const indexPath = safeLibraryPath(libraryDirectory, "assets/index.json");
  const index = await fs.readFile(indexPath, "utf8").then(JSON.parse).catch((error) => {
    if (error?.code === "ENOENT") return { assets: {} };
    throw error;
  });
  const asset = index.assets?.[hash];
  if (!asset || !isCanonicalLibraryAsset(asset)) throw new Error("图片资产记录不存在");
  const originals = Array.isArray(asset.originals) ? asset.originals : (asset.original ? [asset.original] : []);
  const profileKey = String(assetReference?.profileAssetKey || assetReference?.profileKey || "").trim();
  const valid = (item) => item && sha256Pattern.test(String(item.sha256 || "")) && Number.isSafeInteger(item.bytes) && item.bytes > 0;
  const originalHash = String(assetReference?.original?.sha256 || assetReference?.originalSha256 || "").trim();
  const matchesOriginal = (item) => valid(item) && item.sha256 === originalHash
    && (!assetReference?.original?.extension || item.extension === assetReference.original.extension)
    && (!assetReference?.original?.ref || item.ref === assetReference.original.ref);
  // A still poster may belong to more than one Live Photo. An explicit
  // original identity must never silently resolve to another archive.
  const original = originalHash
    ? originals.find((item) => matchesOriginal(item) && (!profileKey || String(item.profileKey || "") === profileKey)) || originals.find(matchesOriginal)
    : (profileKey ? originals.find((item) => valid(item) && String(item.profileKey || "") === profileKey) : null) || originals.find(valid);
  if (!original) throw new Error("此图片尚未关联可核验的原图，请重新关联原图");
  return original;
}

/**
 * Eagle's file drop exposes the image inside `<item-id>.info`.  The item id
 * survives a rename of the image and a move between Eagle folders, while the
 * absolute file name does not.  This is deliberately a filesystem adapter;
 * MORROW does not call Eagle's API or depend on the Eagle application.
 */
export function detectEagleFileProvenance(sourcePath) {
  const resolved = path.resolve(String(sourcePath || ""));
  const match = resolved.match(/^(.*\.library)[\\/]images[\\/]([^\\/]+)\.info[\\/]([^\\/]+)$/i);
  if (!match) return null;
  return {
    sourceId: "eagle.file-drop.v1",
    libraryIdentity: match[1],
    eagleItemId: match[2],
    sourcePath: resolved,
    sourceName: match[3],
  };
}

async function writeVerifiedAtomic(filePath, buffer, expectedHash = "") {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const current = await fs.readFile(filePath).catch(() => null);
  if (current) {
    if (!expectedHash || sha256(current) === expectedHash) return { created: false, bytes: current.length };
    throw new Error(`内容寻址图片校验失败：${path.basename(filePath)}`);
  }
  const temporaryPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.next-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    await fs.writeFile(temporaryPath, buffer, { flag: "wx" });
    const staged = await fs.readFile(temporaryPath);
    if (staged.length !== buffer.length || (expectedHash && sha256(staged) !== expectedHash)) throw new Error("图片临时文件校验失败");
    await fs.rename(temporaryPath, filePath).catch(async (error) => {
      if (error?.code !== "EEXIST") throw error;
    });
    const committed = await fs.readFile(filePath);
    if (committed.length !== buffer.length || (expectedHash && sha256(committed) !== expectedHash)) throw new Error("图片原子落盘校验失败");
    return { created: true, bytes: committed.length };
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

async function acquireIndexLock(libraryDirectory) {
  const lockPath = safeLibraryPath(libraryDirectory, "locks/library-assets.lock");
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + lockWaitMs;
  while (Date.now() < deadline) {
    try {
      const handle = await fs.open(lockPath, "wx");
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      return async () => {
        await handle.close().catch(() => {});
        await fs.unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const stat = await fs.stat(lockPath).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > lockStaleMs) await fs.unlink(lockPath).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 40 + Math.floor(Math.random() * 80)));
    }
  }
  throw new Error("Library 图片索引正在被其他设备更新，请稍后重试");
}

async function writeJsonAtomic(filePath, value) {
  const buffer = Buffer.from(JSON.stringify(value, null, 2));
  const temporaryPath = `${filePath}.next-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(temporaryPath, buffer, { flag: "wx" });
    JSON.parse(await fs.readFile(temporaryPath, "utf8"));
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

function normalizeProvenance(value = {}) {
  const record = {};
  for (const key of ["sourceId", "libraryIdentity", "eagleItemId", "fingerprint", "sourceUrl", "sourcePath", "sourceName"]) {
    if (String(value?.[key] || "").trim()) record[key] = String(value[key]).trim();
  }
  return record;
}

function sameOriginalRecord(left, right) {
  if (!left || !right || left.sha256 !== right.sha256 || left.extension !== right.extension) return false;
  const leftRef = String(left.ref || "");
  const rightRef = String(right.ref || "");
  if (leftRef || rightRef) return leftRef === rightRef && String(left.storage || "") === String(right.storage || "");
  const leftItem = String(left.eagleItemId || "");
  const rightItem = String(right.eagleItemId || "");
  if (leftItem || rightItem) return leftItem === rightItem && String(left.libraryIdentity || "") === String(right.libraryIdentity || "");
  return true;
}

async function updateAssetIndex(libraryDirectory, asset, provenance = {}) {
  const release = await acquireIndexLock(libraryDirectory);
  try {
    const indexPath = safeLibraryPath(libraryDirectory, "assets/index.json");
    const existing = await fs.readFile(indexPath, "utf8").then(JSON.parse).catch(() => ({ schemaVersion: LIBRARY_IMAGE_SCHEMA_VERSION, assets: {} }));
    const previous = existing.assets?.[asset.hash] || {};
    const provenanceRecord = normalizeProvenance(provenance);
    const provenanceItems = [...(Array.isArray(previous.provenance) ? previous.provenance : [])];
    if (Object.keys(provenanceRecord).length && !provenanceItems.some((item) => JSON.stringify(item) === JSON.stringify(provenanceRecord))) provenanceItems.push(provenanceRecord);
    // Different originals (metadata, format or resolution) can produce the
    // same preview master. Preserve all source identities instead of letting
    // the last import silently become the source of every existing image.
    const originals = [...(previous.originals || (previous.original ? [previous.original] : []))];
    if (asset.original && !originals.some((item) => sameOriginalRecord(item, asset.original))) originals.push(asset.original);
    const indexedAsset = { ...previous, ...asset, provenance: provenanceItems, ...(originals.length ? { originals } : {}) };
    if (!asset.livePhoto) {
      delete indexedAsset.livePhoto;
      delete indexedAsset.mediaType;
    }
    const next = {
      schemaVersion: LIBRARY_IMAGE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      assets: {
        ...(existing.assets || {}),
        [asset.hash]: indexedAsset,
      },
    };
    await writeJsonAtomic(indexPath, next);
  } finally {
    await release();
  }
}

function isLikelyHeif(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.toString("ascii", 4, 8) !== "ftyp") return false;
  const brands = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);
  if (brands.has(buffer.toString("ascii", 8, 12))) return true;
  for (let offset = 16; offset + 4 <= Math.min(buffer.length, 128); offset += 4) {
    if (brands.has(buffer.toString("ascii", offset, offset + 4))) return true;
  }
  return false;
}

export async function normalizeHeifForSharp(sourceBuffer) {
  // Some iPhone HEIC files contain auxiliary image references that the
  // bundled libheif rejects. macOS ImageIO can decode those files and emits
  // a full-resolution JPEG that Sharp can then standardize normally.
  if (process.platform !== "darwin" || !isLikelyHeif(sourceBuffer)) return sourceBuffer;
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-heif-normalize-"));
  const sourcePath = path.join(temporaryDirectory, "source.heic");
  const outputPath = path.join(temporaryDirectory, "decoded.jpg");
  try {
    await fs.writeFile(sourcePath, sourceBuffer);
    await execFileAsync("/usr/bin/sips", [
      "-s", "format", "jpeg",
      "-s", "formatOptions", "100",
      sourcePath,
      "--out", outputPath,
    ], { maxBuffer: 1024 * 1024 });
    const converted = await fs.readFile(outputPath);
    return converted.length ? converted : sourceBuffer;
  } catch {
    // Keep Sharp's original error for genuinely corrupt or unsupported data.
    return sourceBuffer;
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

async function standardizedBuffers(sourceBuffer, maxEdge) {
  const normalizedSource = await normalizeHeifForSharp(sourceBuffer);
  const source = sharp(normalizedSource, { failOn: "error", limitInputPixels: 200_000_000 }).rotate().toColourspace("srgb");
  const metadata = await source.metadata();
  if (!metadata.width || !metadata.height) throw new Error("图片尺寸无法读取");
  const master = await source
    .clone()
    .flatten({ background: "#ffffff" })
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: LIBRARY_MASTER_JPEG_QUALITY, chromaSubsampling: "4:4:4", mozjpeg: true })
    .withMetadata({ icc: "srgb" })
    .toBuffer();
  const masterMetadata = await sharp(master).metadata();
  const thumbnail = await sharp(master)
    .resize({ width: LIBRARY_THUMB_MAX_EDGE, height: LIBRARY_THUMB_MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: LIBRARY_THUMB_WEBP_QUALITY })
    .toBuffer();
  const thumbnailMetadata = await sharp(thumbnail).metadata();
  return { master, masterMetadata, thumbnail, thumbnailMetadata };
}

/** Local file-browser preview only; never persists assets or converts motion. */
export async function renderLibraryImagePreview(buffer, kind = "content") {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("图片内容为空");
  const livePackage = await readLivePhotoPackage(buffer);
  const maxEdge = kind === "avatar" ? LIBRARY_THUMB_MAX_EDGE : LIBRARY_MASTER_MAX_EDGE;
  return (await standardizedBuffers(livePackage?.posterBuffer || buffer, maxEdge)).master;
}

export async function storeLibraryImageBuffer({
  libraryDirectory,
  buffer,
  kind = "content",
  provenance = {},
  preserveOriginal = false,
  originalDescriptor = null,
} = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("图片内容为空");
  const sourceName = String(provenance.sourceName || provenance.sourcePath || "").split(/[\\/]/).pop();
  const livePackage = await readLivePhotoPackage(buffer, { sourceName });
  const maxEdge = kind === "avatar" ? LIBRARY_THUMB_MAX_EDGE : LIBRARY_MASTER_MAX_EDGE;
  const { master, masterMetadata, thumbnail, thumbnailMetadata } = await standardizedBuffers(livePackage?.posterBuffer || buffer, maxEdge);
  const liveVideo = livePackage ? await createLivePhotoVideoPreview(livePackage.videoBuffer, livePackage.videoName) : null;
  const hash = sha256(master);
  const thumbnailHash = sha256(thumbnail);
  const masterRef = libraryMasterRef(hash);
  const thumbnailRef = libraryThumbnailRef(hash);
  await writeVerifiedAtomic(safeLibraryPath(libraryDirectory, masterRef), master, hash);
  await writeVerifiedAtomic(safeLibraryPath(libraryDirectory, thumbnailRef), thumbnail, thumbnailHash);
  const asset = {
    schemaVersion: LIBRARY_IMAGE_SCHEMA_VERSION,
    assetId: libraryAssetId(hash),
    hash,
    mimeType: "image/jpeg",
    width: masterMetadata.width,
    height: masterMetadata.height,
    bytes: master.length,
    masterRef,
    thumbnail: {
      hash: thumbnailHash,
      mimeType: "image/webp",
      width: thumbnailMetadata.width,
      height: thumbnailMetadata.height,
      bytes: thumbnail.length,
      ref: thumbnailRef,
    },
  };
  if (liveVideo) {
    const videoHash = sha256(liveVideo);
    const ref = libraryLiveVideoRef(videoHash);
    await writeVerifiedAtomic(safeLibraryPath(libraryDirectory, ref), liveVideo, videoHash);
    asset.mediaType = "live-photo";
    asset.livePhoto = {
      schemaVersion: 1,
      video: { hash: videoHash, ref, mimeType: "video/mp4", bytes: liveVideo.length },
    };
    // A browser upload has no persistent external file to return to. Keep its
    // original container, while external-source imports keep their local link.
    if (!originalDescriptor) preserveOriginal = true;
  }
  if (preserveOriginal || originalDescriptor) {
    const originalHash = sha256(buffer);
    const extension = livePackage?.extension || await originalFileExtension(buffer, sourceName);
    const ref = `assets/originals/${originalHash.slice(0, 2)}/${originalHash}${extension}`;
    asset.original = {
      ...(originalDescriptor && typeof originalDescriptor === "object" ? originalDescriptor : {}),
      sha256: originalHash,
      bytes: buffer.length,
      extension,
      sourceName: sourceName || `原图${extension}`,
      ...(provenance.sourcePath ? { sourcePath: String(provenance.sourcePath) } : {}),
    };
    if (preserveOriginal) {
      await writeVerifiedAtomic(safeLibraryPath(libraryDirectory, ref), buffer, originalHash);
      asset.original.ref = ref;
    }
    provenance = { ...provenance, fingerprint: originalHash, sourceName: asset.original.sourceName };
  }
  await updateAssetIndex(libraryDirectory, asset, provenance);
  return asset;
}

async function originalFileExtension(buffer, sourceName) {
  const namedExtension = path.extname(sourceName || "");
  if (/^\.(?:jpe?g|jpe|png|webp|gif|tiff?|heic|heif|avif|bmp|svg)$/i.test(namedExtension)) return namedExtension;
  if (isLikelyHeif(buffer)) return ".heic";
  const format = (await sharp(buffer).metadata()).format;
  const extensions = { jpeg: ".jpg", png: ".png", webp: ".webp", gif: ".gif", tiff: ".tiff", heif: ".avif", svg: ".svg" };
  if (!extensions[format]) throw new Error("无法确定原始图片格式，请重新选择带有正确扩展名的原图");
  return extensions[format];
}

export async function fingerprintLibraryFile(filePath, shouldCancel) {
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

/** Return only a verified, contained original; never fall back to a master. */
export async function resolveLibraryOriginalFile(libraryDirectory, original, { shouldCancel, realRoot: providedRealRoot, verifyContent = true } = {}) {
  const hash = String(original?.sha256 || "");
  const extension = String(original?.extension || "");
  if (!sha256Pattern.test(hash) || !/^\.[a-zA-Z0-9]{1,10}$/.test(extension)) throw new Error("原图来源记录无效，请重新关联原图");
  const expectedRef = `assets/originals/${hash.slice(0, 2)}/${hash}${extension}`;
  if (original.ref !== expectedRef || !Number.isSafeInteger(original.bytes) || original.bytes <= 0) throw new Error("原图来源记录无效，请重新关联原图");
  const filePath = safeLibraryPath(libraryDirectory, expectedRef);
  const realRoot = providedRealRoot || await fs.realpath(libraryDirectory);
  const realFile = await fs.realpath(filePath);
  if (!realFile.startsWith(`${realRoot}${path.sep}`)) throw new Error("原图资源引用越界");
  const stat = await fs.stat(realFile);
  if (!stat.isFile() || stat.size !== original.bytes) throw new Error("原图文件大小校验失败，请重新关联原图");
  if (verifyContent) {
    const actual = await fingerprintLibraryFile(realFile, shouldCancel);
    if (actual.sha256 !== hash || actual.bytes !== original.bytes) throw new Error("原图内容校验失败，请重新关联原图");
  }
  return realFile;
}

export async function verifyLibraryAsset(libraryDirectory, asset) {
  if (!isCanonicalLibraryAsset(asset)) throw new Error("项目图片资产引用无效");
  const masterRef = asset.masterRef || libraryMasterRef(asset.hash);
  const thumbnailRef = asset.thumbnail?.ref || libraryThumbnailRef(asset.hash);
  const [master, thumbnail] = await Promise.all([
    fs.readFile(safeLibraryPath(libraryDirectory, masterRef)),
    fs.readFile(safeLibraryPath(libraryDirectory, thumbnailRef)),
  ]);
  if (sha256(master) !== asset.hash) throw new Error("轻量母版内容哈希校验失败");
  if (asset.thumbnail?.hash && sha256(thumbnail) !== asset.thumbnail.hash) throw new Error("预览图内容哈希校验失败");
  if (asset.livePhoto) {
    const video = asset.livePhoto.video;
    if (!video || video.ref !== libraryLiveVideoRef(video.hash) || video.mimeType !== "video/mp4" || !Number.isSafeInteger(video.bytes) || video.bytes <= 0) throw new Error("Live Photo 动态资源引用无效");
    const content = await fs.readFile(safeLibraryPath(libraryDirectory, video.ref));
    if (content.length !== video.bytes || sha256(content) !== video.hash) throw new Error("Live Photo 动态资源内容校验失败");
  }
  return true;
}
