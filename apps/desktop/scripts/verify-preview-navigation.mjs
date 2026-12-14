import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [preview, styles, globalStyles, runtime, viewer, main, studio, runtimeStyles] = await Promise.all([
  fs.readFile(path.join(root, "src/modules/shared/moments-preview/index.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/shared/moments-preview/styles.css"), "utf8"),
  fs.readFile(path.join(root, "src/styles.css"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/shared/moments-workspace/viewer.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/main.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/index.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/runtime/styles.css"), "utf8"),
]);
for (const marker of ["className=\"image-preview-nav is-previous\"", "aria-label=\"上一张\"", "className=\"image-preview-nav is-next\"", "aria-label=\"下一张\""]) assert.ok(preview.includes(marker), `大图预览缺少：${marker}`);
for (const marker of [".image-preview-nav.is-previous { left:", ".image-preview-nav.is-next { right:", ".image-preview-nav { position: fixed"]) assert.ok(styles.includes(marker), `运行时导航样式缺少：${marker}`);
for (const marker of [".image-preview-annotated-frame {", "object-fit: contain", "max-width: calc(100vw - 88px)", "max-height: calc(100vh - 88px)", ".image-preview-lightbox-image { display: block; width: auto; height: auto;"]) assert.ok(styles.includes(marker), `共享大图样式缺少：${marker}`);
for (const [name, source] of [["document", globalStyles], ["ShadowRoot", runtimeStyles]]) {
  assert.doesNotMatch(source, /\.image-preview-nav\s*\{|\.image-preview-lightbox-image\s*\{/, `${name}不得保留第二套大图导航或尺寸样式`);
}
assert.match(main, /import "\.\/modules\/shared\/moments-preview\/styles\.css"/, "document必须装入共享大图样式");
assert.match(studio, /import momentsPreviewStyles from "\.\.\/shared\/moments-preview\/styles\.css\?inline"/, "ShadowRoot必须装入同一共享大图样式");
assert.match(studio, /const creationStyles = \[[\s\S]*momentsPreviewStyles,/, "ShadowRoot不能只导入而不注入共享样式");
assert.match(preview, /new window\.Image\(\)/, "大图预览必须读取原图尺寸");
assert.match(preview, /naturalSize\.width \* imageScale/, "大图预览必须按原图比例计算浮层尺寸");
assert.match(runtime, /onOpen: \(image, index\) => imageViewer\.open\(index, draft\.images\)/, "朋友圈编辑图片必须把完整图组与点击索引交给共享viewer");
assert.match(runtime, /onOpen: openCanonicalImage/, "已发布内容编辑图片必须支持打开大图");
assert.match(runtime, /getFullImageSrc=\{\(image\) => image\?\.src \|\| displayImageSrc\(image, true\)\} onImageOpen=\{onImageOpen\}/, "详情预览必须保留大图索引回调");
assert.match(viewer, /createPortal\(<ImageLightbox[\s\S]*document\.body\)/, "共享大图必须脱离宿主裁切容器");
assert.match(viewer, /onIndexChange=\{\(index\) => changeIndex\(state\.id, index\)\}/, "左右导航必须回写当前共享会话索引");
assert.match(viewer, /session\.id !== sessionId/, "过期大图回调不得更新新会话");
assert.match(viewer, /defaultsRef\.current = defaults/, "共享会话必须读取最新宿主保存回调");
assert.match(viewer, /Math\.max\(0, Math\.min\(items\.length - 1/, "大图索引必须限制在当前图组范围内");
console.log("preview navigation source checks passed");
