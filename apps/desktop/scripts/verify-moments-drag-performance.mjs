import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { momentsDragItemId, momentsDragItemIds } from "../src/modules/shared/moments-editor/drag-identity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const largeLegacyImages = Array.from({ length: 9 }, (_, index) => `data:image/jpeg;base64,${String(index).repeat(4 * 1024 * 1024)}`);
const startedAt = performance.now();
const ids = momentsDragItemIds(largeLegacyImages, { prefix: "planner-image-performance-post" });
const elapsedMs = performance.now() - startedAt;

assert.equal(new Set(ids).size, 9, "九图拖动 ID 必须唯一");
assert(ids.every((id) => id.length <= 96), "拖动 ID 必须保持固定小尺寸");
assert(ids.every((id) => !id.includes("data:") && !id.includes("base64")), "拖动 ID 不得携带图片数据");
assert(elapsedMs < 50, `九图拖动 ID 生成过慢：${elapsedMs.toFixed(2)}ms`);
assert.equal(momentsDragItemId({ persistentId: "asset-image-123", index: 0 }), "asset-image-123", "已有短资产 ID 必须保持不变");
assert.equal(momentsDragItemId({ persistentId: largeLegacyImages[0], prefix: "publish", index: 2 }), "publish-2", "旧 Base64 ID 必须降级为位置 ID");

const [plannerSource, previewSource] = await Promise.all([
  fs.readFile(path.join(root, "src/planner/PlannerDemo.jsx"), "utf8"),
  fs.readFile(path.join(root, "src/modules/shared/moments-preview/index.jsx"), "utf8"),
]);
assert.match(plannerSource, /momentsDragItemIds\(post\.images/);
assert.doesNotMatch(plannerSource, /planner-image-\$\{index\}-\$\{plannerMediaSrc\(src\)\}/, "编辑区不得把图片 URL/Base64 拼入拖动 ID");
assert.match(previewSource, /momentsDragItemId\(\{ prefix: "moments-publish-image"/);
assert.doesNotMatch(previewSource, /moments-publish-image-\$\{index\}-\$\{defaultImageSrc\(image\)\}/, "共享预览不得把图片 URL/Base64 拼入拖动 ID");

console.log(`moments drag performance regression passed: 9 legacy 4MiB images -> ${ids.join(", ")} in ${elapsedMs.toFixed(2)}ms`);

