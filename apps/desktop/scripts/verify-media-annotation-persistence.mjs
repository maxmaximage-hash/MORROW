import assert from "node:assert/strict";
import {
  mediaAnnotationLayerOrder,
  mediaTextLayerForSize,
  normalizeMediaAnnotationRecipe,
  normalizeMediaAnnotationMap,
  patchMediaAnnotationMap,
  pruneMediaAnnotationMap,
  stableMediaIdentity,
} from "../src/modules/shared/media-annotation/index.mjs";

const assetId = "asset-test";
const first = { id: "media-a", src: "/api/morrow/media/a.jpg" };
const second = { id: "media-b", src: "/api/morrow/media/b.jpg" };
const third = { id: "media-c", src: "/api/morrow/media/c.jpg" };
const images = [first, second, third];
const initial = normalizeMediaAnnotationMap(null, images, assetId);
assert.deepEqual(images.map((media, index) => stableMediaIdentity(media, index, assetId)), ["media-a", "media-b", "media-c"]);
const patched = patchMediaAnnotationMap(initial, "media-b", {
  privacy: { enabled: true, effect: "pixelate", intensity: 18, regions: [{ id: "p1", x: 0.1, y: 0.2, width: 0.3, height: 0.2 }] },
  highlights: [{ id: "h1", x: 0.2, y: 0.2, width: 0.4, height: 0.3 }],
  text: [{ id: "t1", text: "标注", x: 0.1, y: 0.7 }],
}, images, assetId);
patched.byMediaId["media-b"].privacy.regions[0].rotation = 37;
const reordered = normalizeMediaAnnotationMap(patched, [third, second, first], assetId);
assert.equal(reordered.byMediaId["media-b"].privacy.effect, "pixelate");
assert.equal(reordered.byMediaId["media-b"].text[0].text, "标注");
assert.equal(reordered.byMediaId["media-b"].privacy.regions[0].rotation, 37);
assert.deepEqual(Object.keys(pruneMediaAnnotationMap(reordered, [second, first], assetId).byMediaId).sort(), ["media-a", "media-b"]);
assert.deepEqual(mediaAnnotationLayerOrder(reordered.byMediaId["media-b"]), ["original", "darkness", "privacy", "highlight", "text"]);
const pixelRecipe = normalizeMediaAnnotationRecipe({
  width: 1600,
  height: 2000,
  text: [{ id: "edge-text", text: "边缘文字", x: 1, y: 1, fontSize: 320 }],
});
assert.equal(pixelRecipe.text[0].x, 1, "1 像素坐标不能被解释为整幅图宽度");
assert.equal(pixelRecipe.text[0].y, 1);
assert.equal(pixelRecipe.text[0].fontSize, 320, "面板支持的字号必须在保存重开后保持");
assert.deepEqual(normalizeMediaAnnotationRecipe(pixelRecipe), pixelRecipe, "文字配方重复标准化应保持不变");
const resizedText = mediaTextLayerForSize(pixelRecipe, 3200, 4000).items[0];
assert.equal(resizedText.x, 2);
assert.equal(resizedText.y, 2);
assert.equal(resizedText.fontSize, 640);
const legacyText = mediaTextLayerForSize({ text: [{ text: "旧文字", x: 0.5, y: 0.25 }] }, 1600, 2000).items[0];
assert.equal(legacyText.x, 800, "无尺寸的旧配方继续兼容比例坐标");
assert.equal(legacyText.y, 500);
console.log("media annotation persistence: ok");
