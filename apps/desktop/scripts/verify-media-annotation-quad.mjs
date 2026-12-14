import assert from "node:assert/strict";
import sharp from "sharp";
import mediaAnnotationNode from "../src/modules/shared/media-annotation/quad-node.cjs";
import { normalizeMediaAnnotationRecipe } from "../src/modules/shared/media-annotation/index.mjs";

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

const rectangle = (left, top, right, bottom, id = 'region') => ({
  id, points: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }],
});
const fullRegion = rectangle(0, 0, 1, 1);
const privacyRecipe = (effect, intensity, regions = [fullRegion]) => ({ privacy: { enabled: true, effect, intensity, regions } });
const renderPrivacy = async (source, effect, intensity, regions) => (await mediaAnnotationNode.renderMediaAnnotationBuffer(source, privacyRecipe(effect, intensity, regions))).buffer;

// Region size and aspect ratio must never change the image's effect pixels.
// Compare small horizontal and tall vertical selections to the same pixels
// in a full-image effect, including selections touching the image boundary.
const strips = [rectangle(0, 0, 1, .2, 'short'), rectangle(0, .3, .2, 1, 'tall')];
const rawRgba = async (buffer) => sharp(buffer).ensureAlpha().raw().toBuffer();
for (const effect of ['pixelate', 'blur']) {
  for (const intensity of [2, 12, 24]) {
    const fullPixels = await rawRgba(await renderPrivacy(input, effect, intensity));
    const stripPixels = await rawRgba(await renderPrivacy(input, effect, intensity, strips));
    for (const [x, y] of [[0, 0], [width - 1, 0], [width - 2, 12], [0, 65], [15, height - 1], [20, 65]]) {
      const offset = (y * width + x) * 4;
      assert.deepEqual(stripPixels.subarray(offset, offset + 4), fullPixels.subarray(offset, offset + 4), `${effect} ${intensity}: 不同大小选区、贴边选区必须使用同一全图效果像素 (${x},${y})`);
    }
    const outsideOffset = (65 * width + 120) * 4;
    assert.deepEqual(stripPixels.subarray(outsideOffset, outsideOffset + 4), (await rawRgba(input)).subarray(outsideOffset, outsideOffset + 4), '选区外必须完整保留原图');
  }
}

// A transparent source makes accidental blur alpha loss observable instead
// of concealing it by compositing a translucent patch over an opaque JPG.
const transparentPixels = Buffer.alloc(width * height * 4);
for (let index = 0; index < width * height; index += 1) {
  transparentPixels[index * 4] = patternedPixels[index * 3];
  transparentPixels[index * 4 + 1] = patternedPixels[index * 3 + 1];
  transparentPixels[index * 4 + 2] = patternedPixels[index * 3 + 2];
}
const transparentInput = await sharp(transparentPixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
for (const intensity of [2, 12, 24]) {
  const pixels = await rawRgba(await renderPrivacy(transparentInput, 'blur', intensity));
  for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1], [1, 65], [90, 60]]) {
    assert.equal(pixels[(y * width + x) * 4 + 3], 255, `强度${intensity}的模糊层在图片四边和内部必须不透明`);
  }
}

const duplicateRegion = rectangle(.1, .1, .9, .9);
for (const effect of ['pixelate', 'blur']) {
  const single = await renderPrivacy(input, effect, 24, [duplicateRegion]);
  const duplicate = await renderPrivacy(input, effect, 24, [duplicateRegion, duplicateRegion]);
  assert.deepEqual(await rawRgba(duplicate), await rawRgba(single), '重复选区不能二次打码或改变边缘透明度');
}

function contrastEnergy(pixels, imageWidth, imageHeight) {
  let energy = 0;
  for (let y = 1; y < imageHeight; y += 1) {
    for (let x = 1; x < imageWidth; x += 1) {
      const offset = (y * imageWidth + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        energy += Math.abs(pixels[offset + channel] - pixels[offset - 4 + channel]);
        energy += Math.abs(pixels[offset + channel] - pixels[offset - imageWidth * 4 + channel]);
      }
    }
  }
  return energy;
}
const contrastFixture = Buffer.alloc(320 * 240 * 3);
for (let y = 0; y < 240; y += 1) {
  for (let x = 0; x < 320; x += 1) {
    const value = (Math.floor(x / 12) + Math.floor(y / 12)) % 2 ? 255 : 0;
    contrastFixture.fill(value, (y * 320 + x) * 3, (y * 320 + x + 1) * 3);
  }
}
const contrastInput = await sharp(contrastFixture, { raw: { width: 320, height: 240, channels: 3 } }).png().toBuffer();
const energies = [];
for (const intensity of [2, 12, 24]) energies.push(contrastEnergy(await rawRgba(await renderPrivacy(contrastInput, 'blur', intensity)), 320, 240));
assert.ok(energies[1] < energies[0] && energies[2] <= energies[1], `模糊增强不得让原图细节重新透出: ${energies}`);

const rotatedInput = await sharp(input).jpeg().withMetadata({ orientation: 6 }).toBuffer();
const rotatedResult = await mediaAnnotationNode.renderMediaAnnotationBuffer(rotatedInput, privacyRecipe('blur', 12, [rectangle(0, 0, .3, 1)]));
const rotatedMetadata = await sharp(rotatedResult.buffer).metadata();
assert.equal(rotatedResult.width, height, 'EXIF旋转后导出宽度必须使用实际像素宽');
assert.equal(rotatedResult.height, width, 'EXIF旋转后导出高度必须使用实际像素高');
assert.equal(rotatedMetadata.width, height);
assert.equal(rotatedMetadata.height, width);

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
