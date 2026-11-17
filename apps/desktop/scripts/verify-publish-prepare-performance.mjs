import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  preparePublishMaterialsDirectory,
  scheduleDetachedTask,
} from "../src/host/publish-materials-transaction.mjs";

const desktopRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-publish-performance-"));
const sourceDirectory = path.join(temporaryRoot, "sources");
const exportsDirectory = path.join(temporaryRoot, "Example.library", "exports");
const targetDirectory = path.join(exportsDirectory, "发布文件夹");
const stagingDirectory = path.join(temporaryRoot, "Example.library", ".runtime", "publish-staging", "current");

function hash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function directorySnapshot(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const snapshot = {};
  for (const entry of entries) {
    if (entry.isFile()) snapshot[entry.name] = hash(await fs.readFile(path.join(directory, entry.name)));
  }
  return snapshot;
}

try {
  await fs.mkdir(sourceDirectory, { recursive: true });
  const sourceFiles = [];
  for (let index = 0; index < 9; index += 1) {
    const filePath = path.join(sourceDirectory, `source-${index + 1}.jpg`);
    await fs.writeFile(filePath, crypto.randomBytes(512 * 1024 + index));
    sourceFiles.push(filePath);
  }

  await fs.mkdir(targetDirectory, { recursive: true });
  await fs.writeFile(path.join(targetDirectory, "old.jpg"), "previous complete version");

  let active = 0;
  let observedMaxActive = 0;
  let releaseFirstWave;
  const firstWave = new Promise((resolve) => { releaseFirstWave = resolve; });
  const first = await preparePublishMaterialsDirectory({
    targetDirectory,
    images: sourceFiles,
    concurrency: 3,
    processImage: async ({ image, index, nextDirectory }) => {
      active += 1;
      observedMaxActive = Math.max(observedMaxActive, active);
      if (observedMaxActive === 3) releaseFirstWave();
      await firstWave;
      const fileName = `${String(index + 1).padStart(2, "0")}.jpg`;
      await fs.copyFile(image, path.join(nextDirectory, fileName));
      active -= 1;
      return { fileName, transformed: false };
    },
  });

  assert.equal(first.maxConcurrency, 3, "受控并行必须达到并保持三路上限");
  assert.equal(observedMaxActive, 3, "处理图片不得退回逐张串行");
  assert.deepEqual((await fs.readdir(targetDirectory)).sort(), sourceFiles.map((_, index) => `${String(index + 1).padStart(2, "0")}.jpg`));
  for (let index = 0; index < sourceFiles.length; index += 1) {
    const [source, output] = await Promise.all([
      fs.readFile(sourceFiles[index]),
      fs.readFile(path.join(targetDirectory, `${String(index + 1).padStart(2, "0")}.jpg`)),
    ]);
    assert.equal(Buffer.compare(source, output), 0, `关闭水印的第 ${index + 1} 张图片必须逐字节一致`);
  }

  const second = await preparePublishMaterialsDirectory({
    targetDirectory,
    images: sourceFiles.slice(0, 2),
    concurrency: 3,
    processImage: async ({ image, index, nextDirectory }) => {
      const fileName = `${String(index + 1).padStart(2, "0")}.jpg`;
      await fs.copyFile(image, path.join(nextDirectory, fileName));
      return { fileName, transformed: false };
    },
  });
  assert.deepEqual((await fs.readdir(targetDirectory)).sort(), ["01.jpg", "02.jpg"], "下一次成功准备必须原子替换且不残留旧图片");

  let cleanupDeferred = null;
  const cleanupFs = {
    ...fs,
    rm: async (directory, options) => {
      if (path.basename(directory).startsWith(".发布文件夹.previous-")) {
        const error = new Error("resource busy or locked");
        error.code = "EBUSY";
        throw error;
      }
      return fs.rm(directory, options);
    },
  };
  const cleanupResult = await preparePublishMaterialsDirectory({
    targetDirectory,
    images: sourceFiles.slice(0, 1),
    concurrency: 1,
    processImage: async ({ image, nextDirectory }) => {
      await fs.copyFile(image, path.join(nextDirectory, "01.jpg"));
      return { fileName: "01.jpg", transformed: false };
    },
    onCleanupDeferred: (details) => { cleanupDeferred = details; },
    revision: "locked-cleanup",
    fsApi: cleanupFs,
  });
  assert.equal(cleanupResult.cleanupPending, true, "旧目录被 Finder/NAS 锁定时必须把清理降级为后台事项");
  assert.equal(cleanupResult.cleanupErrorCode, "EBUSY");
  assert.equal(cleanupDeferred?.error?.code, "EBUSY");
  assert.deepEqual((await fs.readdir(targetDirectory)).sort(), ["01.jpg"], "清理 EBUSY 不得推翻已激活的新发布文件夹");

  const stableSnapshot = await directorySnapshot(targetDirectory);
  await assert.rejects(preparePublishMaterialsDirectory({
    targetDirectory,
    images: sourceFiles.slice(0, 3),
    concurrency: 3,
    processImage: async ({ image, index, nextDirectory }) => {
      if (index === 1) throw new Error("injected image failure");
      const fileName = `${String(index + 1).padStart(2, "0")}.jpg`;
      await fs.copyFile(image, path.join(nextDirectory, fileName));
      return { fileName };
    },
  }), /injected image failure/);
  assert.deepEqual(await directorySnapshot(targetDirectory), stableSnapshot, "任一图片失败都必须保留上一次完整发布版本");

  await fs.rm(cleanupDeferred.directory, { recursive: true, force: true });
  const exportSiblings = await fs.readdir(exportsDirectory);
  assert.deepEqual(exportSiblings, ["发布文件夹"], "正常成功或内容失败后不得遗留 next/previous 完整图片副本");

  await fs.mkdir(stagingDirectory, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(stagingDirectory, "文案.txt"), "metadata only"),
    fs.writeFile(path.join(stagingDirectory, "内容.json"), "{}"),
  ]);
  const stagingFiles = await fs.readdir(stagingDirectory);
  assert.equal(stagingFiles.some((name) => /\.(?:jpe?g|png|webp)$/i.test(name)), false, "内部 staging 不得保存第二套完整图片");

  let releaseFinder;
  const finderGate = new Promise((resolve) => { releaseFinder = resolve; });
  let finderError = "";
  let finderSettled;
  const finderSettledPromise = new Promise((resolve) => { finderSettled = resolve; });
  const finder = scheduleDetachedTask(async () => {
    await finderGate;
    throw new Error("injected Finder failure");
  }, (error) => {
    finderError = error.message;
    finderSettled();
  });
  assert.deepEqual(finder, { scheduled: true }, "Finder 操作必须立即返回后台调度状态");
  assert.equal(finderError, "", "准备发布响应不得等待 Finder");
  releaseFinder();
  await finderSettledPromise;
  assert.equal(finderError, "injected Finder failure", "后台 Finder 失败必须被隔离处理");

  const host = await fs.readFile(path.join(desktopRoot, "src", "host", "morrow-host.mjs"), "utf8");
  assert.match(host, /preparePublishMaterialsDirectory\(\{/);
  assert.match(host, /schedulePublishMaterialsFinderEffects\(materialsDirectory, imagePaths, reveal\)/);
  assert.doesNotMatch(host, /async function syncPublishMaterialsDirectory/);
  assert.match(host, /if \(image\.filePath\) await fs\.copyFile/);
  assert.match(host, /metadata refresh failed/);

  console.log(JSON.stringify({
    ok: true,
    imageCount: sourceFiles.length,
    bytes: (await Promise.all(sourceFiles.map((filePath) => fs.stat(filePath)))).reduce((sum, stat) => sum + stat.size, 0),
    concurrencyLimit: first.maxConcurrency,
    firstPrepareTimingsMs: first.timings,
    secondPrepareTimingsMs: second.timings,
    atomicFailurePreserved: true,
    finderFailureNonBlocking: true,
  }, null, 2));
} finally {
  await fs.rm(temporaryRoot, { recursive: true, force: true });
}
