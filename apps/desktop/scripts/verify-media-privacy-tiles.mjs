import assert from "node:assert/strict";
import { createPrivacyRaster } from "../src/modules/shared/media-annotation/privacy-raster.mjs";
import { renderQuadPrivacyOverlay, rectangleQuad } from "../src/modules/shared/media-annotation/quad-renderer.js";

// Exercise the browser renderer's actual tile planner with a bounded Canvas
// readback stub. Shape masking is covered by the Electron pixel regression;
// here the invariant is that tiled source sampling equals whole-image RGBA.
const originalDocument = globalThis.document;
const originalImageData = globalThis.ImageData;
let processed = null;
let reads = [];
class ReadbackCanvas {
  width = 0;
  height = 0;
  getContext() {
    const canvas = this;
    return {
      clearRect() { canvas.crop = null; },
      drawImage(source, ...args) {
        if (!source.sourcePixels) return; // Effect compositing is tested in Chromium.
        assert.equal(args.length, 8, "原图必须按明确的源矩形分块读取");
        const [left, top, width, height, x, y, targetWidth, targetHeight] = args;
        assert.equal(x, 0);
        assert.equal(y, 0);
        assert.equal(width, targetWidth, "源块不能先由 Canvas 缩放");
        assert.equal(height, targetHeight);
        assert.ok(width <= canvas.width && height <= canvas.height);
        assert.ok(canvas.width <= 1024 && canvas.height <= 1024, "禁止创建原尺寸超大读取画布");
        canvas.crop = { source, left, top, width, height };
      },
      getImageData(x, y, width, height) {
        assert.equal(x, 0);
        assert.equal(y, 0);
        const crop = canvas.crop;
        assert.ok(crop, "读取必须对应一个原图源块");
        assert.equal(width, crop.width);
        assert.equal(height, crop.height);
        const data = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < height; row++) {
          const start = ((crop.top + row) * crop.source.naturalWidth + crop.left) * 4;
          data.set(crop.source.sourcePixels.subarray(start, start + width * 4), row * width * 4);
        }
        reads.push({ width, height });
        return { data, width, height };
      },
      putImageData(image) { processed = image; },
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
    };
  }
}

globalThis.document = { createElement(tag) { assert.equal(tag, "canvas"); return new ReadbackCanvas(); } };
globalThis.ImageData = class {
  constructor(data, width, height) { Object.assign(this, { data, width, height }); }
};

try {
  for (const [width, height] of [[800, 12000], [4097, 2163], [17, 3], [1, 12000]]) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = (x * 17 + y * 3) % 256;
      data[offset + 1] = (x * 5 + y * 13) % 256;
      data[offset + 2] = (x + y * 7) % 256;
      data[offset + 3] = (x + y) % 3 ? 255 : 171;
    }
    const source = { naturalWidth: width, naturalHeight: height, sourcePixels: data, src: `fixture:tiles-${width}x${height}` };
    reads = [];
    for (const effect of ["pixelate", "blur"]) {
      const expected = createPrivacyRaster({ data, width, height }, { effect, intensity: 18 });
      processed = null;
      const overlay = renderQuadPrivacyOverlay(source, { regions: [{ points: rectangleQuad() }], effectType: effect, intensity: 18 });
      assert.ok(processed, "浏览器路径必须产生效果像素");
      assert.equal(overlay.width, expected.width);
      assert.equal(overlay.height, expected.height);
      assert.deepEqual(processed.data, expected.data, `${width}×${height} ${effect} 分块采样必须逐字节等于整图采样`);
      for (let offset = 3; offset < processed.data.length; offset += 4) assert.equal(processed.data[offset], 255, "半透明原像素不得导致打码透底");
    }
    assert.ok(reads.length > 0);
    if (height > 1024 || width > 1024) assert.ok(reads.length > 1, "超大图必须分成多个读取块");
    assert.ok(reads.every((tile) => tile.width <= 1024 && tile.height <= 1024));
    console.log(`privacy tiles: ${width}×${height}, ${reads.length} bounded reads, blur/pixelate RGBA identical`);
  }
} finally {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
  if (originalImageData === undefined) delete globalThis.ImageData;
  else globalThis.ImageData = originalImageData;
}
