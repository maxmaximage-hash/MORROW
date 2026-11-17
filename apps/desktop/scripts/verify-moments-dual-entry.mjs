import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sources = {
  simulator: "src/modules/creation-studio/runtime/App.jsx",
  workbench: "src/planner/PlannerDemo.jsx",
  editor: "src/modules/shared/moments-editor/index.jsx",
  preview: "src/modules/shared/moments-preview/index.jsx",
};

const content = Object.fromEntries(await Promise.all(
  Object.entries(sources).map(async ([name, relativePath]) => [name, await readFile(path.join(desktopRoot, relativePath), "utf8")]),
));

function expectSharedConsumer(name, sharedPath, symbols) {
  const source = content[name];
  assert.match(source, new RegExp(`from ["'][^"']*${sharedPath}["']`), `${name} must import ${sharedPath}`);
  for (const symbol of symbols) {
    assert.match(source, new RegExp(`\\b${symbol}\\b`), `${name} must consume shared ${symbol}`);
  }
}

const editorSymbols = [
  "MomentsTextField",
  "MomentsFancyTextTool",
  "MomentsLocationField",
  "MomentsSelectField",
  "MOMENTS_VISIBILITY_OPTIONS",
  "reorderMomentsImages",
  "replaceMomentsImage",
];
const previewSymbols = ["MomentsTimelinePreview", "MomentsPublishPreview", "PhoneDeviceFrame"];

expectSharedConsumer("simulator", "moments-editor/index.jsx", editorSymbols);
expectSharedConsumer("workbench", "moments-editor/index.jsx", editorSymbols);
expectSharedConsumer("simulator", "moments-preview/index.jsx", previewSymbols);
expectSharedConsumer("workbench", "moments-preview/index.jsx", previewSymbols);
assert.match(content.simulator, /MomentsDetailPreview/, "simulator must retain published detail preview from shared core");
assert.match(content.editor, /export function useMomentsExternalImageDrop\(/, "shared image editor must own external image drop handling");
assert.match(content.editor, /useMomentsExternalImageDrop\(\(files\) => onReplace\?\.\(index, files\)/, "shared image tile must route an external drop to the targeted replacement index");
assert.doesNotMatch(content.simulator, /function useMomentsExternalImageDrop\(/, "simulator must not duplicate external image drop handling");
assert.doesNotMatch(content.workbench, /function useMomentsExternalImageDrop\(/, "workbench must not duplicate external image drop handling");

assert.match(content.editor, /MOMENTS_VISIBILITY_OPTIONS = Object\.freeze/, "visibility options must have one shared definition");
assert.equal((content.simulator.match(/\["公开", "私密", "部分可见", "不给谁看"\]/g) || []).length, 0, "simulator must not duplicate visibility options");
assert.equal((content.workbench.match(/\["公开", "私密", "部分可见", "不给谁看"\]/g) || []).length, 0, "workbench must not duplicate visibility options");

for (const [name, source] of Object.entries(content)) {
  assert.equal(source.includes("字体转换"), false, `${name} must call the feature 花体字`);
}

console.log("朋友圈双入口共享契约通过：");
console.log("模拟器 -> shared.moments-editor -> 配文/花体字/图片排序替换/位置/可见范围");
console.log("发布工作台 -> shared.moments-editor -> 配文/花体字/图片排序替换/位置/可见范围 + 日期/时段/类型/标签/状态");
console.log("模拟器、发布工作台 -> shared.moments-preview -> 同一发布页/时间线预览核心");
