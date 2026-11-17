import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sharedWatermark = require("@gravity/watermark-editor");
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharedSharp = watermarkRuntimeRequire("sharp");

export const SHARED_WATERMARK_VERSION = sharedWatermark.version;
export const watermarkSchema = sharedWatermark.schema;
export const watermarkPresets = sharedWatermark.presets;

export async function runtimeWatermark(settings, resolveImagePath) {
  const normalized = sharedWatermark.schema.normalizeWatermark(settings || {});
  if (normalized.type !== "image" || !normalized.imagePath) return normalized;
  return {
    ...normalized,
    imagePath: await resolveImagePath(normalized.imagePath),
  };
}

export async function renderMorrowWatermarkPreviewPayload(settings, width, height, resolveImagePath) {
  return sharedWatermark.renderWatermarkPreviewPayload(
    await runtimeWatermark(settings, resolveImagePath),
    width,
    height,
  );
}

export async function renderMorrowWatermarkVectorPreviewPayload(settings, width, height, resolveImagePath) {
  return sharedWatermark.renderWatermarkVectorPreviewPayload(
    await runtimeWatermark(settings, resolveImagePath),
    width,
    height,
  );
}

export async function renderMorrowWatermarkedBuffer(input, extension, settings, options) {
  const normalizedExtension = String(extension || "").toLowerCase();
  const hasFileSizeLimit = Number(options.maxFileSizeMb || 0) > 0;
  const requestedFormat = ["jpg", "png", "webp"].includes(options.format) ? options.format : "";
  const format = requestedFormat
    || (normalizedExtension === ".png" && !hasFileSizeLimit ? "png" : normalizedExtension === ".webp" ? "webp" : "jpg");
  const outputExtension = format === "png" ? ".png" : format === "webp" ? ".webp" : ".jpg";
  await fs.mkdir(options.temporaryRoot, { recursive: true });
  const temporaryDirectory = await fs.mkdtemp(path.join(options.temporaryRoot, "render-"));
  const inputPath = path.join(temporaryDirectory, `input${normalizedExtension || ".jpg"}`);
  const outputPath = path.join(temporaryDirectory, `output${outputExtension}`);
  try {
    await fs.writeFile(inputPath, input);
    const watermark = await runtimeWatermark(settings, options.resolveImagePath);
    const metadata = await sharedWatermark.renderWatermarked(inputPath, outputPath, {
      watermark,
      format,
      maxWidth: Number(options.maxWidth || 0),
      quality: Number(options.quality || 100),
      maxFileSizeMb: Number(options.maxFileSizeMb || 0),
      maxOutputBytes: Number(options.maxOutputBytes || 0),
    });
    return {
      buffer: await fs.readFile(outputPath),
      extension: outputExtension,
      metadata,
      transformed: true,
    };
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export function normalizeMorrowExportOptions(options = {}) {
  const maxWidth = Number(options.maxWidth);
  const quality = Number(options.quality);
  const maxFileSizeMb = Number(options.maxFileSizeMb);
  return {
    format: ["jpg", "png", "webp"].includes(options.format) ? options.format : "jpg",
    maxWidth: Number.isFinite(maxWidth) && maxWidth > 0 ? Math.max(320, Math.round(maxWidth)) : 0,
    compressionMode: options.compressionMode === "size" ? "size" : "quality",
    quality: Number.isFinite(quality) ? Math.max(1, Math.min(100, Math.round(quality))) : 100,
    maxFileSizeMb: Number.isFinite(maxFileSizeMb) && maxFileSizeMb > 0 ? Math.max(0.1, maxFileSizeMb) : 0,
    collisionMode: options.collisionMode === "overwrite" ? "overwrite" : "rename",
    suffix: String(options.suffix || "-watermarked"),
  };
}

export function morrowPublishedImageRequiresTransform(extension, settings, options = {}) {
  const exportOptions = normalizeMorrowExportOptions(options);
  const normalizedWatermark = sharedWatermark.schema.normalizeWatermark(settings || {});
  const hasWatermark = normalizedWatermark.enabled !== false
    && sharedWatermark.schema.hasWatermarkContent(normalizedWatermark);
  return hasWatermark
    || exportOptions.maxWidth > 0
    || exportOptions.quality < 100
    || exportOptions.maxFileSizeMb > 0
    || (options.forceFormat === true && `.${exportOptions.format}` !== String(extension || ".jpg").toLowerCase().replace(".jpeg", ".jpg"));
}

export async function prepareMorrowPublishedImage(input, extension, settings, options) {
  const exportOptions = normalizeMorrowExportOptions(options);
  const normalizedWatermark = sharedWatermark.schema.normalizeWatermark(settings || {});
  // The host is the final authority for publish materials.  Do not trust a
  // caller to have filtered disabled presets: a disabled watermark with saved
  // text/image content must preserve the original image byte-for-byte.
  const requiresTransform = morrowPublishedImageRequiresTransform(extension, normalizedWatermark, options);
  if (!requiresTransform) {
    return {
      buffer: input,
      extension: String(extension || ".jpg").toLowerCase(),
      metadata: null,
      transformed: false,
    };
  }
  return renderMorrowWatermarkedBuffer(input, extension, normalizedWatermark, {
    ...options,
    ...exportOptions,
  });
}

export async function renderMorrowThumbnail(inputPath, outputPath) {
  await sharedSharp(inputPath, { animated: false })
    .rotate()
    .resize({ width: 720, height: 720, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82, effort: 4 })
    .toFile(outputPath);
}

export const sharedWatermarkApi = sharedWatermark;
