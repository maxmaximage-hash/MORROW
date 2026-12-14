import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const host = await fs.readFile(path.join(here, "../src/modules/creation-studio/host/creation-host.mjs"), "utf8");
const runtime = await fs.readFile(path.join(here, "../src/modules/creation-studio/runtime/App.jsx"), "utf8");
const bridge = await fs.readFile(path.join(here, "../electron/creation-desktop.cjs"), "utf8");

const required = [
  [host, "projectSaveQueues", "per-project single-writer queue"],
  [host, "PROJECT_REVISION_CONFLICT", "revision/hash CAS"],
  [host, "PROJECT_SNAPSHOT_INVALID", "full snapshot validation"],
  [host, "PROJECT_OVERWRITE_REQUIRES_CONFIRMATION", "overwrite guard"],
  [host, "__morrowSaveGuard", "read fingerprint propagation"],
  [runtime, "managedProjectSaveGuardRef", "renderer guard state"],
  [runtime, "expectedHash", "renderer CAS payload"],
  [runtime, "projectSnapshotWithDraft", "save includes the active draft"],
  [runtime, "const savedDraftId = draftForSave?.id || \"\"", "new drafts keep a stable save identity"],
  [runtime, "current.id || savedDraftId", "reread reconciles a new draft"],
  [runtime, "result?.project ? migrateProject(result.project)", "renderer adopts the persisted reread"],
  [runtime, "!result?.project || !String(result.filePath || \"\").trim()", "renderer rejects missing reread project or path"],
  [runtime, "projectSaveErrorRef.current = error?.message || \"项目保存失败，请重试\"", "renderer surfaces the actual save error"],
  [bridge, "payload.project?.expectedHash", "desktop bridge CAS forwarding"],
  [host, "const persistedProject = await loadProjectForDesktop(filePath)", "host rereads after atomic save"],
];
for (const [source, needle, label] of required) {
  if (!source.includes(needle)) throw new Error(`缺少${label}: ${needle}`);
}
if (/if \(existingPath && existingPath !== filePath\)[\s\S]{0,120}fs\.unlink\(existingPath\)/.test(host)) {
  throw new Error("仍存在未确认即删除旧项目文件的路径");
}
console.log("creation project save guard source checks passed");
