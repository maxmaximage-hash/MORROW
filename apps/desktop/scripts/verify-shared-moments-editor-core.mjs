import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const shared = await readFile(new URL("../src/modules/shared/moments-editor/index.jsx", import.meta.url), "utf8");
const planner = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");
const simulator = await readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8");
const preview = await readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8");
const core = await readFile(new URL("../src/modules/shared/moments-workspace/editor.jsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/modules/shared/moments-workspace/editor.css", import.meta.url), "utf8");
const studio = await readFile(new URL("../src/modules/creation-studio/index.jsx", import.meta.url), "utf8");

assert.match(shared, /export function MomentsImageGridEditor\(/, "shared editor must own the image grid interaction core");
assert.match(shared, /<DndContext[\s\S]*<\/DndContext>/, "shared image grid must own drag-and-drop wiring");
assert.match(shared, /<SortableContext[\s\S]*<\/SortableContext>/, "shared image grid must own sortable context wiring");
assert.match(shared, /onReplace\?\.\(index, files\)/, "shared image tiles must own in-place external replacement routing");
assert.match(core, /export function MomentsContentEditor\(/, "one complete editor must compose the shared fields and media grid");
for (const symbol of ["MomentsTextField", "MomentsEmojiPicker", "MomentsFancyTextTool", "MomentsImageGridEditor", "MomentsLocationField", "MomentsDateField", "MomentsSelectField"]) {
  assert.match(core, new RegExp(`<${symbol}\\b`), `complete editor must own ${symbol}`);
}
assert.match(core, /useSensor\(PointerSensor, \{ activationConstraint: \{ distance: 5 \} \}\)/, "all content images must share the click/drag threshold");
assert.match(core, /useSensor\(KeyboardSensor, \{ coordinateGetter: sortableKeyboardCoordinates \}\)/, "shared editor must retain keyboard sorting");
assert.match(core, /if \(!readOnly\) return onChange\?\.\(patch\)/, "read-only content changes must be blocked at the shared boundary");
assert.match(core, /onOpen=\{media\.onOpen\}/, "read-only images must retain viewing independent of edit permission");
assert.match(core, /disabled=\{readOnly\}/, "published content must disable media mutations");
assert.match(core, /if \(media\.onReorder\) return media\.onReorder\(from, to\)/, "canonical hosts must be able to reorder raw image references");
assert.match(core, /if \(media\.onRemove\) return media\.onRemove\(index\)/, "canonical hosts must be able to remove raw image references");
assert.match(planner, /<MomentsContentEditor\b[\s\S]*readOnly=\{isPublishedRecord\}/, "planner and content library must consume the full editor with published read-only state");
assert.equal((simulator.match(/<MomentsContentEditor\b/g) || []).length, 2, "standalone and canonical simulator editors must both use the complete core");
for (const [name, source] of [["planner", planner], ["simulator", simulator]]) {
  assert.doesNotMatch(source, /<MomentsImageGridEditor\b|<MomentsTextField\b|<MomentsLocationField\b/, `${name} must not rebuild the shared content fields`);
}
assert.match(core, /import "\.\/editor\.css"/, "complete editor must load its styles for direct consumers");
assert.match(styles, /\.moments-content-editor/, "editor styles must have an explicit shared scope");
assert.match(studio, /import momentsEditorStyles from "\.\.\/shared\/moments-workspace\/editor\.css\?inline"/, "ShadowRoot must load the same editor stylesheet");
assert.match(studio, /uiThemeStyles,\s*momentsEditorStyles,/, "shared editor styling must follow the ShadowRoot theme overrides");
assert.match(preview, /<MomentsImageGridEditor images=\{images\}/, "publish preview must consume the shared image editor");
assert.doesNotMatch(planner, /function SortablePlannerImage\(/, "planner must not keep a second sortable image implementation");
assert.doesNotMatch(simulator, /function SortableImage\(/, "simulator must not keep a second sortable image implementation");
assert.doesNotMatch(preview, /function MomentsPublishImageTile\(/, "publish preview must not keep a third sortable image implementation");
assert.match(planner, /lockedMetadataEdit[\s\S]*contentType:[\s\S]*tags:/, "published library assets must allow category and tag metadata edits");
assert.doesNotMatch(planner, /已发布内容不可修改分类/, "published library copy must not claim category editing is forbidden");
assert.match(planner, /function createTag\(/, "content library must retain tag creation");
assert.match(planner, /function renameTag\(/, "content library must retain tag editing");
assert.match(planner, /function deleteTag\(/, "content library must retain tag deletion");

console.log("shared moments editor regression passed: one complete editor and image interaction core; shared styles/sensors; read-only viewing and published metadata preserved");
