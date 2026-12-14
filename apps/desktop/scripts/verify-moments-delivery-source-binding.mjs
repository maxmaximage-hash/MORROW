import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { storeLibraryImageBuffer } from "../src/modules/shared/media/library-image-store.mjs";

const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-delivery-binding-"));
const previousDataRoot = process.env.MORROW_DATA_ROOT;
process.env.MORROW_DATA_ROOT = temporaryRoot;
try {
  const libraryDirectory = path.join(temporaryRoot, "Fixture.library");
  await fs.mkdir(libraryDirectory);
  await fs.writeFile(path.join(libraryDirectory, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }));
  await fs.writeFile(path.join(temporaryRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: libraryDirectory }));
  const assets = [];
  for (const color of ["red", "blue"]) {
    const buffer = await sharp({ create: { width: 2400, height: 3200, channels: 3, background: color } }).jpeg({ quality: 96 }).toBuffer();
    assets.push(await storeLibraryImageBuffer({ libraryDirectory, buffer, preserveOriginal: true, provenance: { sourceId: "fixture", sourceName: `${color}.jpg` } }));
  }
  const { preflightCreationDelivery } = await import(`../src/modules/creation-studio/host/creation-host.mjs?test=${Date.now()}`);
  const project = { projectId: "source-binding", projectName: "source-binding", posts: [{ id: "p1", datetime: "2026-11-22", images: [{ id: "img1", name: "red.jpg", assetId: assets[0].assetId, hash: assets[0].hash, original: assets[0].original }] }] };
  const valid = await preflightCreationDelivery(project);
  assert.equal(valid.ok, true);
  assert.equal(valid.imageCount, 1);
  const forged = structuredClone(project);
  forged.posts[0].images[0].original = assets[1].original;
  const mismatch = await preflightCreationDelivery(forged);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.issues[0].message, /不匹配/);
  const legacy = structuredClone(project);
  delete legacy.posts[0].images[0].original;
  const noOriginal = await preflightCreationDelivery(legacy);
  assert.equal(noOriginal.ok, false);
  assert.match(noOriginal.issues[0].message, /重新关联/);
  await fs.unlink(path.join(libraryDirectory, assets[0].original.ref));
  const absent = await preflightCreationDelivery(project);
  assert.equal(absent.ok, false);
  assert.equal(absent.issues[0].imageId, "img1");
  assert.equal((await fs.stat(path.join(libraryDirectory, assets[0].masterRef))).isFile(), true);
  console.log(JSON.stringify({ result: "passed", checks: 4, details: ["trusted original matches image master identity", "different image original rejected", "legacy master never treated as original", "missing original fails even when master remains"] }, null, 2));
} finally {
  if (previousDataRoot === undefined) delete process.env.MORROW_DATA_ROOT; else process.env.MORROW_DATA_ROOT = previousDataRoot;
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
