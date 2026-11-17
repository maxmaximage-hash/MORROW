import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

function elapsedSince(startedAt) {
  return Math.round((performance.now() - startedAt) * 100) / 100;
}

export async function mapWithConcurrency(items, concurrency, worker, onComplete = async () => {}) {
  const values = Array.from(items || []);
  const limit = Math.max(1, Math.min(values.length || 1, Math.floor(Number(concurrency) || 1)));
  const results = new Array(values.length);
  let cursor = 0;
  let active = 0;
  let maxActive = 0;
  let completed = 0;
  let firstError = null;

  async function runWorker() {
    while (true) {
      if (firstError) return;
      const index = cursor;
      cursor += 1;
      if (index >= values.length) return;
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        results[index] = await worker(values[index], index);
      } catch (error) {
        firstError ||= error;
      } finally {
        active -= 1;
      }
      if (firstError) return;
      completed += 1;
      try {
        await onComplete({ completed, total: values.length, index, result: results[index] });
      } catch (error) {
        firstError ||= error;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (firstError) throw firstError;
  return { results, maxActive };
}

export async function replaceDirectoryAtomically(targetDirectory, buildNext, options = {}) {
  const fsApi = options.fsApi || fs;
  const revision = options.revision || `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const parentDirectory = path.dirname(targetDirectory);
  const baseName = path.basename(targetDirectory);
  const nextDirectory = path.join(parentDirectory, `.${baseName}.next-${revision}`);
  const previousDirectory = path.join(parentDirectory, `.${baseName}.previous-${revision}`);
  const startedAt = performance.now();
  const timings = { buildMs: 0, activateMs: 0, cleanupMs: 0, totalMs: 0 };
  await fsApi.mkdir(parentDirectory, { recursive: true });
  await fsApi.rm(nextDirectory, { recursive: true, force: true });
  await fsApi.mkdir(nextDirectory, { recursive: true });

  let hasTarget = false;
  let activated = false;
  try {
    const buildStartedAt = performance.now();
    const buildResult = await buildNext(nextDirectory);
    timings.buildMs = elapsedSince(buildStartedAt);

    const activateStartedAt = performance.now();
    hasTarget = await fsApi.access(targetDirectory).then(() => true).catch(() => false);
    if (hasTarget) await fsApi.rename(targetDirectory, previousDirectory);
    try {
      await fsApi.rename(nextDirectory, targetDirectory);
      activated = true;
    } catch (error) {
      if (hasTarget) await fsApi.rename(previousDirectory, targetDirectory).catch(() => {});
      throw error;
    }
    timings.activateMs = elapsedSince(activateStartedAt);

    const cleanupStartedAt = performance.now();
    let cleanupPending = false;
    let cleanupErrorCode = "";
    if (hasTarget) {
      try {
        await fsApi.rm(previousDirectory, { recursive: true, force: true });
      } catch (error) {
        // Activation has already succeeded. Finder/Quick Look and NAS clients
        // can temporarily hold the previous directory open; cleanup must never
        // turn a complete publish preparation into a user-visible failure.
        cleanupPending = true;
        cleanupErrorCode = String(error?.code || "CLEANUP_FAILED");
        options.onCleanupDeferred?.({ directory: previousDirectory, error });
      }
    }
    timings.cleanupMs = elapsedSince(cleanupStartedAt);
    timings.totalMs = elapsedSince(startedAt);
    return { ...buildResult, directory: targetDirectory, timings, cleanupPending, cleanupErrorCode };
  } catch (error) {
    if (!activated) await fsApi.rm(nextDirectory, { recursive: true, force: true }).catch(() => {});
    if (!activated && hasTarget) {
      const targetExists = await fsApi.access(targetDirectory).then(() => true).catch(() => false);
      if (!targetExists) await fsApi.rename(previousDirectory, targetDirectory).catch(() => {});
    }
    throw error;
  }
}

export async function preparePublishMaterialsDirectory({
  targetDirectory,
  images,
  concurrency = 3,
  processImage,
  writeAncillaryFiles = async () => {},
  onImageComplete = async () => {},
  onCleanupDeferred,
  revision,
  fsApi,
}) {
  return replaceDirectoryAtomically(targetDirectory, async (nextDirectory) => {
    const processed = await mapWithConcurrency(
      images,
      concurrency,
      (image, index) => processImage({ image, index, nextDirectory }),
      onImageComplete,
    );
    await writeAncillaryFiles(nextDirectory, processed.results);
    return {
      imageOutputs: processed.results,
      maxConcurrency: processed.maxActive,
    };
  }, { revision, onCleanupDeferred, fsApi });
}

export function scheduleDetachedTask(task, onError = () => {}) {
  queueMicrotask(() => {
    Promise.resolve()
      .then(task)
      .catch(onError);
  });
  return { scheduled: true };
}
