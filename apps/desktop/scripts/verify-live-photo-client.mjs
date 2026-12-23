import assert from "node:assert/strict";
import { importLivePhotoFile, isLivePhotoEnabled, isLivePhotoFile, isLivePhotoMedia, livePhotoMotionSource } from "../src/modules/shared/media/live-photo-client.mjs";
import { creationAssetTransferReferences } from "../src/modules/shared/media/creation-asset-transfer.mjs";

const hash = "a".repeat(64);
const image = {
  hash, assetId: `sha256:${hash}`, src: "/api/morrow/creation/library-assets/session/image/a", thumbSrc: "preview",
  mediaType: "live-photo", original: { storage: "external", sha256: "b".repeat(64), sourcePath: "/local/photo.livp", extension: ".livp", bytes: 123 },
  livePhoto: { schemaVersion: 1, video: { hash: "c".repeat(64), ref: "derivatives/live-photos/cc/clip.mp4", mimeType: "video/mp4", src: "/api/morrow/creation/library-assets/session/live/c" } },
};
assert.equal(isLivePhotoFile({ name: "photo.LIVP" }), true);
assert.equal(isLivePhotoFile({ name: "photo.libp", type: "application/zip" }), true);
assert.equal(isLivePhotoFile({ name: "archive.zip" }), false);
assert.equal(isLivePhotoMedia(image), true);
assert.equal(isLivePhotoEnabled(image), true);
assert.equal(isLivePhotoEnabled({ src: "static.jpg", livePhotoEnabled: true }), false);
const still = { ...image, livePhotoEnabled: false };
assert.equal(isLivePhotoMedia(still), true);
assert.equal(isLivePhotoEnabled(still), false);
assert.equal(livePhotoMotionSource(still), "");
assert.equal(livePhotoMotionSource({ ...still, livePhotoEnabled: true }), image.livePhoto.video.src);
assert.equal(livePhotoMotionSource(image), image.livePhoto.video.src);
const [transferred] = creationAssetTransferReferences([image]);
assert.equal(transferred.src, `morrow-library://sha256/${hash}`);
assert.deepEqual(transferred.original, image.original);
assert.equal(transferred.livePhoto.video.ref, image.livePhoto.video.ref);
assert.equal(transferred.livePhoto.video.src, undefined);
assert.equal(transferred.thumbSrc, undefined);
assert.deepEqual(creationAssetTransferReferences([{ hash, src: "still.jpg" }]), [`morrow-library://sha256/${hash}`]);

const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;
const originalReader = globalThis.FileReader;
const requests = [];
let readerCalls = 0;
try {
  globalThis.window = { desktop: { getFilePath: () => "/local/photo.livp" } };
  globalThis.FileReader = class { constructor() { readerCalls += 1; } readAsDataURL() { this.result = "data:application/octet-stream;base64,UEs="; this.onload(); } };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, payload: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ images: [image] }) };
  };
  assert.deepEqual(await importLivePhotoFile({ name: "photo.livp" }), image);
  assert.deepEqual(requests, [{ url: "/api/morrow/creation/import-project-images", payload: { filePaths: ["/local/photo.livp"] } }]);
  assert.equal(readerCalls, 0, "Native originals must not be read into renderer/uploaded to the Library");

  const persistentImage = { ...image, src: `/api/morrow/media/${hash}.jpg`, livePhoto: { ...image.livePhoto, video: { ...image.livePhoto.video, src: `/api/morrow/live-photo/${image.livePhoto.video.hash}` } } };
  const stableRequests = [];
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    stableRequests.push(url);
    if (url === "/api/morrow/creation/import-project-images") return { ok: true, json: async () => ({ images: [image] }) };
    assert.equal(url, "/api/morrow/moments-media-import");
    assert.deepEqual(payload.media, [image], "Stable chat import must retain the original package and motion descriptors");
    return { ok: true, json: async () => ({ media: [persistentImage] }) };
  };
  assert.deepEqual(await importLivePhotoFile({ name: "photo.livp" }, { stableMedia: true }), persistentImage);
  assert.deepEqual(stableRequests, ["/api/morrow/creation/import-project-images", "/api/morrow/moments-media-import"]);
  assert.equal(readerCalls, 0, "Mapping to persistent URLs must not upload the original bytes");

  globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: "Source unavailable" }) });
  await assert.rejects(importLivePhotoFile({ name: "photo.livp" }), /Source unavailable/);
  assert.equal(readerCalls, 0, "A failed native import must not silently fall back to package upload");

  globalThis.window = {};
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(url, "/api/morrow/moments-media-import");
    assert.equal(payload.media[0].name, "photo.libp");
    assert.equal(payload.media[0].mediaType, "live-photo");
    assert.match(payload.media[0].src, /^data:/);
    return { ok: true, json: async () => ({ media: [image] }) };
  };
  assert.deepEqual(await importLivePhotoFile({ name: "photo.libp" }), image);
  assert.equal(readerCalls, 1);
} finally {
  globalThis.window = originalWindow;
  globalThis.fetch = originalFetch;
  globalThis.FileReader = originalReader;
}
console.log("Live Photo frontend regression passed: native source references, no upload fallback, stable chat media, browser import, portable metadata.");
