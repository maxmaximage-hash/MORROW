import { privacyRasterSize, copyPrivacyBasePixels, applyPrivacyEffect } from "./privacy-raster.mjs";

export function rectangleQuad(x = 0, y = 0, width = 1, height = 1) {
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
}

export function normalizeQuadPoints(points, fallback = rectangleQuad()) {
  const source = Array.isArray(points) && points.length === 4 ? points : fallback;
  return source.map((point, index) => ({
    x: Math.max(0, Math.min(1, Number.isFinite(Number(point?.x)) ? Number(point.x) : fallback[index].x)),
    y: Math.max(0, Math.min(1, Number.isFinite(Number(point?.y)) ? Number(point.y) : fallback[index].y)),
  }));
}

export function quadPixels(points, width, height) {
  return normalizeQuadPoints(points).map((point) => ({ x: point.x * width, y: point.y * height }));
}

export function quadBounds(points) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(0, Math.max(...xs) - Math.min(...xs)),
    height: Math.max(0, Math.max(...ys) - Math.min(...ys)),
  };
}

// Cache image effects, not selections. Moving a corner only changes the clip.
// A bounded URL cache also shares the exact pixels between separate img nodes
// in the editor, lightbox, phone preview and publishing thumbnails.
const effectCache = new Map();
function imagePrivacyBase(source, width, height) {
  const size = privacyRasterSize(width, height);
  const base = { data: new Uint8ClampedArray(size.width * size.height * 4), ...size };
  // Read bounded, unscaled source tiles. A natural-size canvas would fail on
  // long chat captures and allocate hundreds of MB for high-resolution photos.
  const tileLimit = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(tileLimit, width);
  canvas.height = Math.min(tileLimit, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const targetTileWidth = Math.max(1, Math.floor((tileLimit - 2) * size.width / width));
  const targetTileHeight = Math.max(1, Math.floor((tileLimit - 2) * size.height / height));
  for (let y = 0; y < size.height; y += targetTileHeight) {
    const targetHeight = Math.min(targetTileHeight, size.height - y);
    const top = Math.floor(Math.max(0, (y + .5) * height / size.height - .5));
    const bottom = Math.min(height, Math.floor((y + targetHeight - .5) * height / size.height - .5) + 2);
    for (let x = 0; x < size.width; x += targetTileWidth) {
      const targetWidth = Math.min(targetTileWidth, size.width - x);
      const left = Math.floor(Math.max(0, (x + .5) * width / size.width - .5));
      const right = Math.min(width, Math.floor((x + targetWidth - .5) * width / size.width - .5) + 2);
      const tileWidth = right - left, tileHeight = bottom - top;
      context.clearRect(0, 0, tileWidth, tileHeight);
      context.drawImage(source, left, top, tileWidth, tileHeight, 0, 0, tileWidth, tileHeight);
      const tile = context.getImageData(0, 0, tileWidth, tileHeight);
      copyPrivacyBasePixels({ data: tile.data, width: tileWidth, height: tileHeight, originX: left, originY: top, imageWidth: width, imageHeight: height }, base,
        { x, y, width: targetWidth, height: targetHeight });
    }
  }
  return base;
}

function imageEffect(source, effectType, intensity) {
  const width = source.naturalWidth || source.width;
  const height = source.naturalHeight || source.height;
  const key = source.currentSrc || source.src;
  const cacheKey = key ? `${key}:${width}x${height}` : null;
  let entry = cacheKey && effectCache.get(cacheKey);
  if (!entry) {
    entry = { base: imagePrivacyBase(source, width, height), effectKey: "", canvas: null };
  }
  if (cacheKey) {
    effectCache.delete(cacheKey);
    effectCache.set(cacheKey, entry);
    while (effectCache.size > 6) effectCache.delete(effectCache.keys().next().value);
  }
  const effectKey = `${effectType}:${intensity}`;
  if (entry.effectKey !== effectKey) {
    const raster = applyPrivacyEffect(entry.base, { effect: effectType, intensity });
    const canvas = document.createElement("canvas");
    canvas.width = raster.width;
    canvas.height = raster.height;
    canvas.getContext("2d").putImageData(new ImageData(raster.data, raster.width, raster.height), 0, 0);
    entry.canvas = canvas;
    entry.effectKey = effectKey;
  }
  return entry.canvas;
}

export function renderQuadPrivacyOverlay(source, { regions = [], effectType = "blur", intensity = 12 } = {}) {
  const effect = imageEffect(source, effectType, intensity);
  const overlay = document.createElement("canvas");
  overlay.width = effect.width;
  overlay.height = effect.height;
  const context = overlay.getContext("2d");
  // A union alpha mask avoids winding cancellation and repeated blending when
  // independently editable quadrilaterals overlap.
  context.fillStyle = "#fff";
  const seen = new Set();
  for (const region of regions) {
    const points = quadPixels(region.points, overlay.width, overlay.height);
    const key = JSON.stringify(points);
    if (seen.has(key)) continue;
    seen.add(key);
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
    context.closePath();
    context.fill("evenodd");
  }
  context.globalCompositeOperation = "source-in";
  context.drawImage(effect, 0, 0);
  return overlay;
}

export function drawQuadPrivacyEffect(context, source, {
  sourceWidth, sourceHeight, destinationWidth, destinationHeight,
  points, effectType = "blur", intensity = 12,
} = {}) {
  if (!context || !source || !sourceWidth || !sourceHeight || !destinationWidth || !destinationHeight) return;
  const overlay = renderQuadPrivacyOverlay(source, { regions: [{ points }], effectType, intensity });
  context.save();
  context.imageSmoothingEnabled = effectType !== "pixelate";
  context.drawImage(overlay, 0, 0, destinationWidth, destinationHeight);
  context.restore();
}
