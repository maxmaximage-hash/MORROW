import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const shared = await readFile(new URL("../src/modules/shared/moments-editor/index.jsx", import.meta.url), "utf8");
const planner = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");
const simulator = await readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8");
const preview = await readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8");

assert.match(shared, /export function MomentsImageGridEditor\(/, "shared editor must own the image grid interaction core");
assert.match(shared, /<DndContext[\s\S]*<\/DndContext>/, "shared image grid must own drag-and-drop wiring");
assert.match(shared, /<SortableContext[\s\S]*<\/SortableContext>/, "shared image grid must own sortable context wiring");
assert.match(shared, /onReplace\?\.\(index, files\)/, "shared image tiles must own in-place external replacement routing");
assert.match(planner, /<MomentsImageGridEditor images=\{post\.images\}/, "planner and content library must consume the shared image editor");
assert.match(simulator, /<MomentsImageGridEditor images=\{draft\.images\}/, "simulator must consume the shared image editor");
assert.match(preview, /<MomentsImageGridEditor images=\{images\}/, "publish preview must consume the shared image editor");
assert.doesNotMatch(planner, /function SortablePlannerImage\(/, "planner must not keep a second sortable image implementation");
assert.doesNotMatch(simulator, /function SortableImage\(/, "simulator must not keep a second sortable image implementation");
assert.doesNotMatch(preview, /function MomentsPublishImageTile\(/, "publish preview must not keep a third sortable image implementation");
assert.match(planner, /lockedMetadataEdit[\s\S]*contentType:[\s\S]*tags:/, "published library assets must allow category and tag metadata edits");
assert.doesNotMatch(planner, /已发布内容不可修改分类/, "published library copy must not claim category editing is forbidden");
assert.match(planner, /function createTag\(/, "content library must retain tag creation");
assert.match(planner, /function renameTag\(/, "content library must retain tag editing");
assert.match(planner, /function deleteTag\(/, "content library must retain tag deletion");

console.log("shared moments editor regression passed: planner, library, simulator and preview use one image interaction core; published metadata remains editable");
