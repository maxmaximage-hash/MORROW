import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [preview, styles, globalStyles, runtime] = await Promise.all([
  fs.readFile(path.join(root, "src/modules/shared/moments-preview/index.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/runtime/styles.css"), "utf8"),
  fs.readFile(path.join(root, "src/styles.css"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8"),
]);
for (const marker of ["className=\"image-preview-nav is-previous\"", "aria-label=\"上一张\"", "className=\"image-preview-nav is-next\"", "aria-label=\"下一张\""]) assert.ok(preview.includes(marker), `大图预览缺少：${marker}`);
for (const marker of [".image-preview-nav.is-previous { left:", ".image-preview-nav.is-next { right:", ".image-preview-nav { position: fixed"]) assert.ok(styles.includes(marker), `运行时导航样式缺少：${marker}`);
for (const marker of [".image-preview-annotated-frame {", "object-fit: contain", "max-width: calc(100vw - 88px)", "max-height: calc(100vh - 88px)", ".image-preview-lightbox-image { display: block; width: auto; height: auto;"]) assert.ok(globalStyles.includes(marker), `全局大图样式缺少：${marker}`);
assert.match(preview, /new window\.Image\(\)/, "大图预览必须读取原图尺寸");
assert.match(preview, /naturalSize\.width \* imageScale/, "大图预览必须按原图比例计算浮层尺寸");
assert.match(runtime, /onOpen=\{\(image, index\) => setPreviewImage\(\{ images: draft\.images, index \}\)\}/, "朋友圈编辑图片必须支持打开大图");
assert.match(runtime, /onOpen=\{openCanonicalImage\}/, "已发布内容编辑图片必须支持打开大图");
assert.match(runtime, /getFullImageSrc=\{\(image\) => image\?\.src \|\| displayImageSrc\(image, true\)\} onImageOpen=\{onImageOpen\}/, "详情预览必须保留大图索引回调");
console.log("preview navigation source checks passed");
