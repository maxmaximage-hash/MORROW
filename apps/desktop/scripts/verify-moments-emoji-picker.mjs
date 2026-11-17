import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const editor = await fs.readFile(path.join(root, "src/modules/shared/moments-editor/index.jsx"), "utf8");
const app = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8");
const styles = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/styles.css"), "utf8");
const emojiData = JSON.parse(await fs.readFile(path.join(root, "node_modules/emoji.json/emoji.json"), "utf8"));
for (const marker of ["MOMENTS_EMOJI_CATEGORIES", "最近使用", "MOMENTS_EMOJI_RECENT_KEY", "localStorage", "MomentsEmojiPicker"]) {
  assert.ok(editor.includes(marker), `emoji picker 缺少：${marker}`);
}
assert.ok((app.match(/<MomentsEmojiPicker/g) || []).length >= 2, "朋友圈模拟器与内容库编辑器都必须接入 emoji");
for (const marker of ["moments-emoji-panel", "moments-emoji-grid", "moments-emoji-trigger"]) assert.ok(styles.includes(marker), `emoji 样式缺少：${marker}`);
assert.ok(emojiData.length >= 5000, `完整 Unicode emoji 数据集数量不足：${emojiData.length}`);
assert.ok(new Set(emojiData.map((item) => item.group)).size >= 9, "emoji 数据集分类不足");
assert.match(editor, /emoji\.json/, "共享 picker 必须使用本地 Unicode emoji 数据集");
assert.match(editor, /MOMENTS_EMOJI_TOTAL/, "共享 picker 必须暴露完整 emoji 总数");
console.log("moments emoji picker source checks passed");
