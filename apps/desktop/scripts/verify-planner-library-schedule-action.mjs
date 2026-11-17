import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const source = await readFile(resolve(root, "src/planner/PlannerDemo.jsx"), "utf8");
const styles = await readFile(resolve(root, "src/planner/planner.css"), "utf8");

const editorStart = source.indexOf("async function scheduleEditorContent()");
const editorEnd = source.indexOf("function duplicateLockedEditorAsset", editorStart);
if (editorStart < 0 || editorEnd < 0) throw new Error("library schedule action function not found");
const editorAction = source.slice(editorStart, editorEnd);
if (editorAction.includes("await onFlush")) throw new Error("opening the schedule dialog must not wait on the full Library flush");
if (!editorAction.includes("setDuplicateAsset(canonicalEditorAsset)")) throw new Error("schedule dialog is not opened from the current canonical asset");

const confirmStart = source.indexOf("async function confirmDuplicate()");
const confirmEnd = source.indexOf("function createManagedTag", confirmStart);
if (confirmStart < 0 || confirmEnd < 0) throw new Error("schedule confirmation function not found");
const confirmation = source.slice(confirmStart, confirmEnd);
if (confirmation.includes("await onFlush") || confirmation.includes("await onFlush?.")) throw new Error("schedule confirmation must not block on the full Library flush");
if (!confirmation.includes("auto-sync queue")) throw new Error("schedule confirmation must document the non-blocking auto-sync path");
if (!confirmation.includes("setDuplicateError")) throw new Error("schedule failures must stay visible in the dialog");
if (!source.includes('className="library-duplicate-error" role="alert"')) throw new Error("schedule error alert is missing");
if (!styles.includes(".library-duplicate-error")) throw new Error("schedule error style is missing");

console.log("planner library schedule action: PASS");
