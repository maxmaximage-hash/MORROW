import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildMomentsExportItems } from "../src/modules/shared/moments-export-order.js";

const posts = [
  { id: "top", datetime: "2026-09-27", text: "最上面" },
  { id: "series-a", datetime: "2026-09-20", layoutMode: "single-series" },
  { id: "series-b", datetime: "2026-09-20", layoutMode: "single-series" },
  { id: "bottom", datetime: "2026-09-01", text: "最下面" },
];

const items = buildMomentsExportItems(posts);
assert.deepEqual(items.map(({ post, mainIndex, subIndex }) => [post.id, mainIndex, subIndex]), [
  ["top", 3, null],
  ["series-a", 2, 2],
  ["series-b", 2, 1],
  ["bottom", 1, null],
]);

const manual = buildMomentsExportItems([
  { id: "first", datetime: "2026-01-01", manualOrder: 2 },
  { id: "last", datetime: "2026-03-01", manualOrder: 0 },
  { id: "middle", datetime: "2026-02-01", manualOrder: 1 },
]);
assert.deepEqual(manual.map(({ post, mainIndex }) => [post.id, mainIndex]), [["last", 3], ["middle", 2], ["first", 1]]);

const appSource = await readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8");
assert.match(appSource, /buildMomentsExportItems\(project\.posts\)/, "批量与当前页导出必须共用倒序编号源");
assert.match(appSource, /activeExportItem\?\.mainIndex/, "当前页发布预览导出必须使用倒序主编号");
assert.doesNotMatch(appSource, /function buildBatchExportItems\(/, "编号逻辑不得在 App.jsx 保留第二套实现");

console.log("moments export order regression passed: bottom-to-top numbering, series sub-numbering and single-page naming");
