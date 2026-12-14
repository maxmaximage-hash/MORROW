// One image-space renderer for the editor, previews and the publishing Host.
// Regions are deliberately absent: they only reveal parts of this effect image.
export function privacyRasterSize(width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function privacyEffectMetrics(width, height, intensity = 12) {
  const strength = Math.max(2, Math.min(24, Number(intensity) || 12)) / 24;
  const shortSide = Math.min(width, height);
  return {
    block: Math.max(2, Math.round(shortSide * (.008 + .085 * strength ** 1.2))),
    radius: Math.max(1, Math.round(shortSide * (.004 + .1 * strength ** 1.5))),
  };
}

export function copyPrivacyBasePixels(source, target, rect = { x: 0, y: 0, width: target.width, height: target.height }) {
  const { data, width, height, originX = 0, originY = 0, imageWidth = width, imageHeight = height } = source;
  const output = target.data;
  // Identical bilinear sampling in Chromium and Node, including large images.
  // Source tiles include both neighboring samples; coordinates stay relative
  // to the complete image so tile seams do not change filtering or rounding.
  // Transparent input is flattened on black before filtering, never mixed with
  // transparent pixels outside the image or with the unredacted image below.
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    const sy = Math.max(0, (y + .5) * imageHeight / target.height - .5);
    const sy0 = Math.floor(sy), fy = sy - sy0;
    const y0 = sy0 - originY, y1 = Math.min(imageHeight - 1, sy0 + 1) - originY;
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const sx = Math.max(0, (x + .5) * imageWidth / target.width - .5);
      const sx0 = Math.floor(sx), fx = sx - sx0;
      const x0 = sx0 - originX, x1 = Math.min(imageWidth - 1, sx0 + 1) - originX;
      const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4;
      const c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
      const offset = (y * target.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const top = data[a + channel] * data[a + 3] / 255 * (1 - fx) + data[b + channel] * data[b + 3] / 255 * fx;
        const bottom = data[c + channel] * data[c + 3] / 255 * (1 - fx) + data[d + channel] * data[d + 3] / 255 * fx;
        output[offset + channel] = top * (1 - fy) + bottom * fy;
      }
      output[offset + 3] = 255;
    }
  }
  return target;
}

export function createPrivacyBase(source) {
  const size = privacyRasterSize(source.width, source.height);
  const target = { data: new Uint8ClampedArray(size.width * size.height * 4), ...size };
  return copyPrivacyBasePixels(source, target);
}

function mosaic(data, width, height, block) {
  const output = new Uint8ClampedArray(data.length);
  for (let top = 0; top < height; top += block) {
    for (let left = 0; left < width; left += block) {
      const right = Math.min(width, left + block), bottom = Math.min(height, top + block);
      const sums = [0, 0, 0];
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const offset = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) sums[channel] += data[offset + channel];
      }
      const count = (right - left) * (bottom - top);
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const offset = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) output[offset + channel] = sums[channel] / count;
        output[offset + 3] = 255;
      }
    }
  }
  return output;
}

function boxPass(input, output, width, height, radius, vertical) {
  const length = vertical ? height : width, lines = vertical ? width : height;
  const step = vertical ? width * 4 : 4, span = radius * 2 + 1;
  for (let line = 0; line < lines; line++) {
    const start = vertical ? line * 4 : line * width * 4;
    for (let channel = 0; channel < 3; channel++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += input[start + Math.max(0, Math.min(length - 1, i)) * step + channel];
      for (let i = 0; i < length; i++) {
        output[start + i * step + channel] = sum / span;
        sum += input[start + Math.min(length - 1, i + radius + 1) * step + channel]
          - input[start + Math.max(0, i - radius) * step + channel];
      }
    }
    for (let i = 0; i < length; i++) output[start + i * step + 3] = 255;
  }
}

export function applyPrivacyEffect(base, { effect = 'blur', intensity = 12 } = {}) {
  const { data, width, height } = base;
  const { block, radius } = privacyEffectMetrics(width, height, intensity);
  if (effect === 'pixelate') return { data: mosaic(data, width, height, block), width, height };
  // Three separable box passes approximate a Gaussian. Edge pixels are extended
  // at all four borders; alpha stays opaque even at the maximum radius.
  let input = data;
  const horizontal = new Uint8ClampedArray(data.length), output = new Uint8ClampedArray(data.length);
  for (let pass = 0; pass < 3; pass++) {
    boxPass(input, horizontal, width, height, radius, false);
    boxPass(horizontal, output, width, height, radius, true);
    input = output;
  }
  return { data: output, width, height };
}

export function createPrivacyRaster(source, options) {
  return applyPrivacyEffect(createPrivacyBase(source), options);
}
