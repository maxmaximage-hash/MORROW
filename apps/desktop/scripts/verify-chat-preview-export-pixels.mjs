import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : "";
}

const previewPath = argument("--preview");
const exportPath = argument("--export");
const outputDirectory = argument("--out") || "/private/tmp/morrow-chat-pixel-diff";

assert.ok(
  previewPath && exportPath,
  "用法：node scripts/verify-chat-preview-export-pixels.mjs --preview <430×932预览截图> --export <导出JPG> [--out <证据目录>]",
);

const exportMetadata = await sharp(exportPath).metadata();
assert.equal(exportMetadata.width, 1290, "导出必须是 430×932 的 3 倍宽度 1290px");
assert.equal(exportMetadata.height, 2796, "导出必须是 430×932 的 3 倍高度 2796px");

const previewMetadata = await sharp(previewPath).metadata();
assert.ok(previewMetadata.width && previewMetadata.height, "无法读取预览截图尺寸");
assert.equal(
  previewMetadata.width / previewMetadata.height,
  430 / 932,
  "预览截图必须只包含 430×932 聊天画布，不得包含外部手机框或工作台",
);

const expectedPreviewWidth = 430 * 3;
const expectedPreviewHeight = 932 * 3;
const [preview, exported] = await Promise.all([
  sharp(previewPath)
    .resize(expectedPreviewWidth, expectedPreviewHeight, { kernel: sharp.kernel.nearest })
    .removeAlpha()
    .raw()
    .toBuffer(),
  sharp(exportPath).removeAlpha().raw().toBuffer(),
]);

let differingPixels = 0;
let differingChannels = 0;
let totalAbsoluteDifference = 0;
let maxChannelDifference = 0;
const heatmap = Buffer.alloc(expectedPreviewWidth * expectedPreviewHeight * 4);
for (let pixel = 0; pixel < expectedPreviewWidth * expectedPreviewHeight; pixel += 1) {
  const offset = pixel * 3;
  const heatmapOffset = pixel * 4;
  let pixelDifference = 0;
  for (let channel = 0; channel < 3; channel += 1) {
    const difference = Math.abs(preview[offset + channel] - exported[offset + channel]);
    pixelDifference = Math.max(pixelDifference, difference);
    totalAbsoluteDifference += difference;
    if (difference) differingChannels += 1;
    maxChannelDifference = Math.max(maxChannelDifference, difference);
  }
  if (pixelDifference) {
    differingPixels += 1;
    heatmap[heatmapOffset] = 255;
    heatmap[heatmapOffset + 1] = Math.max(0, 255 - pixelDifference * 2);
    heatmap[heatmapOffset + 2] = 0;
    heatmap[heatmapOffset + 3] = 255;
  }
}

await mkdir(outputDirectory, { recursive: true });
const report = {
  previewPath,
  exportPath,
  normalizedPreview: { width: expectedPreviewWidth, height: expectedPreviewHeight },
  exported: { width: exportMetadata.width, height: exportMetadata.height },
  differingPixels,
  differingChannels,
  totalPixels: expectedPreviewWidth * expectedPreviewHeight,
  totalAbsoluteDifference,
  maxChannelDifference,
  passed: differingPixels === 0,
};
await Promise.all([
  writeFile(path.join(outputDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`),
  sharp(heatmap, { raw: { width: expectedPreviewWidth, height: expectedPreviewHeight, channels: 4 } })
    .png()
    .toFile(path.join(outputDirectory, "diff-heatmap.png")),
]);

console.log(JSON.stringify(report, null, 2));
assert.equal(differingPixels, 0, `聊天预览与导出不一致：${differingPixels} 个像素不同；证据：${outputDirectory}`);
