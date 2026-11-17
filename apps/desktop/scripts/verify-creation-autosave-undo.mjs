import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8");

for (const marker of [
  "projectSaveQueueRef",
  "projectSaveInFlightRef",
  "projectSaveNeedsFlushRef",
  "if (result !== true)",
  "projectAutoSaveTimerRef",
  "function queueProjectSave({ silent = true } = {})",
  "window.setTimeout(() => {",
  "}, 400);",
  "undoLastMomentsChange",
  "event.metaKey || event.ctrlKey",
  "aria-label=\"撤销上一步\"",
  "saving={activeWorkspace === \"chat\" ? savingChatArchive : savingProject}",
]) {
  assert.ok(source.includes(marker), `缺少自动保存/撤销契约：${marker}`);
}

console.log("creation autosave and undo source checks passed");
