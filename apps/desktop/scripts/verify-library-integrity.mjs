import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:4187";

async function request(endpoint, options = {}, expectedOk = true) {
  const response = await fetch(`${baseUrl}/api/morrow/${endpoint}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
  });
  const result = await response.json().catch(() => ({}));
  if (expectedOk && !response.ok) throw new Error(`${endpoint}: ${result.error || response.status}`);
  return { response, result };
}

const initial = (await request("library")).result;
assert(initial.directory.includes("/tmp/"), "Integrity verification must run against an isolated temporary Library");
assert(initial.sessionId, "Library response must include a session id");
assert(initial.state?.planner, "Library must contain planner state");
const structuredLibrary = initial.directory.endsWith(".library");
const originalsDirectory = structuredLibrary ? path.join(initial.directory, "assets", "sha256") : path.join(initial.directory, "originals");
const librarySuffix = structuredLibrary ? ".library" : ".morrow";

const state = structuredClone(initial.state);
const posts = state.planner.posts || [];
const assets = state.planner.assets || [];
const forcedMediaFile = `forced-trash-${Date.now()}.jpg`;
const expiredAssetId = `asset-expired-${Date.now()}`;
const expiredPostId = `post-expired-${Date.now()}`;
const legacyAdAssetId = `asset-legacy-ad-${Date.now()}`;
const multiCopyAdAssetId = `asset-multi-ad-${Date.now()}`;
const rootAssetId = `asset-root-${Date.now()}`;
const cancelledRootAssetId = `asset-cancelled-root-${Date.now()}`;
const cancelledRootPostId = `post-cancelled-root-${Date.now()}`;
const pendingRootPostId = `post-root-pending-${Date.now()}`;
const publishedRootPostId = `post-root-published-${Date.now()}`;
const scheduled = posts.find((post) => post.scheduleSnapshot);
if (scheduled) scheduled.scheduleClearedAt = new Date().toISOString();
if (assets[0]) {
  assets[0].useCount = 999;
  assets[0].lastPublishedAt = "2099-01-01T00:00:00.000Z";
}
await fs.writeFile(path.join(originalsDirectory, forcedMediaFile), "expired image placeholder", "utf8");
assets.push({
  id: expiredAssetId,
  contentType: "share",
  text: "expired trash asset",
  images: [`/api/morrow/media/${forcedMediaFile}`],
  tags: [],
  location: "",
  deletedAt: "2000-01-01T00:00:00.000Z",
  purgeAt: "2000-01-02T00:00:00.000Z",
});
assets.push({
  id: legacyAdAssetId,
  contentType: "ad",
  text: "legacy advertising copy",
  images: [],
  tags: [],
  location: "",
});
assets.push({
  id: multiCopyAdAssetId,
  contentType: "ad",
  text: "copy A",
  images: [],
  tags: [],
  location: "",
  adStatus: "paused",
  copyVariants: [
    { id: "copy-a", label: "文案 A", text: "copy A" },
    { id: "copy-b", label: "文案 B", text: "copy B" },
  ],
});
assets.push({
  id: rootAssetId,
  contentType: "share",
  text: "root asset content",
  images: [],
  tags: ["root-tag"],
  location: "Shanghai",
});
assets.push({
  id: cancelledRootAssetId,
  contentType: "share",
  text: "cancelled publication returns to pending",
  images: [],
  tags: [],
  location: "",
  lockedAt: "2026-07-11T20:00:00.000Z",
  useCount: 1,
});
posts.push({
  id: pendingRootPostId,
  assetId: rootAssetId,
  date: "2026-07-12",
  slot: "afternoon",
  contentType: "share",
  text: "stale duplicated content",
  images: [],
  tags: ["stale-tag"],
  location: "stale location",
  status: "pending",
  scheduleSnapshot: {
    date: "2026-07-12",
    slot: "afternoon",
    contentType: "share",
    text: "stale duplicated snapshot",
    images: [],
    tags: ["stale-tag"],
    location: "stale location",
    status: "pending",
  },
});
posts.push({
  id: publishedRootPostId,
  assetId: rootAssetId,
  date: "2026-07-11",
  slot: "evening",
  status: "published",
  publishedAt: "2026-07-11T20:00:00.000Z",
  scheduleSnapshot: {
    date: "2026-07-11",
    slot: "evening",
    contentType: "share",
    text: "immutable published content",
    images: [],
    tags: ["published-tag"],
    location: "Beijing",
    status: "published",
    publishedAt: "2026-07-11T20:00:00.000Z",
  },
});
posts.push({
  id: cancelledRootPostId,
  assetId: cancelledRootAssetId,
  date: "2026-07-12",
  slot: "afternoon",
  status: "pending",
  scheduleSnapshot: {
    date: "2026-07-12",
    slot: "afternoon",
    status: "pending",
    submittedAt: "2026-07-12T12:00:00.000Z",
  },
});
posts.push({
  id: expiredPostId,
  assetId: expiredAssetId,
  date: "2026-07-11",
  slot: "afternoon",
  contentType: "share",
  text: "expired trash post",
  images: [`/api/morrow/media/${forcedMediaFile}`],
  tags: [],
  status: "pending",
  scheduleSnapshot: {
    date: "2026-07-11",
    slot: "afternoon",
    contentType: "share",
    text: "expired trash snapshot",
    images: [`/api/morrow/media/${forcedMediaFile}`],
    tags: [],
    status: "pending",
  },
});
state.planner.purgeMediaFiles = [forcedMediaFile];
state.planner.publishEvents = [
  ...(state.planner.publishEvents || []),
  {
    id: `event-integrity-${Date.now()}`,
    type: "legacy-orphan",
    postId: "missing-post",
    assetId: "missing-asset",
    at: new Date().toISOString(),
  },
  {
    id: `event-expired-trash-${Date.now()}`,
    type: "trash-snapshot",
    postId: expiredPostId,
    assetId: expiredAssetId,
    legacyPostId: expiredPostId,
    legacyAssetId: expiredAssetId,
    at: new Date().toISOString(),
    snapshot: {
      text: "expired trash snapshot",
      images: [`/api/morrow/media/${forcedMediaFile}`],
    },
  },
];

const saved = (await request("library-save", {
  method: "POST",
  body: JSON.stringify({ sessionId: initial.sessionId, state }),
})).result;
assert.equal(saved.sessionId, initial.sessionId, "Save must stay in the same Library session");
if (scheduled) {
  const normalizedScheduled = saved.state.planner.posts.find((post) => post.id === scheduled.id);
  assert(!normalizedScheduled.scheduleClearedAt, "Scheduled records cannot retain scheduleClearedAt");
}
assert(!(saved.state.planner.publishEvents || []).some((event) => event.postId === "missing-post" || event.assetId === "missing-asset"), "Dangling event references must be removed");
assert(!(saved.state.planner.assets || []).some((asset) => asset.id === expiredAssetId), "Expired trash assets must be purged");
assert(!(saved.state.planner.posts || []).some((post) => post.id === expiredPostId || post.assetId === expiredAssetId), "Expired trash posts must be purged");
assert(!(saved.state.planner.publishEvents || []).some((event) => event.postId === expiredPostId || event.assetId === expiredAssetId || event.legacyPostId === expiredPostId || event.legacyAssetId === expiredAssetId), "Expired trash events and legacy references must be purged");
assert(!saved.state.planner.purgeMediaFiles, "Forced media purge requests must not be persisted");
assert.equal(await fs.stat(path.join(originalsDirectory, forcedMediaFile)).catch(() => null), null, "Unreferenced media from permanently deleted content must be removed immediately");
const legacyAdAsset = saved.state.planner.assets.find((asset) => asset.id === legacyAdAssetId);
assert.equal(legacyAdAsset?.assetModel, "content-scheme-v2", "Legacy advertising assets must migrate to the scheme model");
assert.equal(legacyAdAsset?.adStatus, "active", "Legacy advertising assets must default to active");
assert.equal(legacyAdAsset?.copyVariants?.length, 1, "Legacy advertising copy must become the first copy variant");
assert.equal(legacyAdAsset?.copyVariants?.[0]?.text, "legacy advertising copy", "Legacy advertising text must be preserved");
const multiCopyAdAsset = saved.state.planner.assets.find((asset) => asset.id === multiCopyAdAssetId);
assert.equal(multiCopyAdAsset?.adStatus, "paused", "Paused advertising schemes must remain paused");
assert.deepEqual(multiCopyAdAsset?.copyVariants?.map((variant) => variant.text), ["copy A", "copy B"], "Multiple advertising copy variants must survive normalization");
const normalizedPendingRootPost = saved.state.planner.posts.find((post) => post.id === pendingRootPostId);
for (const field of ["contentType", "text", "images", "location", "tags"]) {
  assert(!(field in normalizedPendingRootPost), `Pending schedule records must not duplicate root asset field ${field}`);
  assert(!(field in normalizedPendingRootPost.scheduleSnapshot), `Pending schedule snapshots must not duplicate root asset field ${field}`);
}
const normalizedPublishedRootPost = saved.state.planner.posts.find((post) => post.id === publishedRootPostId);
assert.equal(normalizedPublishedRootPost.scheduleSnapshot.text, "immutable published content", "Published snapshots must retain immutable content");
const normalizedRootAsset = saved.state.planner.assets.find((asset) => asset.id === rootAssetId);
assert.equal(normalizedRootAsset.text, "root asset content", "The root asset must remain the single editable content source");
assert(normalizedRootAsset.lockedAt, "Assets with published records must be locked");
const normalizedCancelledRootAsset = saved.state.planner.assets.find((asset) => asset.id === cancelledRootAssetId);
assert.equal(normalizedCancelledRootAsset.useCount, 0, "Cancelling the only publication must reset derived usage");
assert(!normalizedCancelledRootAsset.lockedAt, "Assets without remaining published records must be unlocked");

const renamedDirectory = path.join(path.dirname(initial.directory), `重命名跟随验证-${Date.now()}${librarySuffix}`);
await fs.rename(initial.directory, renamedDirectory);
const renamedListing = (await request("libraries")).result;
assert.equal(renamedListing.active, renamedDirectory, "The active Library path must follow a Finder rename");
assert.equal(renamedListing.libraries.find((library) => library.active)?.name, path.basename(renamedDirectory, librarySuffix), "The visible Library name must follow the folder name");
assert.equal(await fs.stat(initial.directory).catch(() => null), null, "A rename must not recreate the old Library path");
const renamedSave = (await request("library-save", {
  method: "POST",
  body: JSON.stringify({ sessionId: initial.sessionId, state: saved.state }),
})).result;
assert.equal(renamedSave.directory, renamedDirectory, "The existing session must keep saving to the renamed Library");
await fs.rename(renamedDirectory, initial.directory);
const restoredListing = (await request("libraries")).result;
assert.equal(restoredListing.active, initial.directory, "The Library must also follow a second rename");
assert.equal(await fs.stat(renamedDirectory).catch(() => null), null, "The second rename must not recreate the intermediate path");

for (const asset of saved.state.planner.assets || []) {
  const published = (saved.state.planner.posts || []).filter((post) => post.assetId === asset.id && post.scheduleSnapshot?.status === "published");
  assert.equal(asset.useCount, published.length, `Asset usage count must be derived for ${asset.id}`);
}

const retentionFile = path.join(initial.directory, "records", "media-retention.json");
const retention = JSON.parse(await fs.readFile(retentionFile, "utf8"));
assert.equal(typeof retention, "object", "Media retention index must be written");

const emptyStaging = await request("publish-staging-open", {
  method: "POST",
  body: JSON.stringify({ text: "", images: [] }),
}, false);
assert(!emptyStaging.response.ok, "Empty content must not enter publish staging");

const backup = (await request("library-backup", { method: "POST" })).result;
assert(backup.directory?.endsWith(librarySuffix), "Backup must retain the source Library format");
assert((await fs.stat(path.join(backup.directory, "records", "library.json"))).isFile(), "Backup must include records");
assert((await fs.stat(structuredLibrary ? path.join(backup.directory, "assets", "sha256") : path.join(backup.directory, "originals"))).isDirectory(), "Backup must include originals");

const externalDirectory = `/tmp/morrow-external-${Date.now()}${librarySuffix}`;
await fs.cp(initial.directory, externalDirectory, { recursive: true });
const opened = (await request("library-open", {
  method: "POST",
  body: JSON.stringify({ directory: externalDirectory }),
})).result;
assert.equal(opened.directory, externalDirectory, "An external Library must open directly");
assert.notEqual(opened.sessionId, initial.sessionId, "Switching Library must rotate the session id");

const staleSave = await request("library-save", {
  method: "POST",
  body: JSON.stringify({ sessionId: initial.sessionId, state: initial.state }),
}, false);
assert(!staleSave.response.ok, "A stale Library session must not be allowed to save");

await request("library-open", {
  method: "POST",
  body: JSON.stringify({ directory: initial.directory }),
});
await fs.rm(externalDirectory, { recursive: true, force: true });

console.log("MORROW Library integrity verification passed.");
