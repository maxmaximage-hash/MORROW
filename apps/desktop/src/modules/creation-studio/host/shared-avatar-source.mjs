import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const SHARED_AVATAR_SOURCE_ID = "gravity.eagle.avatar-source.v1";
export const SHARED_AVATAR_SOURCE_SCHEMA_VERSION = 1;
export const SHARED_AVATAR_LOCATOR_RELATIVE_PATH = path.join(
  "GravitySharedSources",
  "eagle-avatar-source",
  "v1",
  "locator.json",
);
// The user's current Eagle avatar source is on the local SSD.  Keep this
// preference explicit so discovery is deterministic when the old NAS source
// and the local source are mounted at the same time.  If the local volume is
// unavailable, normal mounted-volume discovery remains the read-only fallback.
export const SHARED_AVATAR_PREFERRED_MOUNT_ROOT = "/Volumes/max ssd 990 pro";

const SHARED_SOURCE_DIRECTORY = path.dirname(SHARED_AVATAR_LOCATOR_RELATIVE_PATH);
const KNOWN_INVALID_EAGLE_ITEM_IDS = new Set(["MRNR1FQR0ZRF9"]);
const ALLOWED_ASSET_EXTENSIONS = new Set([".avif", ".gif", ".heic", ".heif", ".jpeg", ".jpg", ".png", ".webp"]);
const AVATAR_GENDERS = new Set(["female", "male"]);

function error(message, code = "shared-avatar-invalid") {
  const result = new Error(message);
  result.code = code;
  return result;
}

function asNonEmptyString(value) {
  const result = String(value || "").trim();
  return result || "";
}

function isSha256(value) {
  return /^[a-f0-9]{64}$/i.test(asNonEmptyString(value));
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = canonicalize(value[key]);
      return result;
    }, {});
  }
  return value;
}

export function canonicalJsonSha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

function manifestPayloadForIntegrity(manifest) {
  const { integrity: _integrity, canonicalSha256: _canonicalSha256, ...payload } = manifest || {};
  return payload;
}

function manifestIntegrityValue(manifest = {}) {
  const integrity = manifest.integrity;
  if (typeof integrity === "string") return integrity.replace(/^sha256-/i, "");
  if (integrity && typeof integrity === "object") {
    return integrity.canonicalPayloadSha256 || integrity.canonicalSha256 || integrity.sha256 || integrity.value || "";
  }
  return manifest.canonicalSha256 || "";
}

export function isSafeRelativeResourceRef(value, { prefix = "" } = {}) {
  const ref = asNonEmptyString(value).replace(/\\/g, "/");
  if (!ref || path.posix.isAbsolute(ref) || ref.includes("\0")) return false;
  const normalized = path.posix.normalize(ref);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) return false;
  return !prefix || normalized === prefix || normalized.startsWith(`${prefix}/`);
}

function safePathFromRef(root, ref, options) {
  if (!isSafeRelativeResourceRef(ref, options)) throw error("共享头像资源路径不安全", "shared-avatar-unsafe-resource-ref");
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ref);
  if (!resolved.startsWith(`${resolvedRoot}${path.sep}`)) throw error("共享头像资源越界", "shared-avatar-unsafe-resource-ref");
  return resolved;
}

function assetMimeType(assetPath) {
  const extension = path.extname(assetPath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  if (extension === ".gif") return "image/gif";
  if (extension === ".avif") return "image/avif";
  if (extension === ".heic" || extension === ".heif") return "image/heic";
  return "image/jpeg";
}

function personId({ sourceId, libraryIdentity, eagleItemId }) {
  return `shared-avatar:${encodeURIComponent(sourceId)}:${encodeURIComponent(libraryIdentity)}:${encodeURIComponent(eagleItemId)}`;
}

export function createSharedAvatarPersonIdentity({ sourceId, libraryIdentity, eagleItemId }) {
  if (!asNonEmptyString(sourceId) || !asNonEmptyString(libraryIdentity) || !asNonEmptyString(eagleItemId)) {
    throw error("共享头像缺少稳定身份字段", "shared-avatar-missing-identity");
  }
  return Object.freeze({
    sourceId: asNonEmptyString(sourceId),
    libraryIdentity: asNonEmptyString(libraryIdentity),
    eagleItemId: asNonEmptyString(eagleItemId),
  });
}

function sourceIdentityKey(identity) {
  return `${identity.sourceId}\n${identity.libraryIdentity}\n${identity.eagleItemId}`;
}

function normalizeAvatarRecord(raw, manifest) {
  const source = manifest?.source && typeof manifest.source === "object" ? manifest.source : manifest;
  const sourceId = asNonEmptyString(source.sourceId);
  const libraryIdentity = asNonEmptyString(source.libraryIdentity);
  const eagleItemId = asNonEmptyString(raw?.eagleItemId || raw?.itemId);
  const identity = createSharedAvatarPersonIdentity({ sourceId, libraryIdentity, eagleItemId });
  const resource = raw?.resourceRef && typeof raw.resourceRef === "object" ? raw.resourceRef : raw?.asset && typeof raw.asset === "object" ? raw.asset : {};
  const resourceRef = asNonEmptyString(typeof raw?.resourceRef === "string" ? raw.resourceRef : resource.relativePath || raw?.asset?.resourceRef);
  const sha256 = asNonEmptyString(raw?.sha256 || raw?.asset?.sha256 || resource?.integrity?.value || resource?.integrity?.sha256);
  const gender = asNonEmptyString(raw?.gender).toLowerCase();
  const width = Number(raw?.width);
  const height = Number(raw?.height);
  const validationIssues = Array.isArray(raw?.validationIssues) ? raw.validationIssues.filter(Boolean).map(String) : [];
  const validationWarnings = validationIssues.filter((issue) => issue === "DUPLICATE_DISPLAY_NAME");
  const blockingValidationIssues = validationIssues.filter((issue) => !validationWarnings.includes(issue));
  const status = asNonEmptyString(raw?.status || "active").toLowerCase();
  const extension = path.extname(resourceRef).toLowerCase();

  if (!AVATAR_GENDERS.has(gender)) return { valid: false, reason: "invalid-gender", identity };
  if (KNOWN_INVALID_EAGLE_ITEM_IDS.has(identity.eagleItemId)) return { valid: false, reason: "known-invalid-non-avatar", identity };
  if (blockingValidationIssues.length) return { valid: false, reason: "manifest-validation-issues", identity, validationIssues: blockingValidationIssues };
  if (status !== "active") return { valid: false, reason: status === "removed" ? "removed" : status === "inactive" ? "inactive" : "invalid", identity };
  if (resource.authority && resource.authority !== sourceId) return { valid: false, reason: "resource-authority-mismatch", identity };
  if (resource.assetKey && resource.assetKey !== `sha256:${sha256}`) return { valid: false, reason: "resource-asset-key-mismatch", identity };
  if (!isSafeRelativeResourceRef(resourceRef, { prefix: "assets/sha256" })) return { valid: false, reason: "unsafe-resource-ref", identity };
  if (!ALLOWED_ASSET_EXTENSIONS.has(extension)) return { valid: false, reason: "invalid-media-type", identity };
  if (!isSha256(sha256)) return { valid: false, reason: "invalid-asset-sha256", identity };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return { valid: false, reason: "invalid-dimensions", identity };
  if (Math.max(width, height) / Math.min(width, height) > 1.65) return { valid: false, reason: "non-avatar-aspect-ratio", identity };

  return {
    valid: true,
    identity,
    id: personId(identity),
    name: asNonEmptyString(raw?.displayName) || asNonEmptyString(raw?.rawName) || asNonEmptyString(raw?.name) || "未命名",
    originalName: asNonEmptyString(raw?.rawName) || asNonEmptyString(raw?.name),
    gender,
    resourceRef,
    sha256: sha256.toLowerCase(),
    contentFingerprint: asNonEmptyString(raw?.contentFingerprint),
    width,
    height,
    sourcePlatform: asNonEmptyString(raw?.sourcePlatform),
    sourceUrl: asNonEmptyString(raw?.sourceUrl),
    validationWarnings,
  };
}

export async function validateSharedAvatarManifest(manifest, { rootDirectory, readFile = fs.readFile, previousManifestVersion = 0 } = {}) {
  if (!manifest || typeof manifest !== "object") throw error("共享头像清单不是对象");
  if (Number(manifest.schemaVersion) !== SHARED_AVATAR_SOURCE_SCHEMA_VERSION) throw error("不支持的共享头像清单版本", "shared-avatar-schema-version");
  const source = manifest.source && typeof manifest.source === "object" ? manifest.source : manifest;
  if (source.sourceId !== SHARED_AVATAR_SOURCE_ID) throw error("共享头像来源标识不匹配", "shared-avatar-source-id");
  if (!asNonEmptyString(source.libraryIdentity)) throw error("共享头像清单缺少库身份", "shared-avatar-library-identity");
  const manifestVersion = Number(manifest.manifestVersion);
  if (!Number.isSafeInteger(manifestVersion) || manifestVersion < 1) throw error("共享头像清单版本无效", "shared-avatar-manifest-version");
  if (previousManifestVersion && manifestVersion < previousManifestVersion) throw error("拒绝回退到旧共享头像清单", "shared-avatar-manifest-rollback");
  const expectedIntegrity = asNonEmptyString(manifestIntegrityValue(manifest)).toLowerCase();
  const actualIntegrity = canonicalJsonSha256(manifestPayloadForIntegrity(manifest));
  if (!isSha256(expectedIntegrity) || expectedIntegrity !== actualIntegrity) throw error("共享头像清单完整性校验失败", "shared-avatar-manifest-integrity");
  if (!rootDirectory) throw error("共享头像清单缺少资源根目录", "shared-avatar-root");

  const records = Array.isArray(manifest.records) ? manifest.records : Array.isArray(manifest.avatars) ? manifest.avatars : [];
  const seenIdentity = new Set();
  const validRecords = [];
  const invalid = [];
  const warnings = [];
  for (const raw of records) {
    let normalized;
    try {
      normalized = normalizeAvatarRecord(raw, manifest);
    } catch (cause) {
      invalid.push({ eagleItemId: asNonEmptyString(raw?.eagleItemId || raw?.itemId), reason: cause.code || "invalid-record" });
      continue;
    }
    const key = sourceIdentityKey(normalized.identity);
    if (seenIdentity.has(key)) {
      invalid.push({ eagleItemId: normalized.identity.eagleItemId, reason: "duplicate-eagle-item-id" });
      continue;
    }
    seenIdentity.add(key);
    if (!normalized.valid) {
      invalid.push({ eagleItemId: normalized.identity.eagleItemId, reason: normalized.reason, issues: normalized.validationIssues || [] });
      continue;
    }
    validRecords.push(normalized);
  }

  const duplicateFingerprints = new Set();
  const fingerprintCounts = new Map();
  for (const record of validRecords) {
    if (!record.contentFingerprint) continue;
    fingerprintCounts.set(record.contentFingerprint, (fingerprintCounts.get(record.contentFingerprint) || 0) + 1);
  }
  for (const [fingerprint, count] of fingerprintCounts) if (count > 1) duplicateFingerprints.add(fingerprint);

  const people = [];
  for (const record of validRecords) {
    if (record.contentFingerprint && duplicateFingerprints.has(record.contentFingerprint)) {
      invalid.push({ eagleItemId: record.identity.eagleItemId, reason: "duplicate-content-fingerprint" });
      continue;
    }
    const assetPath = safePathFromRef(rootDirectory, record.resourceRef, { prefix: "assets/sha256" });
    let binary;
    try {
      binary = await readFile(assetPath);
    } catch {
      invalid.push({ eagleItemId: record.identity.eagleItemId, reason: "asset-unreadable" });
      continue;
    }
    const assetSha256 = crypto.createHash("sha256").update(binary).digest("hex");
    if (assetSha256 !== record.sha256) {
      invalid.push({ eagleItemId: record.identity.eagleItemId, reason: "asset-integrity-failed" });
      continue;
    }
    people.push({
      id: record.id,
      name: record.name,
      gender: record.gender,
      avatar: `data:${assetMimeType(assetPath)};base64,${binary.toString("base64")}`,
      sourceIdentity: record.identity,
      sourceStatus: "active",
      sourceFileName: record.originalName,
      sourcePlatform: record.sourcePlatform,
      sourceUrl: record.sourceUrl,
      contentFingerprint: record.contentFingerprint,
      sourceWarnings: record.validationWarnings || [],
    });
    if (record.validationWarnings?.length) warnings.push({ eagleItemId: record.identity.eagleItemId, issues: record.validationWarnings });
  }

  return {
    sourceId: source.sourceId,
    libraryIdentity: source.libraryIdentity,
    manifestVersion,
    generatedAt: asNonEmptyString(source.generatedAt || manifest.generatedAt),
    people,
    invalid,
    warnings,
    counts: {
      total: records.length,
      active: people.length,
      invalid: invalid.length,
      removed: invalid.filter((item) => item.reason === "removed").length,
      inactive: invalid.filter((item) => item.reason === "inactive").length,
      pendingConflict: invalid.filter((item) => item.reason === "duplicate-content-fingerprint").length,
      warnings: warnings.length,
    },
  };
}

function manifestRefFromLocator(locator = {}) {
  return asNonEmptyString(locator.currentManifestRef || locator.manifestRef || locator.currentManifest || "manifests/current.json");
}

async function readJson(filePath, { readFile = fs.readFile } = {}) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

export async function discoverSharedAvatarSource({
  mountRoots,
  preferredMountRoot = process.env.MORROW_SHARED_AVATAR_MOUNT_ROOT || SHARED_AVATAR_PREFERRED_MOUNT_ROOT,
  volumeDirectory = "/Volumes",
  readdir = fs.readdir,
  readFile = fs.readFile,
} = {}) {
  let roots = Array.isArray(mountRoots) ? mountRoots.filter(Boolean) : [];
  if (!roots.length) {
    const mounts = await readdir(volumeDirectory, { withFileTypes: true }).catch(() => []);
    const discoveredRoots = mounts.filter((entry) => entry.isDirectory()).map((entry) => path.join(volumeDirectory, entry.name));
    roots = [preferredMountRoot, ...discoveredRoots].filter(Boolean);
  }
  const seenRoots = new Set();
  for (const mountRoot of roots) {
    const resolvedMountRoot = path.resolve(String(mountRoot));
    if (seenRoots.has(resolvedMountRoot)) continue;
    seenRoots.add(resolvedMountRoot);
    const rootDirectory = path.join(resolvedMountRoot, SHARED_SOURCE_DIRECTORY);
    const locatorPath = path.join(rootDirectory, "locator.json");
    let locator;
    try {
      locator = await readJson(locatorPath, { readFile });
    } catch {
      continue;
    }
    if (!locator || locator.sourceId !== SHARED_AVATAR_SOURCE_ID) continue;
    const manifestRef = manifestRefFromLocator(locator);
    if (!isSafeRelativeResourceRef(manifestRef, { prefix: "manifests" })) continue;
    return { rootDirectory, locatorPath, locator, manifestRef };
  }
  return null;
}

function cachePayload(result) {
  return {
    schemaVersion: SHARED_AVATAR_SOURCE_SCHEMA_VERSION,
    cachedAt: new Date().toISOString(),
    sourceId: result.sourceId,
    libraryIdentity: result.libraryIdentity,
    sourceRoot: result.sourceRoot || "",
    manifestVersion: result.manifestVersion,
    generatedAt: result.generatedAt,
    people: result.people,
    invalid: result.invalid,
    counts: result.counts,
    warnings: result.warnings || [],
  };
}

async function readCache(cacheFile, { readFile = fs.readFile } = {}) {
  if (!cacheFile) return null;
  try {
    const cached = await readJson(cacheFile, { readFile });
    if (cached?.schemaVersion !== SHARED_AVATAR_SOURCE_SCHEMA_VERSION || cached?.sourceId !== SHARED_AVATAR_SOURCE_ID) return null;
    if (!Array.isArray(cached.people) || !Number.isSafeInteger(Number(cached.manifestVersion))) return null;
    return cached;
  } catch {
    return null;
  }
}

async function writeCache(cacheFile, value, { mkdir = fs.mkdir, writeFile = fs.writeFile } = {}) {
  if (!cacheFile) return;
  await mkdir(path.dirname(cacheFile), { recursive: true });
  const temporaryFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temporaryFile, cacheFile);
}

function staleResult(cache, reason) {
  if (!cache) {
    return {
      state: "source-unavailable",
      sourceId: SHARED_AVATAR_SOURCE_ID,
      people: [],
      invalid: [],
      counts: { total: 0, active: 0, invalid: 0, removed: 0, inactive: 0, pendingConflict: 0 },
      reason,
    };
  }
  return {
    ...cache,
    state: "stale",
    reason,
    people: cache.people.map((person) => ({ ...person, sourceStatus: "stale" })),
  };
}

export async function loadSharedAvatarSource({ cacheFile, previousManifestVersion, ...options } = {}) {
  const cached = await readCache(cacheFile, options);
  let cachedForSource = cached;
  try {
    const discovered = await discoverSharedAvatarSource(options);
    if (!discovered) return staleResult(cached, "source-not-mounted");
    // A new source identity is allowed to start at manifest version 1. Never
    // compare its version against the previous NAS source or expose the old
    // source's cached people while the new source is being validated.
    const discoveredLibraryIdentity = asNonEmptyString(discovered.locator?.libraryIdentity);
    cachedForSource = cached?.libraryIdentity
      && discoveredLibraryIdentity
      && cached.libraryIdentity !== discoveredLibraryIdentity
      ? null
      : cached;
    const manifestPath = safePathFromRef(discovered.rootDirectory, discovered.manifestRef, { prefix: "manifests" });
    const manifest = await readJson(manifestPath, options);
    const result = await validateSharedAvatarManifest(manifest, {
      rootDirectory: discovered.rootDirectory,
      readFile: options.readFile,
      previousManifestVersion: previousManifestVersion || cachedForSource?.manifestVersion || 0,
    });
    const online = { ...result, sourceRoot: discovered.rootDirectory, state: "active" };
    await writeCache(cacheFile, cachePayload(online), options).catch(() => {});
    return online;
  } catch (cause) {
    return staleResult(cachedForSource, cause.code || "source-invalid");
  }
}

function normalizedName(value) {
  return asNonEmptyString(value).toLocaleLowerCase();
}

/**
 * Never merges legacy people automatically. A name/gender match is a migration hint only;
 * the source identity remains the only durable shared-person identity.
 */
export function annotateSharedAvatarMigration(sharedPeople = [], existingPeople = []) {
  const existingByNameGender = new Map();
  for (const person of existingPeople) {
    if (person?.sourceIdentity || !person?.id) continue;
    const key = `${normalizedName(person.name)}\n${asNonEmptyString(person.gender)}`;
    if (!key.trim()) continue;
    const matches = existingByNameGender.get(key) || [];
    matches.push(person.id);
    existingByNameGender.set(key, matches);
  }
  return sharedPeople.map((person) => {
    const key = `${normalizedName(person.name)}\n${asNonEmptyString(person.gender)}`;
    const matches = existingByNameGender.get(key) || [];
    if (matches.length > 1) return { ...person, migrationStatus: "pending-conflict", migrationCandidateIds: matches };
    if (matches.length === 1) return { ...person, migrationStatus: "pending-confirmation", migrationCandidateIds: matches };
    return { ...person, migrationStatus: "new" };
  });
}

export function sourceAvailabilityForPeople(people = [], sourceState = {}) {
  const activeIds = new Set(people.filter((person) => person?.sourceIdentity && person.sourceStatus === "active").map((person) => person.id));
  return (Array.isArray(people) ? people : []).map((person) => {
    if (!person?.sourceIdentity || activeIds.has(person.id) || sourceState.state === "stale") return person;
    return { ...person, sourceStatus: "source-unavailable", avatar: "" };
  });
}
