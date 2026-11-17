import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const appPath = resolve(root, "src/modules/creation-studio/runtime/App.jsx");
const stylesPath = resolve(root, "src/modules/creation-studio/runtime/styles.css");
const source = await readFile(appPath, "utf8");
const styles = await readFile(stylesPath, "utf8");

const requiredSourceMarkers = [
  ["saved state", 'useState("saved")'],
  ["status live region", 'className={`project-save-status is-${projectSaveStatus}`} role="status"'],
  ["saving label", '"保存中…"'],
  ["saved label", '"已保存"'],
  ["error label", '"保存失败"'],
  ["manual retry label", '"重试保存"'],
  ["autosave enters saving state", 'setProjectSaveStatus("saving");'],
];
const requiredStyleMarkers = [
  ["status layout", ".project-save-status"],
  ["saving style", ".project-save-status.is-saving"],
  ["error style", ".project-save-status.is-error"],
  ["status animation", "@keyframes project-save-pulse"],
];

for (const [label, marker] of [...requiredSourceMarkers, ...requiredStyleMarkers]) {
  const haystack = requiredSourceMarkers.some(([candidate]) => candidate === label) ? source : styles;
  if (!haystack.includes(marker)) throw new Error(`missing ${label}: ${marker}`);
}

const queueIndex = source.indexOf("function queueProjectSave");
const queueSavingIndex = source.indexOf('setProjectSaveStatus("saving")', queueIndex);
const saveFunctionIndex = source.indexOf("async function saveProject");
if (queueIndex < 0 || queueSavingIndex < queueIndex || saveFunctionIndex < 0) {
  throw new Error("save queue does not expose a visible saving transition");
}

const successCount = (source.match(/setProjectSaveStatus\("saved"\)/g) || []).length;
const errorCount = (source.match(/setProjectSaveStatus\("error"\)/g) || []).length;
if (successCount < 3) throw new Error(`expected durable success status in all save paths, found ${successCount}`);
if (errorCount < 3) throw new Error(`expected visible error status in all save paths, found ${errorCount}`);

console.log("creation save feedback: PASS");
