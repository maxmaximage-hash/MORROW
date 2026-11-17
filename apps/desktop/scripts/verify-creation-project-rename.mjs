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
  [host, "async function renameManagedProject", "Host 重命名实现"],
  [host, 'pathname === "/api/morrow/creation/rename-project"', "重命名 API"],
  [host, "projectName: nextName", "项目内部名称同步"],
  [bridge, 'case "renameManagedProject"', "桌面桥接重命名"],
  [preload, "renameManagedProject:", "预加载重命名入口"],
  [runtime, "onRename={requestRenameManagedProject}", "项目管理重命名按钮"],
  [runtime, "ProjectRenameDialog", "重命名对话框"],
  [runtime, 'tab.id === "profile" ? `${tab.label} · ${project.projectName || "未命名项目"}`', "顶部项目名称联动"],
]) assert.ok(source.includes(marker), `缺少${label}: ${marker}`);
console.log("creation project rename source checks passed");
