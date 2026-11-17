export function intersectPrivacyRects(rect, clipRect) {
  if (!rect || !clipRect) return null;
  const left = Math.max(rect.x, clipRect.x);
  const top = Math.max(rect.y, clipRect.y);
  const right = Math.min(rect.x + rect.width, clipRect.x + clipRect.width);
  const bottom = Math.min(rect.y + rect.height, clipRect.y + clipRect.height);
  if (right <= left || bottom <= top) return null;
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

export function clampPrivacyRect(rect, {
  width = 430,
  height = 932,
  minSize = 12,
} = {}) {
  const x = Math.max(0, Math.min(width, Number(rect?.x) || 0));
  const y = Math.max(0, Math.min(height, Number(rect?.y) || 0));
  return {
    x,
    y,
    width: Math.max(minSize, Math.min(width - x, Number(rect?.width) || minSize)),
    height: Math.max(minSize, Math.min(height - y, Number(rect?.height) || minSize)),
  };
}

export function logicalRectForElement(target, element, {
  width = 430,
  height = 932,
  minSize = 12,
  padding = 0,
} = {}) {
  if (!target || !element) return null;
  const targetRect = target.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const scaleX = width / Math.max(1, targetRect.width);
  const scaleY = height / Math.max(1, targetRect.height);
  const rawX = (elementRect.left - targetRect.left) * scaleX - padding;
  const rawY = (elementRect.top - targetRect.top) * scaleY - padding;
  const x = Math.max(0, Math.min(width, rawX));
  const y = Math.max(0, Math.min(height, rawY));
  return {
    x,
    y,
    width: Math.max(minSize, Math.min(width - x, elementRect.width * scaleX + padding * 2)),
    height: Math.max(minSize, Math.min(height - y, elementRect.height * scaleY + padding * 2)),
  };
}

export function drawPixelatedRegion(context, source, sourceRect, destinationRect, intensity) {
  const blockSize = Math.max(4, Math.round(intensity));
  const smallWidth = Math.max(1, Math.ceil(destinationRect.width / blockSize));
  const smallHeight = Math.max(1, Math.ceil(destinationRect.height / blockSize));
  const buffer = document.createElement("canvas");
  buffer.width = smallWidth;
  buffer.height = smallHeight;
  const bufferContext = buffer.getContext("2d");
  if (!bufferContext) return;
  bufferContext.imageSmoothingEnabled = true;
  bufferContext.drawImage(
    source,
    sourceRect.x,
    sourceRect.y,
    sourceRect.width,
    sourceRect.height,
    0,
    0,
    smallWidth,
    smallHeight,
  );
  context.save();
  context.imageSmoothingEnabled = false;
  context.drawImage(
    buffer,
    0,
    0,
    smallWidth,
    smallHeight,
    destinationRect.x,
    destinationRect.y,
    destinationRect.width,
    destinationRect.height,
  );
  context.restore();
}

export function drawBlurredRegion(context, source, sourceRect, destinationRect, intensity) {
  const strength = Math.max(2, Math.min(24, Number(intensity) || 2));
  const progress = (strength - 2) / 22;
  const resolutionRatio = Math.max(
    1 / Math.max(destinationRect.width, destinationRect.height),
    (1 - progress) ** 2,
  );
  const smallWidth = Math.max(1, Math.round(destinationRect.width * resolutionRatio));
  const smallHeight = Math.max(1, Math.round(destinationRect.height * resolutionRatio));
  const buffer = document.createElement("canvas");
  buffer.width = smallWidth;
  buffer.height = smallHeight;
  const bufferContext = buffer.getContext("2d");
  if (!bufferContext) return;
  bufferContext.imageSmoothingEnabled = true;
  bufferContext.imageSmoothingQuality = "high";
  bufferContext.drawImage(
    source,
    sourceRect.x,
    sourceRect.y,
    sourceRect.width,
    sourceRect.height,
    0,
    0,
    smallWidth,
    smallHeight,
  );

  if (strength >= 22) {
    const averageBuffer = document.createElement("canvas");
    averageBuffer.width = 1;
    averageBuffer.height = 1;
    const averageContext = averageBuffer.getContext("2d", { willReadFrequently: true });
    if (!averageContext) return;
    averageContext.imageSmoothingEnabled = true;
    averageContext.imageSmoothingQuality = "high";
    averageContext.drawImage(
      source,
      sourceRect.x,
      sourceRect.y,
      sourceRect.width,
      sourceRect.height,
      0,
      0,
      1,
      1,
    );
    let averageColor = "rgba(127, 127, 127, 1)";
    try {
      const [red, green, blue, alpha] = averageContext.getImageData(0, 0, 1, 1).data;
      averageColor = `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`;
    } catch {
      // Keep the opaque fallback if a future external source taints the browser canvas.
    }
    context.save();
    context.fillStyle = averageColor;
    context.fillRect(
      destinationRect.x,
      destinationRect.y,
      destinationRect.width,
      destinationRect.height,
    );
    context.restore();
    return;
  }

  const blurRadius = Math.min(7, 1.5 + (strength * .22));
  const padding = Math.ceil(blurRadius * 2);
  context.save();
  context.beginPath();
  context.rect(
    destinationRect.x,
    destinationRect.y,
    destinationRect.width,
    destinationRect.height,
  );
  context.clip();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.filter = `blur(${blurRadius}px)`;
  context.drawImage(
    buffer,
    0,
    0,
    smallWidth,
    smallHeight,
    destinationRect.x - padding,
    destinationRect.y - padding,
    destinationRect.width + (padding * 2),
    destinationRect.height + (padding * 2),
  );
  context.restore();
}

export function drawPrivacyEffect(context, source, {
  sourceRect,
  destinationRect,
  effectType = "blur",
  intensity = 12,
} = {}) {
  if (!context || !source || !sourceRect || !destinationRect) return;
  if (effectType === "pixelate") {
    drawPixelatedRegion(context, source, sourceRect, destinationRect, intensity);
  } else {
    drawBlurredRegion(context, source, sourceRect, destinationRect, intensity);
  }
}
