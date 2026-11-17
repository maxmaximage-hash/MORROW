import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const plannerPath = path.join(desktopRoot, "src/planner/PlannerDemo.jsx");
const cssPath = path.join(desktopRoot, "src/planner/planner.css");
const [planner, css] = await Promise.all([
  readFile(plannerPath, "utf8"),
  readFile(cssPath, "utf8"),
]);

assert.doesNotMatch(planner, /editingStatus/, "edit completion must not introduce a parallel editingStatus state");
assert.match(planner, /function PostEditor\([\s\S]*?onSubmitPost[\s\S]*?\)/, "workbench editor must retain the canonical submit handler for preview business actions");
assert.match(planner, /function PostPreview\([\s\S]*?publishDisabled=\{!editable \|\| isSubmitted/, "phone preview submit must expose the same submitted/disabled state");
assert.match(planner, /const publishLabel = isSubmitted \? "已提交" : publishAction === "submit" \? "提交中…" : "提交"/, "phone preview submit must show pending and submitted labels");
assert.match(planner, /className=\{`editor-submit-post[\s\S]*?is-submitted/, "workbench editor must expose a distinct submitted button state");
assert.match(planner, /className=\{`editor-submit-post[\s\S]*?onClick=\{submitCurrentPost\}/, "submit button must invoke the canonical submit action");
assert.match(planner, /MomentsEmojiPicker value=\{activeCopyText\}/, "workbench editor must expose the shared emoji picker");
assert.match(css, /\.moments-emoji-panel/, "workbench stylesheet must expose the shared emoji panel");
assert.match(planner, /已提交：当前内容已进入时间轴/, "submitted records must show an explicit success state");
assert.match(planner, /async function submitCurrentPost\([\s\S]*?await onSubmitPost\(post\.id\)/, "submit button must call onSubmitPost with the selected post");
assert.match(planner, /编辑内容会自动同步到 Library；[“"]提交[”"]用于完成当前编辑状态。/, "workbench editor must explain autosync and submit semantics");
assert.match(planner, /aria-current=\{selected \? "true" : undefined\}/, "timeline selection must expose aria-current");
assert.match(planner, /tabIndex=\{0\}/, "timeline cards must be keyboard focusable");
assert.match(planner, /onSubmitPost=\{submitPost\}/, "workbench editor must receive the same submitPost handler as the phone preview");

const submitStart = planner.indexOf("async function submitPost");
const submitEnd = planner.indexOf("\n  async function openPostFolder", submitStart);
assert.ok(submitStart >= 0 && submitEnd > submitStart, "submitPost implementation must remain discoverable");
const submitSource = planner.slice(submitStart, submitEnd);
assert.match(submitSource, /if \(post\.scheduleSnapshot\) return editable;/, "existing submitted records retain the canonical immediate no-op behavior");
assert.doesNotMatch(submitSource, /await onFlushDataChange\(\)/, "submit must not perform a redundant full Library flush before the durable commit");
assert.match(submitSource, /await onCommitDataChange/, "submit must await the single durable commit containing the complete submitted snapshot");
assert.match(submitSource, /pendingScheduleFromPost\(/, "canonical submit action must create a pending schedule record");
assert.match(planner, /function pendingScheduleFromPost\([\s\S]*?status: "pending"/, "pending schedule records must use the pending status");
assert.doesNotMatch(submitSource, /status:\s*"published"/, "edit completion must never mark a record published");
assert.doesNotMatch(submitSource, /addPublishEvent\("published"/, "edit completion must not create a published event");
assert.doesNotMatch(submitSource, /openPostFolder|preparePostForPublishing|startPublishCollectionRequest/, "edit completion must not invoke publish collection");

assert.match(css, /\.manager-post\.pending\s*\{[\s\S]*?background:\s*#fbe6e3/, "pending timeline cards must retain the red pending treatment");
assert.match(css, /\.manager-post\.selected\s*\{[\s\S]*?box-shadow:[\s\S]*?#174ea6/, "selected cards must have a high-contrast blue focus ring");

console.log("发布工作台编辑静态契约通过：提交按钮状态、共享 emoji、单次持久化提交、仅 pending 状态与可见失败重试");
