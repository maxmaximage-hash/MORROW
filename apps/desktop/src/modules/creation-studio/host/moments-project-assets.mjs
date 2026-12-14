import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  detectEagleFileProvenance,
  isCanonicalLibraryAsset,
  libraryAssetId,
  storeLibraryImageBuffer,
  verifyLibraryAsset,
} from "../../shared/media/library-image-store.mjs";

export const MOMENTS_ASSET_SCHEMA_VERSION = 1;
const profileImageFields = ["avatar", "avatarOriginal", "cover", "coverOriginal"];
const profileSourceFields = profileImageFields.map((field) => `${field}Source`);
const runtimeImageFields = new Set(["src", "thumbSrc", "thumbVersion", "masterRef", "thumbnail", "mimeType", "width", "height", "bytes"]);

function digest(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function canonicalRef(value) {
  const hash = String(value?.hash || "");
  const assetId = String(value?.assetId || "");
  return /^[a-f0-9]{64}$/.test(hash) && assetId === libraryAssetId(hash)
    ? { assetId, hash, ...(value.original ? { original: value.original } : {}), ...(value.livePhoto ? { mediaType: "live-photo", livePhoto: persistedLivePhoto(value.livePhoto) } : {}) }
    : null;
}

function persistedLivePhoto(livePhoto) {
  const value = clone(livePhoto);
  if (value?.video) delete value.video.src;
  return value;
}

function hydratedLivePhoto(livePhoto, assetUrl) {
  if (!/^[a-f0-9]{64}$/.test(String(livePhoto?.video?.hash || ""))) return undefined;
  return { ...livePhoto, video: { ...livePhoto.video, src: assetUrl(livePhoto.video.hash, "live") } };
}

function provenanceFrom(value = {}) {
  const result = {};
  for (const key of ["sourceId", "libraryIdentity", "eagleItemId", "fingerprint", "sourceUrl", "sourcePath", "sourceName"]) {
    if (String(value?.[key] || "").trim()) result[key] = String(value[key]).trim();
  }
  return result;
}

function sourceUsesHash(source, hash) {
  return String(source || "").includes(hash);
}

function canonicalRefFromLibraryAssetSource(source) {
  const match = String(source || "").match(/^\/api\/morrow\/creation\/library-assets\/[a-f0-9]{32}\/(?:master|thumbnail)\/([a-f0-9]{64})(?:[?#].*)?$/);
  return match ? { assetId: libraryAssetId(match[1]), hash: match[1] } : null;
}

export function dataUrlBuffer(value) {
  const match = String(value || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/);
  return match ? Buffer.from(match[1], "base64") : null;
}

function persistedImageShape(image, reference) {
  const result = {};
  for (const [key, value] of Object.entries(image || {})) {
    if (runtimeImageFields.has(key) || key === "assetId" || key === "hash") continue;
    result[key] = value;
  }
  if (result.livePhoto) result.livePhoto = persistedLivePhoto(result.livePhoto);
  return { ...result, ...reference };
}

function semanticProject(project) {
  const value = clone(project);
  delete value.assetSchemaVersion;
  delete value.__morrowLegacyUpgrade;
  delete value.__morrowReadOnlySource;
  if (value.profile && typeof value.profile === "object") {
    for (const field of profileImageFields) {
      delete value.profile[field];
      delete value.profile[`${field}Asset`];
    }
    for (const field of profileSourceFields) delete value.profile[field];
  }
  for (const post of value.posts || []) {
    for (const image of post?.images || []) {
      for (const field of [...runtimeImageFields, "assetId", "hash"]) delete image[field];
      if (image.livePhoto) image.livePhoto = persistedLivePhoto(image.livePhoto);
    }
  }
  return value;
}

export function projectImageCount(project) {
  return (project.posts || []).reduce((sum, post) => sum + (Array.isArray(post?.images) ? post.images.length : 0), 0);
}

export function projectContainsPersistedBase64(project) {
  return /"(?:src|thumbSrc|avatar|avatarOriginal|cover|coverOriginal)"\s*:\s*"data:image\//.test(JSON.stringify(project));
}

export async function persistMomentsProjectAssets(project, {
  libraryDirectory,
  resolveSource,
  onAssetStored,
} = {}) {
  const stored = clone(project);
  const resolve = resolveSource || (async (source) => {
    const buffer = dataUrlBuffer(source);
    if (!buffer) throw new Error("图片来源无法写入 Library");
    return buffer;
  });
  const storedAssets = [];
  const storeSource = async (source, kind, provenance, existing, options = {}) => {
    if (existing && sourceUsesHash(source, existing.hash)) return existing;
    const buffer = await resolve(source);
    const asset = await storeLibraryImageBuffer({
      libraryDirectory,
      buffer,
      kind,
      provenance,
      preserveOriginal: Boolean(options.preserveOriginal),
      originalDescriptor: options.originalDescriptor || null,
    });
    storedAssets.push(asset);
    await onAssetStored?.(asset, storedAssets.length);
    return canonicalRef(asset);
  };
  stored.assetSchemaVersion = MOMENTS_ASSET_SCHEMA_VERSION;
  delete stored.__morrowLegacyUpgrade;
  delete stored.__morrowReadOnlySource;
  if (stored.profile && typeof stored.profile === "object") {
    for (const field of profileImageFields) {
      const source = stored.profile[field];
      const assetField = `${field}Asset`;
      const sourceMeta = stored.profile[`${field}Source`] && typeof stored.profile[`${field}Source`] === "object"
        ? stored.profile[`${field}Source`]
        : {};
      const candidates = [canonicalRef(sourceMeta), canonicalRef(stored.profile[assetField]), canonicalRefFromLibraryAssetSource(source)].filter(Boolean);
      const existing = candidates.find((reference) => !source || sourceUsesHash(source, reference.hash)) || null;
      const detected = detectEagleFileProvenance(sourceMeta.sourcePath);
      const sourceProvenance = { ...sourceMeta, ...detected };
      const externalOriginal = field.endsWith("Original") && detected
        ? { storage: "external", ...detected, profileKey: field.replace(/Original$/, "") }
        : null;
      const preserveOriginal = field.endsWith("Original") && !externalOriginal;
      if (source) {
        stored.profile[assetField] = await storeSource(
          source,
          field.startsWith("avatar") ? "avatar" : "cover",
          provenanceFrom(sourceProvenance),
          existing,
          { preserveOriginal, originalDescriptor: externalOriginal },
        );
      }
      else if (!existing) delete stored.profile[assetField];
      delete stored.profile[field];
      delete stored.profile[`${field}Source`];
    }
  }
  for (const post of stored.posts || []) {
    const images = [];
    for (const image of Array.isArray(post?.images) ? post.images : []) {
      const source = image.src || image.thumbSrc;
      const existing = canonicalRef(image) || canonicalRefFromLibraryAssetSource(source);
      if (!source && !existing) throw new Error("项目图片缺少内容引用");
      const reference = existing && (!source || sourceUsesHash(source, existing.hash))
        ? existing
        : await storeSource(source, "content", provenanceFrom(image), existing);
      images.push(persistedImageShape(image, reference));
    }
    post.images = images;
  }
  if (projectImageCount(stored) !== projectImageCount(project)) throw new Error("迁移后图片数量发生变化");
  if (JSON.stringify(semanticProject(stored)) !== JSON.stringify(semanticProject(project))) throw new Error("迁移改变了排版、日期、文字或社交互动");
  if (projectContainsPersistedBase64(stored)) throw new Error("迁移后项目 JSON 仍含 Base64 图片");
  return { project: stored, storedAssets };
}

export function hydrateMomentsProjectAssets(project, assetUrl) {
  if (Number(project?.assetSchemaVersion) !== MOMENTS_ASSET_SCHEMA_VERSION) return project;
  const hydrated = clone(project);
  if (hydrated.profile && typeof hydrated.profile === "object") {
    for (const field of profileImageFields) {
      const reference = canonicalRef(hydrated.profile[`${field}Asset`]);
      hydrated.profile[field] = reference ? assetUrl(reference.hash, field.endsWith("Original") ? "master" : field.startsWith("avatar") ? "thumbnail" : "master") : "";
      if (reference) hydrated.profile[`${field}Source`] = { ...reference, ...(reference.livePhoto ? { livePhoto: hydratedLivePhoto(reference.livePhoto, assetUrl) } : {}) };
    }
  }
  for (const post of hydrated.posts || []) {
    for (const image of post?.images || []) {
      const reference = canonicalRef(image);
      if (!reference) throw new Error("项目图片资产引用无效");
      image.src = assetUrl(reference.hash, "master");
      image.thumbSrc = assetUrl(reference.hash, "thumbnail");
      image.thumbVersion = 3;
      if (image.livePhoto) image.livePhoto = hydratedLivePhoto(image.livePhoto, assetUrl);
    }
  }
  return hydrated;
}

async function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.next-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), { flag: "wx" });
    JSON.parse(await fs.readFile(temporaryPath, "utf8"));
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

async function immutableBackup(libraryDirectory, projectFilePath, sourceBuffer, sourceHash) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const parentDirectory = path.join(libraryDirectory, "backups", "migrations", path.basename(projectFilePath, ".json"));
  await fs.mkdir(parentDirectory, { recursive: true });
  const directory = path.join(parentDirectory, stamp);
  await fs.mkdir(directory, { recursive: false });
  const backupPath = path.join(directory, "original.json");
  await fs.writeFile(backupPath, sourceBuffer, { flag: "wx" });
  const backupBuffer = await fs.readFile(backupPath);
  if (backupBuffer.length !== sourceBuffer.length || digest(backupBuffer) !== sourceHash) throw new Error("原始备份校验失败");
  await fs.chmod(backupPath, 0o444).catch(() => {});
  await writeJsonAtomic(path.join(directory, "backup-manifest.json"), {
    schemaVersion: 1,
    sourcePath: path.relative(libraryDirectory, projectFilePath),
    bytes: sourceBuffer.length,
    sha256: sourceHash,
    createdAt: new Date().toISOString(),
    immutable: true,
  });
  return backupPath;
}

export async function migrateMomentsProjectFile({
  libraryDirectory,
  projectFilePath,
  expectedSha256 = "",
  onAssetStored,
} = {}) {
  const sourceBuffer = await fs.readFile(projectFilePath);
  const sourceHash = digest(sourceBuffer);
  if (expectedSha256 && sourceHash !== expectedSha256) throw new Error(`项目基线 SHA-256 不匹配：${sourceHash}`);
  const sourceProject = JSON.parse(sourceBuffer.toString("utf8"));
  if (Number(sourceProject.assetSchemaVersion) === MOMENTS_ASSET_SCHEMA_VERSION && !projectContainsPersistedBase64(sourceProject)) {
    const refs = [];
    for (const post of sourceProject.posts || []) for (const image of post?.images || []) refs.push(image);
    for (const field of profileImageFields) if (sourceProject.profile?.[`${field}Asset`]) refs.push(sourceProject.profile[`${field}Asset`]);
    for (const reference of refs) await verifyLibraryAsset(libraryDirectory, { ...reference, masterRef: undefined, thumbnail: undefined });
    return { migrated: false, idempotent: true, projectFilePath, beforeBytes: sourceBuffer.length, afterBytes: sourceBuffer.length, sha256: sourceHash };
  }
  const backupPath = await immutableBackup(libraryDirectory, projectFilePath, sourceBuffer, sourceHash);
  const { project, storedAssets } = await persistMomentsProjectAssets(sourceProject, {
    libraryDirectory,
    onAssetStored,
  });
  const serialized = Buffer.from(JSON.stringify(project, null, 2));
  JSON.parse(serialized.toString("utf8"));
  if (projectContainsPersistedBase64(project)) throw new Error("原子替换前发现 Base64 残留");
  const temporaryPath = `${projectFilePath}.next-migration-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    await fs.writeFile(temporaryPath, serialized, { flag: "wx" });
    const staged = await fs.readFile(temporaryPath);
    if (staged.length !== serialized.length || digest(staged) !== digest(serialized)) throw new Error("轻量 JSON 临时文件校验失败");
    await fs.rename(temporaryPath, projectFilePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
  const committed = await fs.readFile(projectFilePath);
  if (projectContainsPersistedBase64(JSON.parse(committed.toString("utf8")))) throw new Error("轻量 JSON 落盘后仍含 Base64");
  return {
    migrated: true,
    projectFilePath,
    backupPath,
    backupSha256: sourceHash,
    beforeBytes: sourceBuffer.length,
    afterBytes: committed.length,
    afterSha256: digest(committed),
    imageCount: projectImageCount(project),
    assetWrites: storedAssets.length,
    uniqueHashes: [...new Set(storedAssets.map((asset) => asset.hash))].length,
  };
}
