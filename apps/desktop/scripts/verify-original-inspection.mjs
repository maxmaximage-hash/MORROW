import assert from "node:assert/strict";
import fs from "node:fs/promises";
import nativeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import sharp from "sharp";
import { storeLibraryImageBuffer } from "../src/modules/shared/media/library-image-store.mjs";

const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-original-inspection-"));
const previousDataRoot = process.env.MORROW_DATA_ROOT;
process.env.MORROW_DATA_ROOT = temporaryRoot;
const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
let checks = 0;
async function tree(directory) {
  const result = {};
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    result[entry.name] = entry.isDirectory() ? await tree(file) : { sha256: sha(await fs.readFile(file)), mtime: (await fs.stat(file)).mtimeMs };
  }
  return result;
}

try {
  const { inspectCreationOriginals, preflightCreationDelivery } = await import(`../src/modules/creation-studio/host/creation-host.mjs?inspection=${Date.now()}`);
  assert.deepEqual(await inspectCreationOriginals({ images: [] }), { results: [] }); checks++;
  const libraryDirectory = path.join(temporaryRoot, "Fixture.library");
  await fs.mkdir(libraryDirectory);
  await fs.writeFile(path.join(libraryDirectory, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }));
  await fs.writeFile(path.join(temporaryRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: libraryDirectory }));
  const assets = [];
  const buffers = [];
  for (const color of ["red", "blue"]) {
    const buffer = await sharp({ create: { width: 2400, height: 3200, channels: 3, background: color } }).jpeg({ quality: 96 }).toBuffer();
    buffers.push(buffer);
    assets.push(await storeLibraryImageBuffer({ libraryDirectory, buffer, preserveOriginal: true, provenance: { sourceId: "fixture", sourceName: `${color}.jpg` } }));
  }
  const image = { id: "img1", name: "red.jpg", hash: assets[0].hash, original: assets[0].original };
  const originalPath = path.join(libraryDirectory, image.original.ref);
  const resolvedOriginalPath = await fs.realpath(originalPath);
  const before = await tree(temporaryRoot);
  const payload = { images: [
    { key: "post1/image1", image },
    { key: "post2/image1", image: structuredClone(image) },
    { key: "legacy", image: { id: "legacy", hash: assets[0].hash } },
    { key: "wrong-binding", image: { ...image, hash: assets[1].hash } },
  ] };
  const createReadStream = nativeFs.createReadStream;
  let originalReads = 0;
  let originalBytesRead = 0;
  const originalReadHash = crypto.createHash("sha256");
  nativeFs.createReadStream = function (file, ...args) {
    const stream = createReadStream.call(this, file, ...args);
    if (path.resolve(String(file)) === resolvedOriginalPath) {
      originalReads++;
      stream.on("data", (chunk) => { originalBytesRead += chunk.length; originalReadHash.update(chunk); });
    }
    return stream;
  };
  syncBuiltinESMExports();
  let inspected;
  try { inspected = await inspectCreationOriginals(payload); }
  finally { nativeFs.createReadStream = createReadStream; syncBuiltinESMExports(); }
  assert.deepEqual(inspected.results.map(({ status }) => status), ["linked", "linked", "missing", "missing"]); checks++;
  assert.equal(originalReads, 1, "One batch hashes a shared original once, without accepting another image's binding"); checks++;
  assert.equal(originalBytesRead, image.original.bytes, "The single verification reads the complete original"); checks++;
  assert.equal(originalReadHash.digest("hex"), image.original.sha256, "Verification consumes original bytes, not its resized poster"); checks++;
  assert.match(inspected.results[3].message, /不匹配/); checks++;
  assert(!JSON.stringify(inspected).includes(temporaryRoot), "Inspection must not return local source paths"); checks++;
  assert.deepEqual(await tree(temporaryRoot), before, "Inspection must not create or modify project, index or original files"); checks++;

  const single = { images: [{ key: "image1", image }] };
  await fs.unlink(originalPath);
  const absent = await inspectCreationOriginals(single);
  assert.equal(absent.results[0].status, "missing");
  assert.match(absent.results[0].message, /缺失/);
  assert((await fs.stat(path.join(libraryDirectory, assets[0].masterRef))).isFile()); checks++;

  await fs.writeFile(originalPath, buffers[0]);
  assert.equal((await inspectCreationOriginals(single)).results[0].status, "linked", "Restored original is rechecked instead of using a stale missing result"); checks++;
  const changed = Buffer.from(buffers[0]); changed[changed.length - 20] ^= 1;
  await fs.writeFile(originalPath, changed);
  const corrupt = await inspectCreationOriginals(single);
  assert.equal(corrupt.results[0].status, "missing");
  assert.match(corrupt.results[0].message, /内容校验失败/); checks++;
  const project = { projectId: "inspection", projectName: "inspection", posts: [{ id: "p1", images: [image] }] };
  const delivery = await preflightCreationDelivery(project);
  assert.equal(delivery.ok, false);
  assert.equal(delivery.issues[0].message, corrupt.results[0].message, "The indicator must agree with delivery's original validation"); checks++;

  await fs.unlink(originalPath);
  const outside = path.join(temporaryRoot, "outside.jpg");
  await fs.writeFile(outside, buffers[0]);
  await fs.symlink(outside, originalPath);
  const escaped = await inspectCreationOriginals(single);
  assert.equal(escaped.results[0].status, "missing");
  assert.match(escaped.results[0].message, /越界/); checks++;
  await assert.rejects(inspectCreationOriginals({ images: Array(4097).fill(single.images[0]) }), /4096/); checks++;
  await assert.rejects(inspectCreationOriginals({ images: [...single.images, ...single.images] }), /身份/); checks++;
  await assert.rejects(inspectCreationOriginals({ images: [{ key: "valid-key", image: null }] }), /身份/); checks++;

  const legacyLibrary = path.join(temporaryRoot, "Legacy.morrow");
  await fs.mkdir(legacyLibrary);
  await fs.writeFile(path.join(temporaryRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: legacyLibrary }));
  assert.equal((await inspectCreationOriginals(single)).results[0].status, "missing", "A legacy library must never certify its compressed display master as an original"); checks++;
  console.log(JSON.stringify({ result: "passed", checks, verified: ["true file hash and asset binding", "per-request deduplication", "read-only inspection", "deleted and same-size-corrupt originals", "repair and reinspection", "agreement with delivery preflight", "symlink containment", "input limits", "legacy missing originals"] }, null, 2));
} finally {
  if (previousDataRoot === undefined) delete process.env.MORROW_DATA_ROOT; else process.env.MORROW_DATA_ROOT = previousDataRoot;
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
