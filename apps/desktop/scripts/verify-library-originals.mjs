import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { storeLibraryImageBuffer, resolveLibraryOriginalFile, detectEagleFileProvenance, sha256 } from "../src/modules/shared/media/library-image-store.mjs";
import { persistMomentsProjectAssets, hydrateMomentsProjectAssets } from "../src/modules/creation-studio/host/moments-project-assets.mjs";

const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve("@gravity/watermark-editor"))("sharp");
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-originals-test-"));
const libraryDirectory = path.join(temporary, "Fixture.library");
let checks = 0;
try {
  const photo = await sharp({ create: { width: 4284, height: 5712, channels: 3, background: "#385441" } }).jpeg({ quality: 98 }).withMetadata({ orientation: 6 }).toBuffer();
  const transparent = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: "#a3445577" } }).png().toBuffer();
  const sources = [{ buffer: photo, name: "原图.JPG" }, { buffer: transparent, name: "透明.png" }];
  const assets = [];
  for (const source of sources) {
    const asset = await storeLibraryImageBuffer({ libraryDirectory, buffer: source.buffer, preserveOriginal: true, provenance: { sourceId: "fixture.file", sourceName: source.name, sourcePath: path.join(temporary, source.name) } });
    assets.push(asset);
    const original = await fs.readFile(await resolveLibraryOriginalFile(libraryDirectory, asset.original));
    assert.deepEqual(original, source.buffer);
    assert.equal(asset.original.sha256, sha256(source.buffer));
    assert.equal(asset.original.extension, path.extname(source.name));
    assert.deepEqual(await sharp(original).metadata(), await sharp(source.buffer).metadata());
    assert.notEqual(asset.hash, asset.original.sha256);
    checks += 5;
  }
  const legacy = await storeLibraryImageBuffer({ libraryDirectory, buffer: photo });
  assert.equal(legacy.original, undefined, "historical masters must not silently be certified as originals"); checks++;
  const eagleSource = path.join(temporary, "Eagle.fixture.library", "images", "ABC123.info", "renamed.jpg");
  await fs.mkdir(path.dirname(eagleSource), { recursive: true });
  const eaglePhoto = await sharp({ create: { width: 1400, height: 900, channels: 3, background: "#9d542e" } }).jpeg({ quality: 97 }).toBuffer();
  await fs.writeFile(eagleSource, eaglePhoto);
  const eagleProvenance = detectEagleFileProvenance(eagleSource);
  assert.deepEqual(eagleProvenance, { sourceId: "eagle.file-drop.v1", libraryIdentity: path.join(temporary, "Eagle.fixture.library"), eagleItemId: "ABC123", sourcePath: eagleSource, sourceName: "renamed.jpg" });
  const external = await storeLibraryImageBuffer({ libraryDirectory, buffer: eaglePhoto, preserveOriginal: false, originalDescriptor: { storage: "external", ...eagleProvenance }, provenance: eagleProvenance });
  assert.equal(external.original.ref, undefined, "Eagle imports must not copy a second full original into MORROW Library");
  assert.equal(external.original.eagleItemId, "ABC123");
  assert.equal((await fs.stat(path.join(libraryDirectory, "assets", "originals", external.original.sha256.slice(0, 2), `${external.original.sha256}${external.original.extension}`)).catch(() => null)), null);
  const assetIndex = JSON.parse(await fs.readFile(path.join(libraryDirectory, "assets", "index.json"), "utf8"));
  assert.ok(assetIndex.assets[external.hash].originals.some((item) => item.storage === "external" && item.eagleItemId === "ABC123"));
  checks += 4;
  const project = { projectId: "originals", posts: [{ id: "one", images: assets.map((asset, index) => ({ id: String(index), hash: asset.hash, assetId: asset.assetId, original: asset.original, src: `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/master/${asset.hash}` })) }] };
  const saved = await persistMomentsProjectAssets(project, { libraryDirectory });
  const loaded = hydrateMomentsProjectAssets(saved.project, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  assert.deepEqual(loaded.posts[0].images.map((image) => image.original), assets.map((asset) => asset.original)); checks++;
  const duplicate = await storeLibraryImageBuffer({ libraryDirectory, buffer: photo, preserveOriginal: true, provenance: { sourceName: "重命名.JPG" } });
  assert.equal(duplicate.original.ref, assets[0].original.ref); checks++;
  // Same rendered pixels with different metadata share a master but retain
  // separate originals. The per-image reference survives both imports.
  const noMetadata = await sharp(photo).withMetadata({ orientation: 6, exif: { IFD0: { Artist: "different source metadata" } } }).jpeg({ quality: 98 }).toBuffer();
  const another = await storeLibraryImageBuffer({ libraryDirectory, buffer: noMetadata, preserveOriginal: true, provenance: { sourceName: "另一来源.jpg" } });
  assert.notEqual(another.original.sha256, assets[0].original.sha256); checks++;
  await assert.rejects(resolveLibraryOriginalFile(libraryDirectory, { ...assets[0].original, ref: "../outside.JPG" }), /原图来源记录/); checks++;
  const originalPath = await resolveLibraryOriginalFile(libraryDirectory, assets[1].original);
  await fs.writeFile(originalPath, Buffer.alloc(assets[1].original.bytes));
  await assert.rejects(resolveLibraryOriginalFile(libraryDirectory, assets[1].original), /原图内容校验失败/); checks++;
  await fs.unlink(originalPath);
  const outside = path.join(temporary, "outside.png");
  await fs.writeFile(outside, transparent);
  await fs.symlink(outside, originalPath);
  await assert.rejects(resolveLibraryOriginalFile(libraryDirectory, assets[1].original), /越界/); checks++;
  console.log(JSON.stringify({ result: "ok", checks, originalJpeg: "4284×5712, EXIF orientation preserved", originalPng: "3000×2000, alpha preserved", byteIdentical: true, persistence: true, corruptAndEscapingOriginalsRejected: true }));
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
