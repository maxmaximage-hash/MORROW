import assert from "node:assert/strict";
import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import mediaAnnotationNode from "../src/modules/shared/media-annotation/quad-node.cjs";
import { normalizeMediaAnnotationRecipe } from "../src/modules/shared/media-annotation/index.mjs";

const browserRenderer = fs.readFileSync(path.resolve(decodeURIComponent(new URL("../src/modules/shared/media-annotation/quad-renderer.js", import.meta.url).pathname)), "utf8");
assert.match(browserRenderer, /baseContext\.drawImage\(source, 0, 0, base\.width, base\.height\)/, "浏览器预览必须先建立与目标画布同尺寸的底图");
assert.match(browserRenderer, /const sourceBounds = quadBounds\(destinationPoints\)/, "模糊取样和四边形绘制必须共享同一目标坐标系");

const width = 180;
const height = 120;
const patternedPixels = Buffer.alloc(width * height * 3);
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 3;
    patternedPixels[offset] = x % 2 ? 220 : 20;
    patternedPixels[offset + 1] = y % 2 ? 190 : 40;
    patternedPixels[offset + 2] = (x + y) % 3 ? 30 : 210;
  }
}
const input = await sharp(patternedPixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
const recipe = normalizeMediaAnnotationRecipe({
  width,
  height,
  privacy: {
    enabled: true,
    effect: "pixelate",
    intensity: 18,
    regions: [{
      id: "quad-1",
      points: [{ x: .12, y: .12 }, { x: .78, y: .2 }, { x: .7, y: .86 }, { x: .2, y: .72 }],
    }],
  },
  text: [{ id: "text-1", text: "MORROW", x: 12, y: 20, fontSize: 18, color: "#ffffff" }],
});
const rendered = await mediaAnnotationNode.renderMediaAnnotationBuffer(input, recipe);
const privacyOnly = await mediaAnnotationNode.renderMediaAnnotationBuffer(input, { ...recipe, textVisible: false });
assert.equal(rendered.width, width);
assert.equal(rendered.height, height);
assert.ok(rendered.buffer.length > 0);
const originalPixels = await sharp(input).raw().toBuffer();
const renderedPixels = await sharp(rendered.buffer).raw().toBuffer();
assert.notDeepEqual(renderedPixels, originalPixels, "四边形打码和文字层必须改变输出像素");
assert.notDeepEqual(rendered.buffer, privacyOnly.buffer, "隐藏文字后导出不能继续合成文字层");
assert.equal(recipe.privacy.regions[0].points.length, 4);

const privacySample = { left: 95, top: 65, width: 15, height: 15 };
const samplePixels = async (buffer) => sharp(buffer).extract(privacySample).ensureAlpha().raw().toBuffer();
assert.deepEqual(await samplePixels(rendered.buffer), await samplePixels(privacyOnly.buffer), "文字合成后必须保留同一区域的隐私像素");
assert.notDeepEqual(await samplePixels(privacyOnly.buffer), await samplePixels(input), "用于隐私回归的底图必须包含被实际打码的不同像素");

const textInput = await sharp({ create: { width: 480, height: 320, channels: 3, background: '#000000' } }).png().toBuffer();
const textAnnotation = { id: 'mapping', text: 'WIDE\nI', x: 35, y: 30, fontSize: 22, fontFamily: 'Arial', color: '#ffffff', textAlign: 'right', lineSpacing: 1.28, letterSpacing: .08 };
const smallerRecipe = { width: 240, height: 160, text: [textAnnotation] };
const equivalentRecipe = { width: 480, height: 320, text: [{ ...textAnnotation, x: 70, y: 60, fontSize: 44 }] };
const mappedText = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, smallerRecipe);
const fullSizeText = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, equivalentRecipe);
assert.deepEqual(mappedText.buffer, fullSizeText.buffer, "recipe 的文字坐标和字号必须按原图尺寸映射，不能直接使用编辑器像素");

async function whiteBounds(buffer, top = 0, bottom = 320) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const points = [];
  for (let y = top; y < Math.min(bottom, info.height); y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      if (data[offset] > 200 && data[offset + 1] > 200 && data[offset + 2] > 200) points.push([x, y]);
    }
  }
  assert.ok(points.length, '文字必须出现在预期的图像范围内');
  return { left: Math.min(...points.map(([x]) => x)), right: Math.max(...points.map(([x]) => x)), top: Math.min(...points.map(([, y]) => y)), bottom: Math.max(...points.map(([, y]) => y)) };
}

const alignedBase = { width: 480, height: 320, text: [{ ...textAnnotation, x: 70, y: 60, fontSize: 32, letterSpacing: 0, textAlign: 'left' }] };
const leftAligned = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, alignedBase);
const rightAligned = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { ...alignedBase, text: [{ ...alignedBase.text[0], textAlign: 'right' }] });
assert.deepEqual(await whiteBounds(leftAligned.buffer, 60, 100), await whiteBounds(rightAligned.buffer, 60, 100), "切换多行对齐不得移动最长行的 top-left 盒子");
assert.ok((await whiteBounds(rightAligned.buffer, 105, 145)).left > (await whiteBounds(leftAligned.buffer, 105, 145)).left + 30, "右对齐应只把短行移到同一个文字盒子的右边");

const spaced = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { ...alignedBase, text: [{ ...alignedBase.text[0], letterSpacing: .3 }] });
assert.ok((await whiteBounds(spaced.buffer)).right > (await whiteBounds(leftAligned.buffer)).right + 20, '发布文字必须保留字间距');
const italic = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { ...alignedBase, text: [{ ...alignedBase.text[0], fontStyle: 'italic' }] });
assert.notDeepEqual(italic.buffer, leftAligned.buffer, '发布文字必须保留斜体');
const rotated = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { width: 480, height: 320, text: [{ ...alignedBase.text[0], text: 'W', x: 100, y: 80, rotation: 180 }] });
const rotatedBounds = await whiteBounds(rotated.buffer);
assert.ok(rotatedBounds.left >= 99 && rotatedBounds.top >= 79, '旋转必须围绕文字盒中心，不能把文字从 top-left 锚点旋出原位置');
const shadow = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { ...alignedBase, text: [{ ...alignedBase.text[0], shadowEnabled: true, shadowColor: '#ff0000', shadowOpacity: 1, shadowOffset: 12, shadowRadius: 0, shadowAngle: 0 }] });
const shadowPixels = await sharp(shadow.buffer).ensureAlpha().raw().toBuffer();
assert.ok(shadowPixels.some((value, index) => index % 4 === 0 && value > 100 && shadowPixels[index + 1] < 30 && shadowPixels[index + 2] < 30), '发布文字必须合成有颜色、偏移和透明度的阴影');
const fallbackText = await mediaAnnotationNode.renderMediaAnnotationBuffer(textInput, { width: 480, height: 320, text: [{ ...alignedBase.text[0], text: '中文\n 标注', fontFamily: 'PingFang SC', fontFace: 'PingFangSC-Regular' }] });
assert.ok((await whiteBounds(fallbackText.buffer)).right > 70, '无可用字形路径时仍必须通过宿主字体文本渲染');
console.log("media annotation quad renderer: ok");
