import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [host, bridge, preload, runtime] = await Promise.all([
  fs.readFile(path.join(root, "src/modules/creation-studio/host/creation-host.mjs"), "utf8"),
  fs.readFile(path.join(root, "electron/creation-desktop.cjs"), "utf8"),
  fs.readFile(path.join(root, "electron/preload.cjs"), "utf8"),
  fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8"),
]);

for (const [source, marker, label] of [
  [host, "async function deleteManagedProject", "Host 删除项目实现"],
  [host, 'backups", "deleted-projects"', "可恢复回收区"],
  [host, 'pathname === "/api/morrow/creation/delete-project"', "删除项目 API"],
  [bridge, 'case "deleteManagedProject"', "桌面桥接删除项目"],
  [preload, "deleteManagedProject:", "预加载删除项目入口"],
  [runtime, "确认删除", "删除二次确认"],
  [runtime, "onDelete={deleteManagedProject}", "项目管理删除按钮"],
]) {
  assert.ok(source.includes(marker), `缺少${label}: ${marker}`);
}

console.log("creation project delete source checks passed");
