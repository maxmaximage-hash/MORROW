import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(desktopRoot, relativePath), "utf8");
const [shared, simulator, workbench, mainStyles, simulatorStyles, styles, main, studio] = await Promise.all([
  read("src/modules/shared/moments-preview/index.jsx"),
  read("src/modules/creation-studio/runtime/App.jsx"),
  read("src/planner/PlannerDemo.jsx"),
  read("src/styles.css"),
  read("src/modules/creation-studio/runtime/styles.css"),
  read("src/modules/shared/moments-preview/styles.css"),
  read("src/main.jsx"),
  read("src/modules/creation-studio/index.jsx"),
]);

assert.match(shared, /export function MomentsPublishPreview\(/, "共享预览模块必须唯一导出可编辑发布页核心");
assert.match(shared, /data-moments-preview-core="publish"/, "共享发布页必须暴露稳定的核心身份标记");
assert.match(shared, /MomentsImageGridEditor/, "图片格替换必须属于共享编辑核心");
assert.match(shared, /onReplaceImage\?\.\(images\[index\], index, files\)/, "共享预览必须把目标图片和固定索引交给消费者");
assert.match(shared, /gridClassName=\"image-grid image-grid-publish\"/, "共享发布预览必须使用统一图片网格");

for (const [name, source] of [["朋友圈模拟器", simulator], ["发布工作台", workbench]]) {
  assert.match(source, /import[\s\S]*MomentsPublishPreview[\s\S]*from ["'][^"']*moments-preview\/index\.jsx["']/, `${name}必须导入共享发布预览核心`);
  assert.match(source, /<MomentsPublishPreview\b/, `${name}必须直接渲染共享发布预览核心`);
}
assert.doesNotMatch(simulator, /function PublishPreview\(/, "朋友圈模拟器不得保留本地发布预览副本");
assert.doesNotMatch(simulator, /function SortablePreviewImage\(/, "朋友圈模拟器不得保留本地预览图片格副本");
assert.doesNotMatch(workbench, /function PublishPreview\(/, "发布工作台不得保留本地发布预览副本");

assert.match(workbench, /onReplaceImage=\{replacePreviewImage\}/, "工作台共享预览必须接入目标格替换");
assert.match(workbench, /onUpdate\?\.\(\{ images: replaceMomentsImage\(post\.images, index, replacement\) \}\)/, "工作台替换必须写回统一 post\/asset 更新入口");
assert.match(workbench, /preview: <PostPreview[\s\S]*onUpdate=\{updatePost\}/, "预览替换必须和右侧编辑区共用 updatePost");
assert.match(workbench, /function plannerSnapshot\([\s\S]*posts: overridePosts \|\| persistentPosts,[\s\S]*assets: overrides\.assets \|\| assets,/, "更新后的图片必须进入包含 posts 和 assets 的 Library 保存快照");
assert.match(workbench, /onDataChange\?\.\(plannerSnapshot\(\)/, "工作台变更必须通过统一保存快照写回 Library");
assert.match(workbench, /function publishStagingPayload\([\s\S]*images: post\.images \|\| \[\]/, "发布与导出暂存必须读取同一份更新后 images");

assert.match(styles, /\.publish-sortable-image\.is-external-drop-target\s*\{[^}]*outline:\s*3px solid #07c160/s, "共享样式必须显示绿色目标框");
for (const selector of [".publish-screen", ".timeline-screen", ".detail-screen", ".image-preview-overlay"]) {
  assert.ok(styles.includes(`${selector} {`), `共享样式必须拥有${selector}`);
  for (const [name, source] of [["正式主样式", mainStyles], ["模拟器样式", simulatorStyles]]) {
    assert.equal(source.includes(`${selector} {`), false, `${name}不得保留${selector}副本`);
  }
}
assert.match(shared, /import "\.\/styles\.css"/, "直接使用共享预览的夹具也必须获得正式样式");
assert.match(main, /import "\.\/modules\/shared\/moments-preview\/styles\.css"/, "正式document必须加载共享样式");
assert.match(studio, /import momentsPreviewStyles from "\.\.\/shared\/moments-preview\/styles\.css\?inline"/, "模拟器ShadowRoot必须加载同一份样式");
assert.match(studio, /const creationStyles = \[[\s\S]*momentsPreviewStyles,/, "共享预览样式必须注入ShadowRoot");
assert.match(shared, /const defaultSensors = useMomentsMediaSensors\(\)/, "预览与编辑区必须共享拖拽传感器默认值");
assert.match(shared, /if \(onPickImages\) void onPickImages\(\)/, "共享预览必须保留宿主图片选择回调");

console.log("发布工作台共享预览核心契约通过：");
console.log("- 模拟器与工作台直接复用 MomentsPublishPreview，消费者无本地预览副本");
console.log("- 第二格拖入 -> updatePost -> 编辑区/保存快照 -> 发布与导出输入为同一 images");
console.log("- document与ShadowRoot装入同一预览样式，目标格选框和全部预览分支只有一个定义");
