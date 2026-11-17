import { drawPixelatedRegion } from "../../creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/renderer.js";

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

function clipQuad(context, points) {
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
  context.closePath();
  context.clip();
}

function drawBlurredQuadRegion(context, source, points, width, height, intensity) {
  const strength = Math.max(2, Math.min(24, Number(intensity) || 2));
  // The editor previews a scaled copy of the original image. A 7–12px
  // browser blur leaves facial and garment details readable at that scale,
  // so the strongest slider setting needs a visibly larger kernel.
  const blurRadius = Math.min(48, 4 + (strength * 1.8));
  context.save();
  clipQuad(context, points);
  context.filter = `blur(${blurRadius}px)`;
  context.drawImage(source, 0, 0, width, height);
  context.restore();
}

export function drawQuadPrivacyEffect(context, source, {
  sourceWidth,
  sourceHeight,
  destinationWidth,
  destinationHeight,
  points,
  effectType = "blur",
  intensity = 12,
} = {}) {
  if (!context || !source || !sourceWidth || !sourceHeight || !destinationWidth || !destinationHeight) return;
  // Build one normalized base layer at the exact destination size first. The
  // visible image, the selection overlay, and the blurred patch then all use
  // the same pixels. Reading a natural-size source rectangle and scaling it
  // into a second coordinate space is what caused the patch to drift away
  // from the blue selection box on contain-fitted images.
  const base = document.createElement("canvas");
  base.width = Math.max(1, Math.round(destinationWidth));
  base.height = Math.max(1, Math.round(destinationHeight));
  const baseContext = base.getContext("2d");
  if (!baseContext) return;
  baseContext.drawImage(source, 0, 0, base.width, base.height);
  const destinationPoints = quadPixels(points, destinationWidth, destinationHeight);
  const sourceBounds = quadBounds(destinationPoints);
  const destinationBounds = quadBounds(destinationPoints);
  if (sourceBounds.width < 1 || sourceBounds.height < 1 || destinationBounds.width < 1 || destinationBounds.height < 1) return;

  const patch = document.createElement("canvas");
  patch.width = Math.max(1, Math.ceil(destinationBounds.width));
  patch.height = Math.max(1, Math.ceil(destinationBounds.height));
  const patchContext = patch.getContext("2d");
  if (!patchContext) return;
  const localSource = { x: sourceBounds.x, y: sourceBounds.y, width: sourceBounds.width, height: sourceBounds.height };
  const localDestination = { x: 0, y: 0, width: destinationBounds.width, height: destinationBounds.height };
  if (effectType === "pixelate") {
    drawPixelatedRegion(patchContext, base, localSource, localDestination, intensity, "rect");
  }

  context.save();
  if (effectType === "pixelate") {
    clipQuad(context, destinationPoints);
    context.drawImage(patch, destinationBounds.x, destinationBounds.y, destinationBounds.width, destinationBounds.height);
  } else {
    context.restore();
    drawBlurredQuadRegion(context, base, destinationPoints, destinationWidth, destinationHeight, intensity);
    return;
  }
  context.restore();
}
