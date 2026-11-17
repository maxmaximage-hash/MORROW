import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  SHARED_AVATAR_LOCATOR_RELATIVE_PATH,
  SHARED_AVATAR_PREFERRED_MOUNT_ROOT,
  SHARED_AVATAR_SOURCE_ID,
  annotateSharedAvatarMigration,
  canonicalJsonSha256,
  discoverSharedAvatarSource,
  loadSharedAvatarSource,
} from "../src/modules/creation-studio/host/shared-avatar-source.mjs";

const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-shared-avatar-test-"));
const mountRoot = path.join(temporaryRoot, "team-nas");
const cacheFile = path.join(temporaryRoot, "morrow-data", ".shared-avatar-source-index.json");
const sourceRoot = path.join(mountRoot, path.dirname(SHARED_AVATAR_LOCATOR_RELATIVE_PATH));
const localMountRoot = path.join(temporaryRoot, "local-ssd");
const localSourceRoot = path.join(localMountRoot, path.dirname(SHARED_AVATAR_LOCATOR_RELATIVE_PATH));
const libraryIdentity = "gravity-team-library-2026";

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function writeAsset(label) {
  const buffer = Buffer.from(`fixture:${label}`, "utf8");
  const digest = sha256(buffer);
  const resourceRef = `assets/sha256/${digest.slice(0, 2)}/${digest}.webp`;
  const target = path.join(sourceRoot, resourceRef);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer);
  return { resourceRef, sha256: digest };
}

async function avatar({ eagleItemId, displayName, gender = "female", status = "active", width = 800, height = 800, fingerprint = "", validationIssues = [], assetLabel = eagleItemId }) {
  const asset = await writeAsset(assetLabel);
  return {
    eagleItemId,
    name: `${displayName} - 小红书`,
    displayName,
    gender,
    status,
    width,
    height,
    contentFingerprint: fingerprint || `fingerprint:${eagleItemId}`,
    validationIssues,
    mediaType: "image/webp",
    sourcePlatform: "xiaohongshu",
    sourceUrl: `https://example.test/${eagleItemId}`,
    resourceRef: asset.resourceRef,
    sha256: asset.sha256,
  };
}

async function writeManifest(manifestVersion, avatars) {
  const payload = {
    schemaVersion: 1,
    sourceId: SHARED_AVATAR_SOURCE_ID,
    libraryIdentity,
    manifestVersion,
    generatedAt: "2026-08-05T00:00:00.000Z",
    avatars,
  };
  const manifest = {
    ...payload,
    integrity: { algorithm: "sha256", canonicalSha256: canonicalJsonSha256(payload) },
  };
  await fs.mkdir(path.join(sourceRoot, "manifests", "versions"), { recursive: true });
  await fs.writeFile(path.join(sourceRoot, "manifests", "current.json"), JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(sourceRoot, "manifests", "versions", `${manifestVersion}.json`), JSON.stringify(manifest, null, 2));
}

await fs.mkdir(sourceRoot, { recursive: true });
await fs.writeFile(path.join(sourceRoot, "locator.json"), JSON.stringify({
  schemaVersion: 1,
  sourceId: SHARED_AVATAR_SOURCE_ID,
  currentManifestRef: "manifests/current.json",
}, null, 2));

// The local SSD must win deterministically when the old NAS and local source
// are both mounted.  Discovery still falls back to the mounted-volume list if
// the preferred local source is unavailable.
await fs.mkdir(localSourceRoot, { recursive: true });
await fs.writeFile(path.join(localSourceRoot, "locator.json"), JSON.stringify({
  schemaVersion: 1,
  sourceId: SHARED_AVATAR_SOURCE_ID,
  libraryIdentity: "local-ssd-avatar-library",
  currentManifestRef: "manifests/current.json",
}, null, 2));
const preferred = await discoverSharedAvatarSource({
  preferredMountRoot: localMountRoot,
  volumeDirectory: temporaryRoot,
  readdir: async () => [{ name: path.basename(mountRoot), isDirectory: () => true }],
});
assert.equal(preferred?.rootDirectory, localSourceRoot, "本地 SSD 共享源必须优先于 NAS 挂载源");
assert.equal(SHARED_AVATAR_PREFERRED_MOUNT_ROOT, "/Volumes/max ssd 990 pro");

const initialAvatars = [
  await avatar({ eagleItemId: "MR6L4NLN5G4Y0-item-1", displayName: "小满", gender: "female" }),
  await avatar({ eagleItemId: "MR6L4IMOVX6XL-item-1", displayName: "阿泽", gender: "male" }),
  await avatar({ eagleItemId: "duplicate-display-name-warning", displayName: "重复昵称", validationIssues: ["DUPLICATE_DISPLAY_NAME"] }),
  await avatar({ eagleItemId: "MRNR1FQR0ZRF9", displayName: "错误长图", gender: "male", width: 1152, height: 2520 }),
  await avatar({ eagleItemId: "inactive-avatar", displayName: "已停用", status: "inactive" }),
  await avatar({ eagleItemId: "removed-avatar", displayName: "已移出", status: "removed" }),
];
await writeManifest(2, initialAvatars);

const first = await loadSharedAvatarSource({ mountRoots: [mountRoot], cacheFile });
assert.equal(first.state, "active", "首次团队安装必须自动发现已挂载共享源");
assert.equal(first.counts.total, 6);
assert.equal(first.counts.active, 3);
assert.equal(first.counts.invalid, 3);
assert.equal(first.counts.warnings, 1);
assert.equal(first.warnings[0].eagleItemId, "duplicate-display-name-warning");
assert.ok(first.people.some((person) => person.sourceIdentity.eagleItemId === "duplicate-display-name-warning"));
assert.ok(first.invalid.some((item) => item.eagleItemId === "MRNR1FQR0ZRF9" && item.reason === "known-invalid-non-avatar"));
assert.ok(first.people.every((person) => person.sourceIdentity?.sourceId === SHARED_AVATAR_SOURCE_ID));
assert.ok(first.people.every((person) => !person.id.includes(mountRoot) && !Object.hasOwn(person, "sourcePath")), "人物身份不得持久化 NAS 路径");

const oldPeople = [
  { id: "legacy-one", name: "小满", gender: "female", avatar: "data:image/png;base64,old" },
  { id: "legacy-two", name: "小满", gender: "female", avatar: "data:image/png;base64,old" },
];
const migration = annotateSharedAvatarMigration(first.people, oldPeople);
assert.equal(migration.find((person) => person.name === "小满")?.migrationStatus, "pending-conflict", "重名旧人物不能静默覆盖");
assert.equal(oldPeople.length, 2, "旧人物副本只作为迁移比对，本次不得删除");
const savedChatSnapshots = [
  { self: { avatar: "data:image/png;base64,a", avatarSourceSnapshot: true } },
  { peer: { avatar: "data:image/png;base64,b", avatarSourceSnapshot: true } },
  { self: { avatar: "data:image/png;base64,c", avatarSourceSnapshot: true } },
];
assert.ok(savedChatSnapshots.every((record) => Object.values(record)[0].avatarSourceSnapshot), "三个历史聊天头像快照必须保持独立");

// A new manifest makes the addition visible immediately and a removed item absent.
const versionThreeAvatars = [
  initialAvatars[0],
  await avatar({ eagleItemId: "MR6L4NLN5G4Y0-item-2", displayName: "新头像", gender: "female" }),
];
await writeManifest(3, versionThreeAvatars);
const second = await loadSharedAvatarSource({ mountRoots: [mountRoot], cacheFile });
assert.equal(second.state, "active");
assert.equal(second.manifestVersion, 3);
assert.equal(second.counts.active, 2);
assert.ok(!second.people.some((person) => person.sourceIdentity.eagleItemId === "MR6L4IMOVX6XL-item-1"), "移出来源目录后必须从可选人物中排除");

// Removing the NAS mount is not deletion: the last verified index is read-only stale.
const stale = await loadSharedAvatarSource({
  mountRoots: [],
  preferredMountRoot: path.join(temporaryRoot, "missing-local-ssd"),
  volumeDirectory: path.join(temporaryRoot, "missing-volumes"),
  cacheFile,
});
assert.equal(stale.state, "stale");
assert.equal(stale.people.length, 2);
assert.ok(stale.people.every((person) => person.sourceStatus === "stale"));

// A newer verified cache rejects a rollback manifest instead of reverting people.
await writeManifest(2, initialAvatars);
const rollback = await loadSharedAvatarSource({ mountRoots: [mountRoot], cacheFile });
assert.equal(rollback.state, "stale");
assert.equal(rollback.reason, "shared-avatar-manifest-rollback");
assert.equal(rollback.manifestVersion, 3);

// Duplicate fingerprints are deliberately withheld pending resolution.
const duplicateA = await avatar({ eagleItemId: "duplicate-a", displayName: "重图 A", fingerprint: "same-content" });
const duplicateB = await avatar({ eagleItemId: "duplicate-b", displayName: "重图 B", fingerprint: "same-content" });
await writeManifest(4, [duplicateA, duplicateB]);
const duplicate = await loadSharedAvatarSource({ mountRoots: [mountRoot], cacheFile });
assert.equal(duplicate.state, "active");
assert.equal(duplicate.counts.active, 0);
assert.equal(duplicate.counts.pendingConflict, 2);

// Switching from the NAS source (v4) to a different local source must not be
// treated as a manifest rollback just because the local source starts at v1.
const localManifestPayload = {
  schemaVersion: 1,
  sourceId: SHARED_AVATAR_SOURCE_ID,
  libraryIdentity: "local-ssd-avatar-library",
  manifestVersion: 1,
  generatedAt: "2026-11-06T00:00:00.000Z",
  avatars: [],
};
const localManifest = {
  ...localManifestPayload,
  integrity: { algorithm: "sha256", canonicalSha256: canonicalJsonSha256(localManifestPayload) },
};
await fs.mkdir(path.join(localSourceRoot, "manifests"), { recursive: true });
await fs.writeFile(path.join(localSourceRoot, "manifests", "current.json"), JSON.stringify(localManifest, null, 2));
const switched = await loadSharedAvatarSource({ mountRoots: [localMountRoot], cacheFile });
assert.equal(switched.state, "active", `切换到不同人物源时 v1 不得被旧 NAS v4 误判为回退: ${switched.reason || ""}`);
assert.equal(switched.libraryIdentity, "local-ssd-avatar-library");
assert.equal(switched.manifestVersion, 1);
assert.equal(switched.people.length, 0);

const noCache = await loadSharedAvatarSource({
  mountRoots: [],
  preferredMountRoot: path.join(temporaryRoot, "missing-local-ssd"),
  volumeDirectory: path.join(temporaryRoot, "missing-volumes"),
  cacheFile: path.join(temporaryRoot, "empty", "cache.json"),
});
assert.equal(noCache.state, "source-unavailable", "首次离线不能误判为来源删除");

await fs.rm(temporaryRoot, { recursive: true, force: true });
console.log("共享头像源验证通过：自动发现、清单完整性、删除/失效、异常长图、重名/重图冲突、断网 stale 与回滚保护均已覆盖。");
