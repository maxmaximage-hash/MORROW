import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";

const imagePath = path.resolve(process.argv[2] || "");
assert.ok(process.argv[2], "请传入朋友圈主页完整长图 JPG 路径");

const expectedCounts = [4, 2, 4, 6, 3, 6, 6, 3, 4, 2, 6, 9];
const { data, info } = await sharp(imagePath).raw().toBuffer({ resolveWithObject: true });
assert.equal(info.width, 1290, "完整长图必须保持 430px 标准画布的 3 倍宽度");
assert.ok(info.height >= 5900, "12 条示例甲首页长图高度不得被截断");

const phoneLayoutWidth = 390;
const outputScale = info.width / phoneLayoutWidth;
const gridLeft = 81;
const timelineCell = 87;
const expectedTotal = expectedCounts.reduce((sum, count) => sum + count, 0);

function detectGridBands() {
  const scanLeft = Math.round(gridLeft * outputScale);
  const scanRight = Math.round((gridLeft + timelineCell) * outputScale);
  const scanTop = Math.round(405 * outputScale);
  const activity = [];
  for (let y = scanTop; y < info.height - 100; y += 1) {
    let active = 0;
    let samples = 0;
    for (let x = scanLeft; x < scanRight; x += 4) {
      const offset = (y * info.width + x) * info.channels;
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
      if (Math.max(red, green, blue) - Math.min(red, green, blue) > 14 || luminance < 225) active += 1;
      samples += 1;
    }
    activity.push(active / Math.max(1, samples));
  }
  const present = activity.map((_, index) => {
    let sum = 0;
    let samples = 0;
    for (let nearby = Math.max(0, index - 5); nearby <= Math.min(activity.length - 1, index + 5); nearby += 1) {
      sum += activity[nearby];
      samples += 1;
    }
    return sum / Math.max(1, samples) > 0.08;
  });
  for (let index = 0; index < present.length;) {
    if (present[index]) {
      index += 1;
      continue;
    }
    const start = index;
    while (index < present.length && !present[index]) index += 1;
    if (start > 0 && index < present.length && index - start <= 30) {
      for (let fill = start; fill < index; fill += 1) present[fill] = true;
    }
  }
  const rawBands = [];
  for (let index = 0; index < present.length;) {
    while (index < present.length && !present[index]) index += 1;
    const start = index;
    while (index < present.length && present[index]) index += 1;
    if (index - start > 70) rawBands.push([start + scanTop, index + scanTop]);
  }
  const expectedGridHeight = timelineCell * outputScale;
  return rawBands.flatMap(([start, end]) => {
    const parts = Math.max(1, Math.round((end - start) / (expectedGridHeight + 10)));
    return Array.from({ length: parts }, (_, index) => [start + ((end - start) * index) / parts, expectedGridHeight]);
  });
}

function cellsForCount(count) {
  if (count === 1) return [[0, 0, timelineCell, timelineCell]];
  if (count === 2) return [[0, 0, 43, 87], [44, 0, 43, 87]];
  if (count === 3) return [[0, 0, 43, 87], [44, 0, 43, 43], [44, 44, 43, 43]];
  if (count === 4) return [[0, 0, 43, 43], [44, 0, 43, 43], [0, 44, 43, 43], [44, 44, 43, 43]];
  const cell = 85 / 3;
  if (count === 6) {
    return [
      [0, 0, cell * 2 + 1, cell * 2 + 1],
      [(cell + 1) * 2, 0, cell, cell],
      [(cell + 1) * 2, cell + 1, cell, cell],
      [0, (cell + 1) * 2, cell, cell],
      [cell + 1, (cell + 1) * 2, cell, cell],
      [(cell + 1) * 2, (cell + 1) * 2, cell, cell],
    ];
  }
  return Array.from({ length: count }, (_, index) => [
    (index % 3) * (cell + 1),
    Math.floor(index / 3) * (cell + 1),
    cell,
    cell,
  ]);
}

function pixelStats([left, top, width, height]) {
  const inset = 0.18;
  const x = Math.round((left + width * inset) * outputScale);
  const y = Math.round((top + height * inset) * outputScale);
  const sampleWidth = Math.round(width * (1 - inset * 2) * outputScale);
  const sampleHeight = Math.round(height * (1 - inset * 2) * outputScale);
  let minimum = 255;
  let maximum = 0;
  let sum = 0;
  let sumSquares = 0;
  let samples = 0;
  for (let py = y; py < y + sampleHeight; py += 4) {
    for (let px = x; px < x + sampleWidth; px += 4) {
      const offset = (py * info.width + px) * info.channels;
      const luminance = data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722;
      minimum = Math.min(minimum, luminance);
      maximum = Math.max(maximum, luminance);
      sum += luminance;
      sumSquares += luminance * luminance;
      samples += 1;
    }
  }
  const mean = sum / Math.max(1, samples);
  return {
    range: maximum - minimum,
    deviation: Math.sqrt(Math.max(0, sumSquares / Math.max(1, samples) - mean * mean)),
  };
}

const results = [];
const gridBands = detectGridBands();
assert.equal(gridBands.length, expectedCounts.length, `应在首页长图中检测到 12 组真实图片，实际为 ${gridBands.length} 组`);
expectedCounts.forEach((count, postIndex) => {
  const gridTop = gridBands[postIndex][0] / outputScale;
  cellsForCount(count).forEach(([left, top, width, height], imageIndex) => {
    const stats = pixelStats([gridLeft + left, gridTop + top, width, height]);
    results.push({ post: postIndex + 1, image: imageIndex + 1, ...stats });
  });
});

assert.equal(results.length, expectedTotal, "长图必须逐格审核示例甲的 55 张图片");
const blankTiles = results.filter(({ range, deviation }) => range < 14 && deviation < 3);
assert.deepEqual(blankTiles, [], `完整长图仍包含灰白图片格：${JSON.stringify(blankTiles)}`);

console.log(JSON.stringify({
  imagePath,
  width: info.width,
  height: info.height,
  expectedCounts,
  checked: results.length,
  detectedGroups: gridBands.length,
  blankTiles: blankTiles.length,
  minimumRange: Math.min(...results.map(({ range }) => range)).toFixed(2),
  minimumDeviation: Math.min(...results.map(({ deviation }) => deviation)).toFixed(2),
}, null, 2));
