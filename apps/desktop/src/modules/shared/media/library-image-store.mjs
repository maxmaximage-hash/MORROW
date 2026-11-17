import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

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
  for (const key of ["sourceId", "libraryIdentity", "eagleItemId", "fingerprint", "sourceUrl"]) {
    if (String(value?.[key] || "").trim()) record[key] = String(value[key]).trim();
  }
  return record;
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
    const next = {
      schemaVersion: LIBRARY_IMAGE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      assets: {
        ...(existing.assets || {}),
        [asset.hash]: { ...previous, ...asset, provenance: provenanceItems },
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

async function normalizeHeifForSharp(sourceBuffer) {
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

export async function storeLibraryImageBuffer({
  libraryDirectory,
  buffer,
  kind = "content",
  provenance = {},
} = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("图片内容为空");
  const maxEdge = kind === "avatar" ? LIBRARY_THUMB_MAX_EDGE : LIBRARY_MASTER_MAX_EDGE;
  const { master, masterMetadata, thumbnail, thumbnailMetadata } = await standardizedBuffers(buffer, maxEdge);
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
  await updateAssetIndex(libraryDirectory, asset, provenance);
  return asset;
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
  return true;
}
