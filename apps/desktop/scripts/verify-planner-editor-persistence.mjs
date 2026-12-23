import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";
import { normalizeMediaAnnotationMap, stableMediaIdentity } from "../src/modules/shared/media-annotation/index.mjs";

const require = createRequire(import.meta.url);
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharp = watermarkRuntimeRequire("sharp");

const qaRoot = fileURLToPath(new URL("../../../data/qa/", import.meta.url));
await fs.mkdir(qaRoot, { recursive: true });
const sandbox = await fs.mkdtemp(path.join(qaRoot, "morrow-editor-persistence-"));
process.env.MORROW_DATA_ROOT = path.join(sandbox, "data");
process.env.MORROW_MAX_JSON_REQUEST_BYTES = String(2 * 1024 * 1024);
const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));

async function imageFixture(index) {
  const red = (index * 41 + 17) % 256;
  const green = (index * 73 + 29) % 256;
  const blue = (index * 97 + 53) % 256;
  const buffer = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: red, g: green, b: blue } },
  }).jpeg().toBuffer();
  return `data:image/jpeg;base64,${buffer.toString("base64")}`;
}

async function largeImageFixture(seed) {
  const width = 700;
  const height = 700;
  const pixels = Buffer.alloc(width * height * 3);
  let value = seed >>> 0;
  for (let index = 0; index < pixels.length; index += 1) {
    value = (value * 1664525 + 1013904223) >>> 0;
    pixels[index] = value >>> 24;
  }
  const buffer = await sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function assertOriginal(image, source, directory) {
  assert.equal(image.mediaType, "image");
  assert.ok(image.id);
  assert.match(image.hash, /^[a-f0-9]{64}$/);
  assert.equal(image.src, `/api/morrow/media/${image.hash}.jpg`);
  assert.equal(image.thumbSrc, `/api/morrow/thumbnail/${image.hash}.jpg`);
  const bytes = Buffer.from(source.split(",")[1], "base64");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const extension = source.startsWith("data:image/png;") ? ".png" : ".jpg";
  assert.equal(image.original.extension, extension);
  assert.equal(image.original.sha256, digest);
  assert.equal(image.original.bytes, bytes.length);
  assert.equal(image.original.ref, `assets/originals/${digest.slice(0, 2)}/${digest}${extension}`);
  const archived = await fs.readFile(path.join(directory, image.original.ref));
  assert(archived.equals(bytes), "the archived original must exactly match all input bytes");
}

async function startHost(phase) {
  const { createMorrowApiMiddleware } = await import(`../src/host/morrow-host.mjs?editor-persistence=${phase}-${Date.now()}`);
  const middleware = createMorrowApiMiddleware({ licenseService });
  const server = http.createServer((request, response) => {
    Promise.resolve(middleware(request, response, () => {
      response.statusCode = 404;
      response.end("not found");
    })).catch((error) => {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: error.message }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(4187, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections?.();
    }),
  };
}

async function request(host, endpoint, { method = "GET", body, expectedStatus = 200 } = {}) {
  const response = await fetch(`${host.baseUrl}/api/morrow/${endpoint}`, {
    method,
    headers: { Connection: "close", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((error) => {
    error.message = `${endpoint}: ${error.message}`;
    throw error;
  });
  const result = await response.json().catch(() => ({}));
  assert.equal(response.status, expectedStatus, `${endpoint}: ${result.error || response.status}`);
  return result;
}

let firstHost;
let restartedHost;
try {
  firstHost = await startHost("first");
  const created = await request(firstHost, "library-create", {
    method: "POST",
    body: { name: "编辑持久化隔离验收" },
  });
  assert(created.directory.startsWith(sandbox), "test must use the isolated data root");

  const oversizedMedia = await Promise.all([largeImageFixture(17), largeImageFixture(29)]);
  assert(oversizedMedia.every((source) => Buffer.byteLength(JSON.stringify({ media: [source] })) < 2 * 1024 * 1024), "each external file must fit the per-request boundary");
  const oversizedState = structuredClone(created.state || {});
  oversizedState.planner = {
    ...(oversizedState.planner || {}),
    posts: [{ id: "oversized-draft", date: "2026-08-27", slot: "afternoon", contentType: "work", text: "oversized", images: oversizedMedia, tags: [] }],
  };
  const oversizedSave = await request(firstHost, "library-save", {
    method: "POST",
    body: { sessionId: created.sessionId, expectedRevision: created.revision, state: oversizedState },
    expectedStatus: 500,
  }).catch((error) => {
    // Node's request iterator may close an over-limit upload before fetch reads
    // the JSON error. Both transports must still leave the durable state intact.
    if (!["EPIPE", "ECONNRESET", "UND_ERR_SOCKET"].includes(error.cause?.code)) throw error;
    return { error: "请求内容过大（上传连接已拒绝）" };
  });
  assert.match(oversizedSave.error || "", /请求内容过大/, "inline external media must reproduce the rejected oversized save");
  const unchangedAfterRejection = await request(firstHost, "library");
  assert.equal(unchangedAfterRejection.revision, created.revision, "an oversized upload must never commit a revision");
  assert.equal(unchangedAfterRejection.state.planner.posts.length, 0, "an oversized upload must not persist its inline draft");

  for (const source of oversizedMedia) {
    const imported = await request(firstHost, "moments-media-import", { method: "POST", body: { media: [source] } });
    await assertOriginal(imported.media[0], source, created.directory);
  }

  const encodedImages = await Promise.all(Array.from({ length: 9 }, (_, index) => imageFixture(index)));
  const importedImages = await request(firstHost, "moments-media-import", { method: "POST", body: { media: encodedImages } });
  const images = importedImages.media;
  assert.equal(images.length, 9, "all nine external images must be imported before planner state changes");
  for (const [index, image] of images.entries()) await assertOriginal(image, encodedImages[index], created.directory);
  const savedOrder = [8, 2, 6, 0, 5, 1, 7, 3, 4].map((index) => images[index]);
  const publishedImages = images.slice(0, 2);
  const publishedMediaId = stableMediaIdentity(publishedImages[0], 0, "published-metadata-asset");
  const publishedAnnotations = normalizeMediaAnnotationMap({
    byMediaId: {
      [publishedMediaId]: {
        width: 32,
        height: 32,
        privacy: {
          enabled: true,
          effect: "blur",
          intensity: 20,
          regions: [{ id: "published-mask", points: [{ x: .1, y: .2 }, { x: .7, y: .2 }, { x: .8, y: .8 }, { x: .2, y: .7 }] }],
        },
        textVisible: true,
        text: [{ id: "published-text", text: "已发布标注", x: 8, y: 9, fontSize: 12, color: "#ff3300" }],
        updatedAt: "2026-11-17T01:00:00.000Z",
      },
    },
  }, publishedImages, "published-metadata-asset");
  const state = structuredClone(created.state || {});
  state.planner = {
    ...(state.planner || {}),
    assets: [
      {
        id: "published-metadata-asset",
        sourcePostId: "published-record",
        contentType: "ad",
        text: "published body remains protected",
        images: publishedImages,
        mediaAnnotations: structuredClone(publishedAnnotations),
        location: "",
        visibility: "公开",
        tags: ["已保存广告标签"],
      },
      {
        id: "new-nine-image-asset",
        sourcePostId: "new-nine-image-draft",
        contentType: "work",
        text: "nine image persisted work",
        images: savedOrder,
        location: "杭州",
        visibility: "公开",
        tags: ["九图", "重启验收"],
      },
    ],
    posts: [{
      id: "published-record",
      assetId: "published-metadata-asset",
      date: "2026-08-27",
      slot: "afternoon",
      status: "published",
      publishedAt: "2026-08-27T15:00:00.000+08:00",
      scheduleSnapshot: {
        date: "2026-08-27",
        slot: "afternoon",
        contentType: "share",
        text: "immutable published snapshot",
        images: publishedImages,
        mediaAnnotations: structuredClone(publishedAnnotations),
        location: "",
        visibility: "公开",
        tags: ["发布时标签"],
        status: "published",
        publishedAt: "2026-08-27T15:00:00.000+08:00",
      },
    }],
    tags: [
      { name: "已保存广告标签", type: "ad" },
      { name: "九图", type: "work" },
      { name: "重启验收", type: "work" },
    ],
    templates: [],
    publishEvents: [],
    selectedId: "published-record",
    selectedDate: "2026-08-27",
    managerMonth: "2026-08",
    planningEndDate: "2026-08-27",
  };

  const firstSave = await request(firstHost, "library-save", {
    method: "POST",
    body: { sessionId: created.sessionId, expectedRevision: created.revision, baseState: created.state, state },
  });
  assert.equal(firstSave.revision, 1, "explicit editor save must return a committed revision");

  // Ordinary saves archive active inline media while preserving historical
  // publication events, including any inline snapshot bytes, verbatim.
  const legacySnapshotState = structuredClone(firstSave.state);
  legacySnapshotState.planner.publishEvents = [{
    id: "legacy-publish-event",
    type: "published",
    postId: "published-record",
    assetId: "published-metadata-asset",
    at: "2026-08-27T15:00:00.000+08:00",
    snapshot: {
      contentType: "share",
      text: "legacy inline snapshot",
      images: [await imageFixture(11)],
      status: "published",
      publishedAt: "2026-08-27T15:00:00.000+08:00",
    },
  }];
  legacySnapshotState.planner.assets.push({
    id: "legacy-active-image",
    contentType: "share",
    images: [legacySnapshotState.planner.publishEvents[0].snapshot.images[0]],
  });
  const historySave = await request(firstHost, "library-save", {
    method: "POST",
    body: { sessionId: created.sessionId, expectedRevision: firstSave.revision, state: legacySnapshotState },
  });
  assert.deepEqual(historySave.state.planner.publishEvents, legacySnapshotState.planner.publishEvents, "ordinary saves must preserve historical inline image bytes");
  const activeImage = historySave.state.planner.assets.find((asset) => asset.id === "legacy-active-image").images[0];
  await assertOriginal(activeImage, legacySnapshotState.planner.publishEvents[0].snapshot.images[0], created.directory);
  await firstHost.close();
  firstHost = null;

  restartedHost = await startHost("restart");
  const reopened = await request(restartedHost, "library");
  const published = reopened.state.planner.assets.find((asset) => asset.id === "published-metadata-asset");
  const nineImage = reopened.state.planner.assets.find((asset) => asset.id === "new-nine-image-asset");
  const publishedRecord = reopened.state.planner.posts.find((post) => post.id === "published-record");
  assert.equal(published.contentType, "ad", "published asset category must survive a Host restart");
  assert.deepEqual(published.tags, ["已保存广告标签"], "published asset tags must survive a Host restart");
  assert.equal(publishedRecord.scheduleSnapshot.contentType, "share", "published snapshot category must remain immutable");
  assert.equal(publishedRecord.scheduleSnapshot.text, "immutable published snapshot", "published body must remain immutable");
  assert.deepEqual(published.mediaAnnotations, publishedAnnotations, "published canonical asset annotations must survive Host normalization and restart");
  assert.deepEqual(publishedRecord.scheduleSnapshot.mediaAnnotations, publishedAnnotations, "published snapshot annotations must survive Host normalization and restart");
  assert.equal(nineImage.images.length, 9, "all nine images must survive a Host restart");
  assert.equal(new Set(nineImage.images.map((image) => image.original.sha256)).size, 9, "nine persisted assets must remain distinct");
  assert.deepEqual(nineImage.images, savedOrder, "all original bindings and annotation IDs must survive reordering and restart");
  assert.deepEqual(nineImage.tags, ["九图", "重启验收"], "new content tags must survive a Host restart");
  for (const { src: imageRef } of nineImage.images) {
    const media = await fetch(`${restartedHost.baseUrl}${imageRef}`);
    assert.equal(media.status, 200, `persisted image must remain readable: ${imageRef}`);
    assert((await media.arrayBuffer()).byteLength > 0, `persisted image must not be empty: ${imageRef}`);
  }

  const secondState = structuredClone(reopened.state);
  const secondAsset = secondState.planner.assets.find((asset) => asset.id === "new-nine-image-asset");
  secondAsset.tags = [...secondAsset.tags, "连续保存"];
  secondAsset.images = [...secondAsset.images].reverse();
  const changedAnnotations = structuredClone(publishedAnnotations);
  const changedRecipe = changedAnnotations.byMediaId[publishedMediaId];
  changedRecipe.privacy.effect = "pixelate";
  changedRecipe.privacy.intensity = 24;
  changedRecipe.privacy.regions[0].points = [{ x: .2, y: .1 }, { x: .9, y: .2 }, { x: .8, y: .9 }, { x: .1, y: .8 }];
  changedRecipe.text[0].text = "修改后的已发布标注";
  changedRecipe.text[0].letterSpacing = .12;
  changedRecipe.updatedAt = "2026-11-17T01:01:00.000Z";
  secondState.planner.assets.find((asset) => asset.id === "published-metadata-asset").mediaAnnotations = structuredClone(changedAnnotations);
  secondState.planner.posts.find((post) => post.id === "published-record").scheduleSnapshot.mediaAnnotations = structuredClone(changedAnnotations);
  const secondSave = await request(restartedHost, "library-save", {
    method: "POST",
    body: { sessionId: reopened.sessionId, expectedRevision: reopened.revision, baseState: reopened.state, state: secondState },
  });
  assert.equal(secondSave.revision, 3, "a second explicit editor save must advance revision again");
  const afterSecondSave = await request(restartedHost, "library");
  const persistedAgain = afterSecondSave.state.planner.assets.find((asset) => asset.id === "new-nine-image-asset");
  assert.deepEqual(persistedAgain.images, secondAsset.images, "a second save must persist the changed nine-image order");
  assert(persistedAgain.tags.includes("连续保存"), "a second save must persist the added tag");
  assert.deepEqual(afterSecondSave.state.planner.assets.find((asset) => asset.id === "published-metadata-asset").mediaAnnotations, changedAnnotations, "annotation-only edits on a published asset must persist the updated recipe");
  assert.deepEqual(afterSecondSave.state.planner.posts.find((post) => post.id === "published-record").scheduleSnapshot.mediaAnnotations, changedAnnotations, "published snapshot must retain the updated recipe with its canonical asset");

  const concurrentBase = structuredClone(afterSecondSave.state);
  const writerA = structuredClone(concurrentBase);
  writerA.planner.assets.find((asset) => asset.id === "new-nine-image-asset").tags.push("电脑 A");
  const writerASave = await request(restartedHost, "library-save", {
    method: "POST",
    body: { sessionId: reopened.sessionId, expectedRevision: afterSecondSave.revision, baseState: concurrentBase, state: writerA },
  });
  assert.equal(writerASave.revision, 4, "the first concurrent writer must commit");
  const writerB = structuredClone(concurrentBase);
  writerB.planner.assets.find((asset) => asset.id === "new-nine-image-asset").text = "电脑 B 文案";
  const writerBSave = await request(restartedHost, "library-save", {
    method: "POST",
    body: { sessionId: reopened.sessionId, expectedRevision: afterSecondSave.revision, baseState: concurrentBase, state: writerB },
  });
  assert.equal(writerBSave.revision, 5, "a stale second writer must be merged instead of rejected");
  const afterConcurrentMerge = await request(restartedHost, "library");
  const mergedAsset = afterConcurrentMerge.state.planner.assets.find((asset) => asset.id === "new-nine-image-asset");
  assert(mergedAsset.tags.includes("电脑 A"), "concurrent edits to another field must survive the merge");
  assert.equal(mergedAsset.text, "电脑 B 文案", "the latest writer wins only for the same field");

  const stale = await request(restartedHost, "library-save", {
    method: "POST",
    body: { sessionId: reopened.sessionId, expectedRevision: reopened.revision, state: reopened.state },
    expectedStatus: 409,
  });
  assert.match(stale.error || "", /另一台电脑更新/, "a rejected revision conflict must return a visible save error");
  await restartedHost.close();
  restartedHost = await startHost("annotation-restart");
  const reopenedAfterAnnotationEdit = await request(restartedHost, "library");
  const republishedAsset = reopenedAfterAnnotationEdit.state.planner.assets.find((asset) => asset.id === "published-metadata-asset");
  const republishedRecord = reopenedAfterAnnotationEdit.state.planner.posts.find((post) => post.id === "published-record");
  assert.deepEqual(republishedAsset.mediaAnnotations, changedAnnotations, "updated published asset annotations must remain after a second Host restart");
  assert.deepEqual(republishedRecord.scheduleSnapshot.mediaAnnotations, changedAnnotations, "updated published snapshot annotations must remain after a second Host restart");
  assert.equal(republishedRecord.scheduleSnapshot.text, "immutable published snapshot", "annotation edits must preserve the published text snapshot");
  assert.deepEqual(republishedRecord.scheduleSnapshot.images, publishedImages, "annotation edits must preserve the published image snapshot");
  console.log("planner editor persistence regression passed: published metadata and annotations, immutable snapshot, nine distinct images, order, tags, restart and consecutive saves");
} finally {
  if (firstHost) await firstHost.close().catch(() => {});
  if (restartedHost) await restartedHost.close().catch(() => {});
  await fs.rm(sandbox, { recursive: true, force: true });
}
