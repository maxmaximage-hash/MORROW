import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  libraryMasterRef,
  libraryThumbnailRef,
  readLibraryAssetOriginal,
  storeLibraryImageBuffer,
  verifyLibraryAsset,
} from "../src/modules/shared/media/library-image-store.mjs";
import {
  hydrateMomentsProjectAssets,
  migrateMomentsProjectFile,
  persistMomentsProjectAssets,
  projectContainsPersistedBase64,
  projectImageCount,
} from "../src/modules/creation-studio/host/moments-project-assets.mjs";

const require = createRequire(import.meta.url);
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharp = watermarkRuntimeRequire("sharp");

const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const counts = [4, 2, 4, 6, 3, 6, 6, 3, 4, 2, 6, 9];
const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-library-assets-test-"));
const libraryDirectory = path.join(temporaryRoot, "Fixture.library");
const projectDirectory = path.join(libraryDirectory, "records", "creation", "moments", "示例甲");
const projectFilePath = path.join(projectDirectory, "示例甲-朋友圈搭建方案.json");
await fs.mkdir(projectDirectory, { recursive: true });

try {
  const sourceBuffers = [];
  for (let index = 0; index < 5; index += 1) {
    sourceBuffers.push(await sharp({
      create: { width: 3200 - index * 150, height: 1800 + index * 120, channels: 3, background: { r: 40 + index * 30, g: 80 + index * 20, b: 130 + index * 10 } },
    }).png().toBuffer());
  }

  const first = await storeLibraryImageBuffer({ libraryDirectory, buffer: sourceBuffers[0], kind: "content" });
  const duplicate = await storeLibraryImageBuffer({ libraryDirectory, buffer: sourceBuffers[0], kind: "content" });
  assert.equal(first.hash, duplicate.hash, "same standardized content must deduplicate by SHA-256");
  await verifyLibraryAsset(libraryDirectory, first);
  const [masterMeta, thumbMeta] = await Promise.all([
    sharp(path.join(libraryDirectory, libraryMasterRef(first.hash))).metadata(),
    sharp(path.join(libraryDirectory, libraryThumbnailRef(first.hash))).metadata(),
  ]);
  assert.equal(Math.max(masterMeta.width, masterMeta.height), 2048);
  assert.equal(Math.max(thumbMeta.width, thumbMeta.height), 512);
  assert.equal(masterMeta.space, "srgb");

  const dataUrls = sourceBuffers.map((buffer) => `data:image/png;base64,${buffer.toString("base64")}`);
  let cursor = 0;
  const legacyProject = {
    schemaVersion: 6,
    projectId: "fixture-example",
    projectName: "示例甲",
    exportDirectory: "/legacy/second-fact-root",
    profile: {
      nickname: "示例甲",
      avatar: dataUrls[0],
      avatarOriginal: dataUrls[0],
      cover: dataUrls[1],
      coverOriginal: dataUrls[1],
      bio: "semantic-profile-field",
    },
    posts: counts.map((count, postIndex) => ({
      id: `post-${postIndex + 1}`,
      datetime: `2026-10-${String(postIndex + 1).padStart(2, "0")}T12:00`,
      text: `post-${postIndex + 1}-text`,
      layoutMode: postIndex % 2 ? "standard" : "single-series",
      social: { likes: [{ id: `like-${postIndex}`, name: `person-${postIndex}` }], comments: [] },
      images: Array.from({ length: count }, (_, imageIndex) => {
        const sourceIndex = cursor++ % dataUrls.length;
        return { id: `image-${postIndex}-${imageIndex}`, order: imageIndex, crop: { x: 0, y: 0 }, src: dataUrls[sourceIndex], thumbSrc: dataUrls[sourceIndex] };
      }),
    })),
  };
  const originalBuffer = Buffer.from(JSON.stringify(legacyProject));
  const originalHash = digest(originalBuffer);
  await fs.writeFile(projectFilePath, originalBuffer);

  let interrupted = false;
  await migrateMomentsProjectFile({
    libraryDirectory,
    projectFilePath,
    expectedSha256: originalHash,
    onAssetStored: (_asset, number) => {
      if (number === 3) throw new Error("fixture interruption");
    },
  }).catch((error) => {
    interrupted = /fixture interruption/.test(error.message);
  });
  assert.equal(interrupted, true, "migration interruption must be observable");
  assert.equal(digest(await fs.readFile(projectFilePath)), originalHash, "interruption must not replace source JSON");

  const migrated = await migrateMomentsProjectFile({ libraryDirectory, projectFilePath, expectedSha256: originalHash });
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.imageCount, 55);
  assert.ok(migrated.afterBytes < migrated.beforeBytes / 100, "canonical JSON should be substantially smaller than Base64 source");
  assert.equal(digest(await fs.readFile(migrated.backupPath)), originalHash, "immutable backup must match source baseline");
  const storedProject = JSON.parse(await fs.readFile(projectFilePath, "utf8"));
  assert.equal(projectImageCount(storedProject), 55);
  assert.equal(projectContainsPersistedBase64(storedProject), false);
  assert.equal(storedProject.profile.bio, legacyProject.profile.bio);
  assert.deepEqual(storedProject.posts.map((post) => post.images.length), counts);
  assert.deepEqual(storedProject.posts.map((post) => post.text), legacyProject.posts.map((post) => post.text));
  assert.ok(storedProject.posts.every((post) => post.images.every((image) => /^[a-f0-9]{64}$/.test(image.hash))));
  assert.equal(storedProject.exportDirectory, "/legacy/second-fact-root", "storage migration must not silently alter unrelated product fields");

  const second = await migrateMomentsProjectFile({ libraryDirectory, projectFilePath });
  assert.equal(second.idempotent, true);
  assert.equal(second.migrated, false);
  const assetStats = async () => {
    const index = JSON.parse(await fs.readFile(path.join(libraryDirectory, "assets", "index.json"), "utf8"));
    const entries = Object.values(index.assets || {});
    const totalBytes = entries.reduce((sum, asset) => sum + Number(asset.bytes || 0) + Number(asset.thumbnail?.bytes || 0), 0);
    return { index, count: entries.length, totalBytes };
  };
  const stableBaseline = await assetStats();
  let unchangedProject = hydrateMomentsProjectAssets(storedProject, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  for (let saveNumber = 1; saveNumber <= 5; saveNumber += 1) {
    const saved = await persistMomentsProjectAssets(unchangedProject, { libraryDirectory });
    assert.equal(saved.storedAssets.length, 0, `unchanged canonical save ${saveNumber} must not transcode assets`);
    const afterSave = await assetStats();
    assert.equal(afterSave.count, stableBaseline.count, `unchanged canonical save ${saveNumber} must keep asset count stable`);
    assert.equal(afterSave.totalBytes, stableBaseline.totalBytes, `unchanged canonical save ${saveNumber} must keep asset bytes stable`);
    unchangedProject = hydrateMomentsProjectAssets(saved.project, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  }
  const defensiveProject = JSON.parse(JSON.stringify(unchangedProject));
  for (const field of ["avatarAsset", "avatarOriginalAsset", "coverAsset", "coverOriginalAsset"]) delete defensiveProject.profile[field];
  const defensiveSave = await persistMomentsProjectAssets(defensiveProject, { libraryDirectory });
  assert.equal(defensiveSave.storedAssets.length, 0, "canonical Library URLs must recover asset identity even if a runtime drops profile reference metadata");
  assert.deepEqual(await assetStats(), stableBaseline, "identity recovery must not grow the canonical store");
  const runtimeSource = await fs.readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8");
  assert.match(runtimeSource, /profile:\s*\{\s*\.\.\.sourceProfile,/, "runtime migration must preserve canonical profile asset references");

  const index = (await assetStats()).index;
  const uniqueReferencedHashes = new Set([
    ...storedProject.posts.flatMap((post) => post.images.map((image) => image.hash)),
    ...["avatarAsset", "avatarOriginalAsset", "coverAsset", "coverOriginalAsset"].map((field) => storedProject.profile[field]?.hash).filter(Boolean),
  ]);
  assert.deepEqual(new Set(Object.keys(index.assets)), uniqueReferencedHashes, "Library index must contain one canonical record per standardized image");

  // Profile originals dragged from Eagle keep the immutable item identity in
  // the asset index without creating a second full original under MORROW's
  // Library. Delivery can resolve the current file from the .info folder.
  const eagleLibrary = path.join(temporaryRoot, "Eagle.fixture.library");
  const eagleInfoDirectory = path.join(eagleLibrary, "images", "PROFILE-ITEM-001.info");
  const eagleSourcePath = path.join(eagleInfoDirectory, "renamed-profile.png");
  await fs.mkdir(eagleInfoDirectory, { recursive: true });
  await fs.writeFile(eagleSourcePath, sourceBuffers[0]);
  const externalProject = {
    schemaVersion: 8,
    projectId: "external-profile",
    projectName: "外部头像",
    profile: {
      nickname: "外部头像",
      avatar: dataUrls[0],
      avatarOriginal: dataUrls[0],
      avatarOriginalSource: { sourcePath: eagleSourcePath, sourceName: "renamed-profile.png" },
      cover: "",
      coverOriginal: "",
      signature: "",
    },
    posts: [{ id: "external-profile-post", images: [] }],
  };
  const externalStored = await persistMomentsProjectAssets(externalProject, { libraryDirectory });
  const externalHash = externalStored.project.profile.avatarOriginalAsset.hash;
  const externalAsset = (await assetStats()).index.assets[externalHash];
  const externalOriginal = (externalAsset.originals || []).find((item) => item.storage === "external" && item.eagleItemId === "PROFILE-ITEM-001");
  assert.ok(externalOriginal, "Eagle profile original provenance must be indexed");
  assert.equal(externalOriginal.ref, undefined, "Eagle profile original must not be duplicated into MORROW Library");
  assert.equal(externalOriginal.bytes, sourceBuffers[0].length, "Eagle profile original byte count must be retained");
  const resolvedExternal = await readLibraryAssetOriginal(libraryDirectory, { assetId: `sha256:${externalHash}`, hash: externalHash, profileAssetKey: "avatar" });
  assert.equal(resolvedExternal.eagleItemId, "PROFILE-ITEM-001", "profile delivery must select the role-specific Eagle original");
  console.log(JSON.stringify({
    result: "ok",
    posts: storedProject.posts.length,
    images: projectImageCount(storedProject),
    uniqueAssets: uniqueReferencedHashes.size,
    unchangedSaves: 5,
    stableAssetBytes: stableBaseline.totalBytes,
    beforeBytes: migrated.beforeBytes,
    afterBytes: migrated.afterBytes,
    backupSha256: migrated.backupSha256,
  }, null, 2));
} finally {
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
