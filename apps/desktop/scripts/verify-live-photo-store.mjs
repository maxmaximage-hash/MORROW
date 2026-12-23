import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { readLivePhotoPackage } from "../src/modules/shared/media/live-photo-package.mjs";
import { hydrateMomentsProjectAssets, persistMomentsProjectAssets } from "../src/modules/creation-studio/host/moments-project-assets.mjs";
import { buildMomentsDeliveryPlan } from "../src/modules/shared/moments-delivery-plan.js";
import { mergeConcurrentValue } from "../src/modules/shared/persistence/concurrent-merge.mjs";
import {
  libraryLiveVideoRef,
  readLibraryAssetOriginal,
  renderLibraryImagePreview,
  resolveLibraryAssetPath,
  resolveLibraryOriginalFile,
  sha256,
  storeLibraryImageBuffer,
  verifyLibraryAsset,
} from "../src/modules/shared/media/library-image-store.mjs";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const { createLivePhotoFixtures, zip } = require("./lib/live-photo-fixtures.cjs");
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const output = process.env.MORROW_LIVE_PHOTO_QA_DIR || path.join(repository, "data/qa/live-photo-store");
await fs.mkdir(output, { recursive: true });
const run = await fs.mkdtemp(path.join(output, "run-"));
const fixtures = await createLivePhotoFixtures(path.join(run, "fixtures"));
const libraryDirectory = path.join(run, "test.library");
const externalLibrary = path.join(run, "external.library");
const { posterBuffer, videoBuffer } = await readLivePhotoPackage(fixtures.livp.bytes, { sourceName: "one.livp" });

assert.deepEqual(posterBuffer, fixtures.jpeg.bytes);
assert.equal(await readLivePhotoPackage(fixtures.jpeg.bytes, { sourceName: "ordinary.jpg" }), null);
assert.equal((await readLivePhotoPackage(fixtures.livp.bytes, { sourceName: "unknown.bin" })).extension, ".livp");
await assert.rejects(readLivePhotoPackage(fixtures.broken.bytes, { sourceName: "broken.livp" }), /Live Photo 包无效/);
await assert.rejects(readLivePhotoPackage(fixtures.jpeg.bytes, { sourceName: "disguised.libp" }), /Live Photo 包无效/);
await assert.rejects(readLivePhotoPackage(zip([["photo.jpg", posterBuffer]])), /一张照片和一个动态视频/);
await assert.rejects(readLivePhotoPackage(zip([["../photo.jpg", posterBuffer], ["motion.mov", videoBuffer]])), /文件路径越界/);
await assert.rejects(readLivePhotoPackage(zip([["photo.jpg", posterBuffer], ["photo.jpg", posterBuffer], ["motion.mov", videoBuffer]])), /重复文件名/);
await assert.rejects(readLivePhotoPackage(fixtures.livp.bytes.subarray(0, fixtures.livp.bytes.length - 1)), /压缩包不完整/);
const crcBroken = Buffer.from(fixtures.livp.bytes);
crcBroken[30 + crcBroken.readUInt16LE(26) + 20] ^= 1;
await assert.rejects(readLivePhotoPackage(crcBroken), /校验失败/);
const centralOffset = fixtures.livp.bytes.readUInt32LE(fixtures.livp.bytes.length - 6);
const encrypted = Buffer.from(fixtures.livp.bytes);
encrypted.writeUInt16LE(1, centralOffset + 8);
await assert.rejects(readLivePhotoPackage(encrypted), /不支持加密/);
const oversized = Buffer.from(fixtures.livp.bytes);
oversized.writeUInt32LE(513 * 1024 * 1024, centralOffset + 24);
await assert.rejects(readLivePhotoPackage(oversized), /512 MB/);
const symlink = Buffer.from(fixtures.livp.bytes);
symlink.writeUInt32LE(0xa0000000, centralOffset + 38);
await assert.rejects(readLivePhotoPackage(symlink), /不支持加密、链接/);
assert.throws(() => libraryLiveVideoRef("../../outside"), /动态资源引用无效/);

if (process.platform !== "darwin") throw new Error("This test verifies the macOS production media conversion path and must run on macOS.");
const imported = await storeLibraryImageBuffer({ libraryDirectory, buffer: fixtures.livp.bytes, provenance: { sourceName: "photo.livp" } });
assert.equal(imported.mediaType, "live-photo");
assert.equal(imported.mimeType, "image/jpeg");
assert.equal(imported.width, 320);
assert.equal(imported.height, 480);
assert.equal(sha256(await renderLibraryImagePreview(fixtures.livp.bytes)), imported.hash, "Local package preview reuses the same static image without storing motion");
assert.equal(imported.original.sha256, sha256(fixtures.livp.bytes));
assert.equal(imported.original.bytes, fixtures.livp.bytes.length);
assert.equal(imported.original.extension, ".livp");
assert.equal(imported.livePhoto.video.mimeType, "video/mp4");
assert.equal(imported.livePhoto.video.ref, libraryLiveVideoRef(imported.livePhoto.video.hash));
assert.equal(await verifyLibraryAsset(libraryDirectory, imported), true);
const originalPath = await resolveLibraryOriginalFile(libraryDirectory, imported.original);
assert.deepEqual(await fs.readFile(originalPath), fixtures.livp.bytes, "Complete original archive remains byte-identical");
const videoPath = resolveLibraryAssetPath(libraryDirectory, imported.livePhoto.video.ref);
const movie = await fs.readFile(videoPath);
assert.equal(movie.toString("ascii", 4, 8), "ftyp");
assert(movie.includes(Buffer.from("avc1")), "Browser derivative must be H.264");

const renamed = await storeLibraryImageBuffer({ libraryDirectory, buffer: fixtures.libp.bytes, provenance: { sourceName: "photo.LIBP" } });
assert.equal(renamed.original.extension, ".LIBP", "Keep source package extension for delivery");
assert.deepEqual(await fs.readFile(await resolveLibraryOriginalFile(libraryDirectory, renamed.original)), fixtures.libp.bytes);
assert.equal((await readLibraryAssetOriginal(libraryDirectory, renamed)).extension, ".LIBP", "Identical package bytes with a different suffix keep their precise original format");
assert.equal((await readLibraryAssetOriginal(libraryDirectory, renamed)).ref, renamed.original.ref);

const external = await storeLibraryImageBuffer({
  libraryDirectory: externalLibrary,
  buffer: fixtures.livp.bytes,
  provenance: { sourceName: "linked.livp", sourcePath: fixtures.livp.path },
  originalDescriptor: { storage: "external", sourcePath: fixtures.livp.path, sourceName: "linked.livp" },
});
assert.equal(external.original.storage, "external");
assert.equal(external.original.ref, undefined, "Local original must not be uploaded into the Library");
assert.equal(await fs.stat(path.join(externalLibrary, "assets/originals")).catch(() => null), null);
assert.equal(await verifyLibraryAsset(externalLibrary, external), true);
const externalAlias = await storeLibraryImageBuffer({
  libraryDirectory: externalLibrary,
  buffer: fixtures.libp.bytes,
  provenance: { sourceName: "linked.libp", sourcePath: fixtures.libp.path },
  originalDescriptor: { storage: "external", sourcePath: fixtures.libp.path, sourceName: "linked.libp" },
});
assert.equal(externalAlias.original.sha256, external.original.sha256, "The two formats deliberately use identical archive bytes");
assert.equal(externalAlias.original.ref, undefined);
assert.equal((await readLibraryAssetOriginal(externalLibrary, external)).extension, ".livp");
assert.equal((await readLibraryAssetOriginal(externalLibrary, externalAlias)).extension, ".libp", "External originals cannot select a same-hash package with another suffix");
assert.equal((await readLibraryAssetOriginal(externalLibrary, externalAlias)).sourcePath, fixtures.libp.path);

const secondPackage = zip([["photo/PHOTO.JPG", posterBuffer], ["motion/PHOTO.MOV", videoBuffer], ["metadata.json", Buffer.from('{"differentOriginal":true}')]]);
const second = await storeLibraryImageBuffer({ libraryDirectory, buffer: secondPackage, provenance: { sourceName: "other.livp" } });
assert.equal(second.hash, imported.hash, "Identical stills can share the same poster");
assert.notEqual(second.original.sha256, imported.original.sha256);
assert.equal((await readLibraryAssetOriginal(libraryDirectory, imported)).sha256, imported.original.sha256);
assert.equal((await readLibraryAssetOriginal(libraryDirectory, second)).sha256, second.original.sha256);
await assert.rejects(readLibraryAssetOriginal(libraryDirectory, { ...imported, original: { sha256: "f".repeat(64) } }), /尚未关联/);

const assetUrl = (hash, variant) => `/api/morrow/creation/library-assets/${"a".repeat(32)}/${variant}/${hash}`;
const runtimeImage = (asset) => ({ ...asset, src: assetUrl(asset.hash, "master"), livePhoto: { ...asset.livePhoto, video: { ...asset.livePhoto.video, src: assetUrl(asset.livePhoto.video.hash, "live") } } });
const project = {
  projectId: "live-persistence", projectName: "Live persistence",
  profile: { avatarOriginalAsset: imported, avatarOriginal: assetUrl(second.hash, "master"), avatarOriginalSource: runtimeImage(second) },
  posts: [{ id: "p1", text: "Live Photo", images: [runtimeImage(imported), runtimeImage(second)] }],
};
const { project: persisted, storedAssets } = await persistMomentsProjectAssets(project, { libraryDirectory, resolveSource: () => { throw new Error("Canonical media must not reload the JPEG poster as its original archive"); } });
assert.equal(storedAssets.length, 0);
assert.equal(persisted.profile.avatarOriginalAsset.original.sha256, second.original.sha256, "Replacing a Live avatar must use the new source descriptor, even when its poster is identical");
assert.equal(persisted.profile.avatarOriginalAsset.livePhoto.video.src, undefined);
assert.equal(persisted.posts[0].images[0].livePhoto.video.src, undefined);
assert.equal(persisted.posts[0].images[0].original.sha256, imported.original.sha256);
assert.equal(persisted.posts[0].images[1].original.sha256, second.original.sha256);
const reopened = hydrateMomentsProjectAssets(JSON.parse(JSON.stringify(persisted)), assetUrl);
assert.equal(reopened.profile.avatarOriginalSource.original.sha256, second.original.sha256);
assert.equal(reopened.profile.avatarOriginalSource.livePhoto.video.src, assetUrl(second.livePhoto.video.hash, "live"));
assert.equal(reopened.posts[0].images[0].livePhoto.video.src, assetUrl(imported.livePhoto.video.hash, "live"));
assert.equal((await persistMomentsProjectAssets(reopened, { libraryDirectory })).storedAssets.length, 0, "Reopening and saving existing Live Photos is idempotent");

// Per-use delivery choices must not mutate the shared asset, even when a
// second editor reorders the photos or uses the same source in another group.
const occurrence = (id) => ({ ...runtimeImage(imported), id });
const initial = {
  projectId: "per-photo-delivery",
  posts: [
    { id: "first", images: [occurrence("a"), occurrence("b")] },
    { id: "second", images: [occurrence("c")] },
  ],
};
const reordered = structuredClone(initial);
reordered.posts[0].images.reverse();
const switched = structuredClone(initial);
switched.posts[0].images[0].livePhotoEnabled = false;
const merged = mergeConcurrentValue(initial, reordered, switched);
const savedChoices = await persistMomentsProjectAssets(merged, { libraryDirectory });
assert.equal(savedChoices.storedAssets.length, 0, "Changing a Live switch should never re-import the still");
const restored = hydrateMomentsProjectAssets(JSON.parse(JSON.stringify(savedChoices.project)), assetUrl);
const occurrences = restored.posts.flatMap((post) => post.images);
assert.deepEqual(occurrences.map(({ id, livePhotoEnabled }) => [id, livePhotoEnabled]), [
  ["b", undefined], ["a", false], ["c", undefined],
], "The choice follows one photo through reordering, saving and reopening");
assert.deepEqual(occurrences[1].original, imported.original);
assert.deepEqual(occurrences[1].livePhoto, runtimeImage(imported).livePhoto);
assert.equal(await verifyLibraryAsset(libraryDirectory, imported), true, "The shared original and motion remain intact");
occurrences[1].livePhotoEnabled = true;
const enabled = await persistMomentsProjectAssets(restored, { libraryDirectory });
assert.equal(enabled.storedAssets.length, 0);
assert.equal(enabled.project.posts[0].images[1].livePhotoEnabled, true);
assert.deepEqual(enabled.project.posts[0].images[1].original, imported.original);

const staleProfile = structuredClone(project);
staleProfile.profile.avatarOriginalAsset = { assetId: `sha256:${"e".repeat(64)}`, hash: "e".repeat(64) };
assert.equal((await persistMomentsProjectAssets(staleProfile, { libraryDirectory, resolveSource: () => { throw new Error("Must use the replacement Live descriptor"); } })).project.profile.avatarOriginalAsset.original.sha256, second.original.sha256);
const dualFormatProfile = {
  projectId: "dual-format-profile", posts: [],
  profile: {
    avatarOriginal: assetUrl(external.hash, "master"), avatarOriginalSource: runtimeImage(external),
    coverOriginal: assetUrl(externalAlias.hash, "master"), coverOriginalSource: runtimeImage(externalAlias),
  },
};
const { project: persistedDualFormat } = await persistMomentsProjectAssets(dualFormatProfile, { libraryDirectory: externalLibrary });
assert.deepEqual(buildMomentsDeliveryPlan(persistedDualFormat).profileAssets.map(({ key, asset }) => ({ key, hash: asset.hash, original: asset.original })), [
  { key: "avatar", hash: external.hash, original: external.original },
  { key: "cover", hash: externalAlias.hash, original: externalAlias.original },
], "Delivery keeps explicit SHA, suffix and source for same-poster LIVP avatar and LIBP cover");

const ordinary = await storeLibraryImageBuffer({ libraryDirectory, buffer: fixtures.jpeg.bytes, provenance: { sourceName: "ordinary.jpg" }, preserveOriginal: true });
assert.equal(ordinary.mediaType, undefined);
assert.equal(ordinary.livePhoto, undefined);
assert.equal(ordinary.original.extension, ".jpg");
assert.deepEqual(await fs.readFile(await resolveLibraryOriginalFile(libraryDirectory, ordinary.original)), fixtures.jpeg.bytes);
assert.equal(await verifyLibraryAsset(libraryDirectory, ordinary), true);
assert.equal((await readLibraryAssetOriginal(libraryDirectory, imported)).sha256, imported.original.sha256, "Later JPG imports do not change earlier Live Photo original");

// The common iPhone combination is HEIC + MOV. Generate the HEIC from our
// synthetic poster with macOS ImageIO, then pass the complete archive through
// exactly the production parser, preview converter and original storage path.
const heicPath = path.join(run, "fixtures", "synthetic-still.heic");
await execFileAsync("/usr/bin/sips", ["-s", "format", "heic", fixtures.jpeg.path, "--out", heicPath]);
const heicPoster = await fs.readFile(heicPath);
assert.equal(heicPoster.toString("ascii", 4, 8), "ftyp");
const heicPackage = zip([["PHOTO.HEIC", heicPoster], ["PHOTO.MOV", videoBuffer]]);
assert.deepEqual((await readLivePhotoPackage(heicPackage)).posterBuffer, heicPoster);
const heicAsset = await storeLibraryImageBuffer({ libraryDirectory, buffer: heicPackage, provenance: { sourceName: "synthetic-heic.livp" } });
assert.equal(heicAsset.mediaType, "live-photo");
assert.equal(heicAsset.width, 320);
assert.equal(heicAsset.height, 480);
assert.equal(heicAsset.original.sha256, sha256(heicPackage));
assert.deepEqual(await fs.readFile(await resolveLibraryOriginalFile(libraryDirectory, heicAsset.original)), heicPackage);
assert.equal(await verifyLibraryAsset(libraryDirectory, heicAsset), true);
assert.equal(sha256(await renderLibraryImagePreview(heicPackage)), heicAsset.hash);

let hevcChecked = false;
let ffmpeg = "";
for (const candidate of [process.env.FFMPEG_PATH, "ffmpeg", path.join(os.homedir(), ".local/bin/ffmpeg"), "/opt/homebrew/bin/ffmpeg"].filter(Boolean)) {
  try { await execFileAsync(candidate, ["-version"], { timeout: 5000 }); ffmpeg = candidate; break; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
if (ffmpeg) {
  const motionSource = fileURLToPath(new URL("./fixtures/live-photo-synthetic-audio.mov", import.meta.url));
  const hevcPath = path.join(run, "fixtures", "synthetic-hevc.mov");
  await execFileAsync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", motionSource, "-c:v", "libx265", "-tag:v", "hvc1", "-x265-params", "pools=1:frame-threads=1:log-level=error", "-pix_fmt", "yuv420p", "-c:a", "copy", hevcPath], { timeout: 30_000 });
  const hevcMotion = await fs.readFile(hevcPath);
  assert(hevcMotion.includes(Buffer.from("hvc1")), "The source motion fixture really contains HEVC");
  const hevcPackage = zip([["PHOTO.HEIC", heicPoster], ["PHOTO.MOV", hevcMotion]]);
  const hevcAsset = await storeLibraryImageBuffer({ libraryDirectory, buffer: hevcPackage, provenance: { sourceName: "synthetic-heic-hevc.livp" } });
  assert.equal(hevcAsset.original.sha256, sha256(hevcPackage));
  assert.deepEqual(await fs.readFile(await resolveLibraryOriginalFile(libraryDirectory, hevcAsset.original)), hevcPackage);
  assert.equal(await verifyLibraryAsset(libraryDirectory, hevcAsset), true);
  const hevcPreviewPath = resolveLibraryAssetPath(libraryDirectory, hevcAsset.livePhoto.video.ref);
  const hevcPreview = await fs.readFile(hevcPreviewPath);
  assert(hevcPreview.includes(Buffer.from("avc1")), "HEVC source is converted to a browser H.264 derivative");
  const ffprobe = ffmpeg === "ffmpeg" ? "ffprobe" : path.join(path.dirname(ffmpeg), "ffprobe");
  const { stdout } = await execFileAsync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_name,pix_fmt", "-of", "json", hevcPreviewPath]);
  const videoStream = JSON.parse(stdout).streams.find((stream) => stream.codec_name === "h264");
  assert.equal(videoStream.codec_name, "h264");
  assert.equal(videoStream.pix_fmt, "yuv420p");
  await execFileAsync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", hevcPreviewPath, "-f", "null", "-"], { timeout: 30_000 });
  const silent = await execFileAsync(ffprobe, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name", "-of", "json", videoPath]);
  assert.deepEqual(JSON.parse(silent.stdout).streams, [], "A silent Live Photo must stay silent");
  const { stdout: pcm } = await execFileAsync(ffmpeg, ["-v", "error", "-i", hevcPreviewPath, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { encoding: "buffer", timeout: 30_000 });
  assert(pcm.length >= 16000 && pcm.some((byte) => byte !== 0), "Live Photo preview must retain decodable, non-silent audio");
  hevcChecked = true;
}

await fs.writeFile(videoPath, Buffer.from("damaged derivative"));
await assert.rejects(verifyLibraryAsset(libraryDirectory, imported), /动态资源内容校验失败/);
await fs.writeFile(videoPath, movie);
const serialized = JSON.parse(JSON.stringify(imported));
assert.equal(await verifyLibraryAsset(libraryDirectory, serialized), true);
console.log(JSON.stringify({ ok: true, checks: hevcChecked ? 92 : 83, heicChecked: true, hevcChecked, run, originalBytes: imported.original.bytes, originalSha256: imported.original.sha256, videoBytes: imported.livePhoto.video.bytes }));
