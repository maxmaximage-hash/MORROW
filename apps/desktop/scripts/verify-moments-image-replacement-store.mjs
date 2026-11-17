import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  hydrateMomentsProjectAssets,
  persistMomentsProjectAssets,
  projectContainsPersistedBase64,
} from "../src/modules/creation-studio/host/moments-project-assets.mjs";

const require = createRequire(import.meta.url);
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharp = watermarkRuntimeRequire("sharp");
const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-image-replacement-store-"));
const libraryDirectory = path.join(temporaryRoot, "Replacement.library");

async function imageDataUrl(color) {
  const buffer = await sharp({ create: { width: 640, height: 640, channels: 3, background: color } }).png().toBuffer();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function assetStats() {
  const index = JSON.parse(await fs.readFile(path.join(libraryDirectory, "assets", "index.json"), "utf8"));
  const assets = Object.values(index.assets || {});
  return {
    count: assets.length,
    bytes: assets.reduce((sum, asset) => sum + Number(asset.bytes || 0) + Number(asset.thumbnail?.bytes || 0), 0),
  };
}

try {
  const [firstSource, secondSource, replacementSource] = await Promise.all([
    imageDataUrl({ r: 205, g: 35, b: 35 }),
    imageDataUrl({ r: 35, g: 82, b: 205 }),
    imageDataUrl({ r: 25, g: 170, b: 92 }),
  ]);
  const project = {
    schemaVersion: 8,
    projectId: "replacement-fixture",
    projectName: "替换验收",
    profile: {},
    posts: [{
      id: "post-1",
      text: "两格原位替换",
      datetime: "2026-08-12T12:00",
      layoutMode: "standard",
      images: [
        { id: "image-first", name: "first.png", src: firstSource },
        { id: "image-second", name: "second.png", src: secondSource },
      ],
    }],
  };

  const initial = await persistMomentsProjectAssets(project, { libraryDirectory });
  const initialHashes = initial.project.posts[0].images.map((image) => image.hash);
  const runtime = hydrateMomentsProjectAssets(initial.project, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  runtime.posts[0].images[1] = { id: "replacement-second", name: "replacement.png", src: replacementSource };

  const replaced = await persistMomentsProjectAssets(runtime, { libraryDirectory });
  const replacedImages = replaced.project.posts[0].images;
  assert.equal(replacedImages.length, 2, "原位替换不得改变图片数量");
  assert.equal(replacedImages[0].hash, initialHashes[0], "替换第 2 格不得改动第 1 格");
  assert.notEqual(replacedImages[1].hash, initialHashes[1], "第 2 格必须写入新的 canonical 资产引用");
  assert.equal(projectContainsPersistedBase64(replaced.project), false, "保存后不得持久化 Base64");

  let reopened = hydrateMomentsProjectAssets(replaced.project, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  assert.equal(reopened.posts[0].images[1].hash, replacedImages[1].hash, "重开后必须恢复替换格引用");
  const stable = await assetStats();
  for (let index = 0; index < 5; index += 1) {
    const saved = await persistMomentsProjectAssets(reopened, { libraryDirectory });
    assert.equal(saved.storedAssets.length, 0, `第 ${index + 1} 次重复保存不得重新转码`);
    assert.deepEqual(await assetStats(), stable, `第 ${index + 1} 次重复保存不得增长资产`);
    reopened = hydrateMomentsProjectAssets(saved.project, (hash, variant) => `/api/morrow/creation/library-assets/0123456789abcdef0123456789abcdef/${variant}/${hash}`);
  }
  console.log(JSON.stringify({ result: "ok", replacedIndex: 1, stableSaves: 5, ...stable }, null, 2));
} finally {
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
