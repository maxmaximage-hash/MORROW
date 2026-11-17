import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8");
const styles = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/styles.css"), "utf8");

assert.match(source, /post-mini-grid-\$\{previewCount \|\| "empty"\}/, "已发布列表缩略图必须按实际可见数量挂载布局类");
assert.match(source, /images\.slice\(0, 4\)/, "缩略图最多渲染前四张图片");
assert.match(styles, /\.post-mini-grid-1 img\s*\{[^}]*grid-column: 1 \/ -1;[^}]*grid-row: 1 \/ -1;/, "1张图必须占满缩略图格");
assert.match(styles, /\.post-mini-grid-2\s*\{[^}]*grid-template-rows: 1fr;/, "2张图必须左右分割");
assert.match(styles, /\.post-mini-grid-3 img:last-child\s*\{[^}]*grid-column: 1 \/ -1;/, "3张图第三张必须横跨底部");
assert.match(styles, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/, "4张图必须使用2×2网格");
console.log("creation compact post thumbnail grid source checks passed");
