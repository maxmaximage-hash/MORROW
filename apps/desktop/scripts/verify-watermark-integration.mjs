import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  prepareMorrowPublishedImage,
  renderMorrowWatermarkedBuffer,
  renderMorrowWatermarkPreviewPayload,
  renderMorrowWatermarkVectorPreviewPayload,
  SHARED_WATERMARK_VERSION,
} from "../src/modules/private-domain/watermark/host.server.mjs";
import { shouldApplyPublishWatermark } from "../src/modules/private-domain/watermark/publish-watermark-policy.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const vendorRoot = path.join(root, "src/modules/shared/vendor");
const watermarkRoot = path.join(vendorRoot, "gravity-watermark-editor/1.1.2");
const quickExportLocal = path.join(vendorRoot, "gravity-quick-export/1.0.1");
const requireFromRoot = createRequire(path.join(root, "package.json"));
const localWatermark = requireFromRoot("@gravity/watermark-editor");
const localFontManager = requireFromRoot("@gravity/font-manager");
const sharedRequire = createRequire(path.join(watermarkRoot, "index.js"));
const sharp = sharedRequire("sharp");
const live = process.argv.includes("--live");
const execFileAsync = promisify(execFile);

async function assertVersionsAndDependencies() {
  assert.equal(SHARED_WATERMARK_VERSION, "1.1.2");
  assert.equal(localWatermark.version, "1.1.2");
  assert.equal(localFontManager.version, "1.1.2");
  const [watermarkPackage, rootPackage, rootSharpPackage, sharedSharpPackage, sharedFontkitPackage] = await Promise.all([
    fs.readFile(path.join(watermarkRoot, "package.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(root, "package.json"), "utf8").then(JSON.parse),
    fs.readFile(path.resolve(path.dirname(requireFromRoot.resolve("sharp")), "../package.json"), "utf8").then(JSON.parse),
    fs.readFile(path.resolve(path.dirname(sharedRequire.resolve("sharp")), "../package.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(root, "node_modules/fontkit/package.json"), "utf8").then(JSON.parse),
  ]);
  assert.equal(watermarkPackage.version, "1.1.2");
  assert.equal(rootPackage.dependencies.sharp, "^0.35.5");
  assert.equal(watermarkPackage.dependencies.sharp, rootPackage.dependencies.sharp);
  assert.equal(rootSharpPackage.version, "0.35.5");
  assert.equal(sharedSharpPackage.version, rootSharpPackage.version);
  assert.equal(sharedFontkitPackage.version, "2.0.4");
}

async function assertOldImplementationRemoved() {
  await assert.rejects(fs.stat(path.join(root, "src/modules/private-domain/watermark/settings.js")));
  await assert.rejects(fs.stat(path.join(root, "src/modules/private-domain/watermark/server.mjs")));
  const sources = await Promise.all([
    fs.readFile(path.join(root, "src/modules/private-domain/watermark/index.jsx"), "utf8"),
    fs.readFile(path.join(root, "src/modules/private-domain/watermark/state.js"), "utf8"),
    fs.readFile(path.join(root, "src/modules/private-domain/watermark/host.server.mjs"), "utf8"),
    fs.readFile(path.join(root, "src/host/morrow-host.mjs"), "utf8"),
    fs.readFile(path.join(root, "vite.config.mjs"), "utf8"),
  ]);
  const joined = sources.join("\n");
  assert.doesNotMatch(joined, /MAX 默认水印|text:\s*["']MAX["']/);
  assert.doesNotMatch(joined, /gravity-(?:watermark-editor|font-manager)\/1\.1\.0/);
  assert.match(joined, /renderMorrowWatermarkedBuffer/);
  assert.match(joined, /renderMorrowWatermarkPreviewPayload/);
  assert.match(joined, /quality: exportOptions\.compressionMode === "size" \? 100 : exportOptions\.quality/);
  assert.match(joined, /for \(let index = 0; index < previewList\.length; index \+= 1\)/);
  assert.match(joined, /await onProgress\(\{/);
}

async function assertPublishWatermarkBoundaries() {
  assert.equal(shouldApplyPublishWatermark({ previewEnabled: true, watermark: { text: "MORROW", opacity: 0 } }), false);
  const [stateSource, plannerSource] = await Promise.all([
    fs.readFile(path.join(root, "src/modules/private-domain/watermark/state.js"), "utf8"),
    fs.readFile(path.join(root, "src/planner/PlannerDemo.jsx"), "utf8"),
  ]);
  assert.match(
    stateSource,
    /export function publishWatermarkPreset\(state\)/,
    "发布水印必须经过独立、可测试的策略入口",
  );
  const stagingPayload = plannerSource.match(/function publishStagingPayload\([\s\S]*?\n}\n\nfunction plannerImageObjects/);
  assert.ok(stagingPayload, "发布暂存 payload 必须存在");
  assert.match(plannerSource, /publishWatermarkPreset\(watermark\)/, "工作台归集应与水印预览共用开关");
  assert.match(plannerSource, /<PostPreview [^\n]*previewWatermark=\{previewWatermark\}/, "预览应使用同一个生效水印");
  assert.match(plannerSource, /publishStagingPayload\(content, destination, previewWatermark\)/, "归集与投送应使用预览的生效水印");
  assert.match(stagingPayload[0], /watermark: previewWatermark,/, "普通图片和 Live 封面均应传递水印");
  assert.doesNotMatch(stagingPayload[0], /watermarkExportOptions/, "归集不得携带压缩设置");
}

async function assertQuickExportContract() {
  const source = await fs.readFile(path.join(quickExportLocal, "browser.js"), "utf8");
  assert.match(source, /const VERSION = '1\.0\.1'/);
  assert.match(source, /quality\.disabled = !qualityActive/);
  assert.match(source, /size\.disabled = qualityActive/);
  assert.match(source, /async onProgress\(/);
  assert.match(source, /await nextPaint\(\)/);
}

function assertSchemaAndPresets() {
  const empty = localWatermark.schema.emptyWatermark();
  assert.equal(empty.text, "");
  assert.equal(localWatermark.schema.hasWatermarkContent(empty), false);
  const normalized = localWatermark.schema.normalizeWatermark({ text: "MORROW", opacity: 2, rotation: 500 });
  assert.equal(normalized.text, "MORROW");
  assert.equal(normalized.opacity, 1);
  assert.equal(normalized.rotation, 360);
  const created = localWatermark.presets.createPreset([], {
    ...empty,
    text: "MORROW",
  }, "验收预设", () => "preset-acceptance");
  assert.equal(created.preset.id, "preset-acceptance");
  assert.equal(created.preset.watermark.text, "MORROW");
  assert.equal(localWatermark.presets.findPreset(created.presets, "preset-acceptance")?.name, "验收预设");
  assert.deepEqual(
    localWatermark.presets.normalizePresets([...created.presets, created.preset, { id: "invalid" }]),
    [created.preset],
  );
}

function assertFontClassification() {
  const classifier = localFontManager.classifier;
  const classification = localFontManager.classification;
  const metadata = {
    ArialMT: {
      language: "exclude",
      style: "sans",
      confidence: "high",
      coverage: {
        latin: 1,
        han: 0,
      },
    },
  };
  const arial = {
    family: "Arial",
    faces: [{ fullName: "Arial", postscriptName: "ArialMT" }],
  };
  const arialHebrew = {
    family: "Arial Hebrew",
    faces: [{ fullName: "Arial Hebrew", postscriptName: "ArialHebrew" }],
  };
  assert.equal(classifier.classifyFont(arial, { metadata, classification }), "latin-sans");
  assert.equal(classifier.classifyFont(arialHebrew, { metadata, classification }), null);
}

async function rawPixels(input) {
  const result = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return result;
}

async function assertPixelsEqual(left, right, message) {
  const [a, b] = await Promise.all([rawPixels(left), rawPixels(right)]);
  assert.deepEqual(
    { width: a.info.width, height: a.info.height, channels: a.info.channels },
    { width: b.info.width, height: b.info.height, channels: b.info.channels },
    `${message}：尺寸必须一致`,
  );
  assert.equal(Buffer.compare(a.data, b.data), 0, `${message}：像素必须完全一致`);
}

function dataUrlBuffer(dataUrl) {
  return Buffer.from(String(dataUrl).split(",", 2)[1] || "", "base64");
}

async function runVendorRendererCase({ settings, inputPath, outputDirectory, width, height }) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const settingsPath = path.join(outputDirectory, "settings.json");
  await fs.writeFile(settingsPath, JSON.stringify(settings), "utf8");
  const runner = `
    const fs = require('fs');
    const path = require('path');
    const [modulePath, settingsPath, inputPath, outputDirectory, width, height] = process.argv.slice(1);
    const watermark = require(modulePath);
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    (async () => {
      const preview = await watermark.renderWatermarkPreviewPayload(settings, Number(width), Number(height));
      const vector = await watermark.renderWatermarkVectorPreviewPayload(settings, Number(width), Number(height));
      const layer = await watermark.renderWatermarkLayer(settings, Number(width), Number(height));
      fs.writeFileSync(path.join(outputDirectory, 'preview.json'), JSON.stringify(preview));
      fs.writeFileSync(path.join(outputDirectory, 'vector.json'), JSON.stringify(vector));
      fs.writeFileSync(path.join(outputDirectory, 'layer.png'), layer);
      await watermark.renderWatermarked(inputPath, path.join(outputDirectory, 'export.png'), {
        watermark: settings,
        format: 'png',
        maxWidth: 2560,
        quality: 94
      });
    })().catch((error) => {
      console.error(error && error.stack || error);
      process.exitCode = 1;
    });
  `;
  await execFileAsync(process.execPath, [
    "-e",
    runner,
    path.join(watermarkRoot, "index.js"),
    settingsPath,
    inputPath,
    outputDirectory,
    String(width),
    String(height),
  ], {
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      NODE_PATH: [
        path.join(watermarkRoot, "node_modules"),
        path.join(root, "node_modules"),
      ].join(path.delimiter),
    },
  });
  return {
    preview: JSON.parse(await fs.readFile(path.join(outputDirectory, "preview.json"), "utf8")),
    vector: JSON.parse(await fs.readFile(path.join(outputDirectory, "vector.json"), "utf8")),
    layer: await fs.readFile(path.join(outputDirectory, "layer.png")),
    output: await fs.readFile(path.join(outputDirectory, "export.png")),
  };
}

async function compareRendererCase({
  name,
  settings,
  inputPath,
  inputBuffer,
  temporaryRoot,
  width,
  height,
}) {
  const resolveImagePath = async (value) => value;
  const vendor = await runVendorRendererCase({
    settings,
    inputPath,
    outputDirectory: path.join(temporaryRoot, `${name}-vendor`),
    width,
    height,
  });
  const [morrowPreview, morrowVector] = await Promise.all([
    renderMorrowWatermarkPreviewPayload(settings, width, height, resolveImagePath),
    renderMorrowWatermarkVectorPreviewPayload(settings, width, height, resolveImagePath),
  ]);
  assert.deepEqual(morrowPreview, vendor.preview, `${name}：MORROW 预览 payload 必须与本地水印模块一致`);
  assert.deepEqual(morrowVector, vendor.vector, `${name}：MORROW 矢量快速预览必须与本地水印模块一致`);

  const morrowLayer = await localWatermark.renderWatermarkLayer(settings, width, height);
  await assertPixelsEqual(vendor.layer, morrowLayer, `${name}：透明水印层`);

  const morrowOutput = await renderMorrowWatermarkedBuffer(inputBuffer, ".png", settings, {
    temporaryRoot,
    resolveImagePath,
    maxWidth: 2560,
    quality: 94,
  });
  assert.equal(morrowOutput.extension, ".png");
  await assertPixelsEqual(vendor.output, morrowOutput.buffer, `${name}：真实导出`);

  if (live) {
    const response = await fetch("http://127.0.0.1:4177/api/watermark-preview-layout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings, width, height }),
    });
    assert.equal(response.ok, true, `${name}：4177 预览 API 必须成功`);
    assert.deepEqual(await response.json(), vendor.preview, `${name}：4177 预览 API 必须与本地水印模块一致`);
  }
  return morrowPreview;
}

async function assertRenderers() {
  const qaRoot = path.resolve(root, "../../data/qa/watermark-integration");
  await fs.mkdir(qaRoot, { recursive: true });
  const temporaryRoot = await fs.mkdtemp(path.join(qaRoot, "run-"));
  const resolveImagePath = async (value) => value;
  try {
    const width = 720;
    const height = 480;
    const inputPath = path.join(temporaryRoot, "input.png");
    const inputBuffer = await sharp({
      create: {
        width,
        height,
        channels: 4,
        background: { r: 84, g: 111, b: 136, alpha: 1 },
      },
    })
      .composite([{
        input: Buffer.from('<svg width="720" height="480"><rect x="60" y="70" width="360" height="250" rx="40" fill="#d8b089"/><circle cx="575" cy="145" r="85" fill="#45534a"/></svg>'),
      }])
      .png()
      .toBuffer();
    await fs.writeFile(inputPath, inputBuffer);

    const textSettings = localWatermark.schema.normalizeWatermark({
      enabled: true,
      type: "text",
      text: "MORROW Gravity\n共享水印 1.1.2",
      fontFamily: "Arial",
      fontFace: "Arial",
      fontPostscriptName: "ArialMT",
      fontPath: "/System/Library/Fonts/Supplemental/Arial.ttf",
      fontWeight: 400,
      fontStyle: "normal",
      position: "center-left",
      textAlign: "left",
      opacity: 0.67,
      scale: 0.18,
      scaleMode: "proportional",
      letterSpacing: 0.12,
      lineSpacing: 1.45,
      color: "#f7f1e8",
      rotation: 23,
      shadowEnabled: true,
      shadowColor: "#102030",
      shadowOpacity: 0.46,
      shadowOffset: 4,
      shadowRadius: 18,
      shadowAngle: -35,
      offsetX: 0.08,
      offsetY: -0.04,
    });
    const textPreview = await compareRendererCase({
      name: "text",
      settings: textSettings,
      inputPath,
      inputBuffer,
      temporaryRoot,
      width,
      height,
    });
    assert.equal(textPreview.placements.length, 1);
    assert.equal(textPreview.assets.length, 1);

    const emptySettings = localWatermark.schema.emptyWatermark();
    const emptyPreview = await compareRendererCase({
      name: "empty",
      settings: emptySettings,
      inputPath,
      inputBuffer,
      temporaryRoot,
      width,
      height,
    });
    assert.deepEqual(emptyPreview.placements, []);
    assert.deepEqual(emptyPreview.assets, []);
    const emptyLayer = await localWatermark.renderWatermarkLayer(emptySettings, width, height);
    const emptyLayerPixels = await rawPixels(emptyLayer);
    for (let index = 3; index < emptyLayerPixels.data.length; index += 4) {
      assert.equal(emptyLayerPixels.data[index], 0, "空文字必须生成全透明水印层");
    }

    const largeWidth = 2400;
    const largeHeight = 1800;
    const largeOriginal = await sharp(crypto.randomBytes(largeWidth * largeHeight * 3), {
      raw: { width: largeWidth, height: largeHeight, channels: 3 },
    }).jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();
    const untouched = await prepareMorrowPublishedImage(largeOriginal, ".jpg", emptySettings, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-default"),
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 0,
    });
    assert.equal(untouched.transformed, false, "默认发布导出不得重新编码无水印原图");
    assert.equal(Buffer.compare(untouched.buffer, largeOriginal), 0, "默认发布导出必须逐字节保留无水印原图");

    const disabledText = await prepareMorrowPublishedImage(largeOriginal, ".jpg", {
      ...textSettings,
      enabled: false,
    }, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-disabled-watermark"),
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 0,
    });
    assert.equal(disabledText.transformed, false, "关闭水印后准备发布不得渲染已保存的水印文本");
    assert.equal(Buffer.compare(disabledText.buffer, largeOriginal), 0, "关闭水印后准备发布必须逐字节保留原图");

    const previewDisabledPayloadWatermark = shouldApplyPublishWatermark({ previewEnabled: false, watermark: textSettings })
      ? textSettings
      : null;
    assert.equal(previewDisabledPayloadWatermark, null, "工作台关闭水印后发布 payload 不得携带水印");
    const previewDisabled = await prepareMorrowPublishedImage(largeOriginal, ".jpg", previewDisabledPayloadWatermark, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-preview-disabled"),
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 0,
    });
    assert.equal(previewDisabled.transformed, false, "工作台关闭水印后准备发布不得重新编码原图");
    assert.equal(Buffer.compare(previewDisabled.buffer, largeOriginal), 0, "工作台关闭水印后准备发布必须逐字节保留原图");

    const previewEnabledPayloadWatermark = shouldApplyPublishWatermark({ previewEnabled: true, watermark: textSettings })
      ? textSettings
      : null;
    assert.equal(previewEnabledPayloadWatermark, textSettings, "工作台开启水印且水印有内容时发布 payload 必须携带水印");

    const watermarkedOriginalSize = await prepareMorrowPublishedImage(largeOriginal, ".jpg", textSettings, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-watermark"),
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 0,
    });
    assert.equal(watermarkedOriginalSize.transformed, true);
    assert.equal(watermarkedOriginalSize.metadata.width, largeWidth, "水印导出默认必须保留原始宽度");
    assert.equal(watermarkedOriginalSize.metadata.height, largeHeight, "水印导出默认必须保留原始高度");

    const limited = await prepareMorrowPublishedImage(largeOriginal, ".jpg", emptySettings, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-limited"),
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 2,
    });
    assert.ok(limited.buffer.length <= 2_000_000, "设置 2 MB 后每张发布图片必须不超过 2,000,000 字节");

    const pngLimited = await prepareMorrowPublishedImage(largeOriginal, ".jpg", emptySettings, {
      resolveImagePath,
      temporaryRoot: path.join(temporaryRoot, "publish-png-limited"),
      format: "png",
      forceFormat: true,
      maxWidth: 0,
      quality: 100,
      maxFileSizeMb: 2,
    });
    assert.equal(pngLimited.extension, ".png");
    assert.ok(pngLimited.buffer.length <= 2_000_000, "PNG 也必须严格不超过 2,000,000 字节");

    const logoPath = path.join(temporaryRoot, "transparent-logo.png");
    await sharp({
      create: {
        width: 180,
        height: 90,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    }).composite([{
      input: Buffer.from('<svg width="180" height="90"><path d="M18 72L52 18h52l34 54z" fill="#ff7043" fill-opacity=".82"/><circle cx="140" cy="26" r="18" fill="#fff" fill-opacity=".55"/></svg>'),
    }]).png().toFile(logoPath);
    const imageSettings = localWatermark.schema.normalizeWatermark({
      enabled: true,
      type: "image",
      imagePath: logoPath,
      position: "top-center",
      opacity: 0.73,
      scale: 0.22,
      scaleMode: "fill",
      density: 5,
      rotation: -17,
      offsetX: 0.04,
      offsetY: 0.06,
      shadowEnabled: true,
    });
    const imagePreview = await compareRendererCase({
      name: "transparent-image",
      settings: imageSettings,
      inputPath,
      inputBuffer,
      temporaryRoot,
      width,
      height,
    });
    assert.ok(imagePreview.placements.length > 1, "平铺图形水印必须生成多个 placement");
    const firstAsset = await rawPixels(dataUrlBuffer(imagePreview.assets[0].dataUrl));
    assert.ok(firstAsset.data.some((value, index) => index % 4 === 3 && value === 0), "透明 PNG 水印必须保留透明像素");
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

async function main() {
  await assertVersionsAndDependencies();
  await assertOldImplementationRemoved();
  await assertPublishWatermarkBoundaries();
  await assertQuickExportContract();
  assertSchemaAndPresets();
  assertFontClassification();
  await assertRenderers();
  console.log(JSON.stringify({
    ok: true,
    live,
    watermarkEditor: localWatermark.version,
    fontManager: localFontManager.version,
    quickExport: "1.0.1",
    cases: ["text", "empty", "transparent-image"],
    publishExport: ["byte-identical-default", "disabled-watermark-byte-identical", "watermark-original-dimensions", "jpeg-2mb-limit", "png-2mb-limit"],
  }, null, 2));
}

await main();
