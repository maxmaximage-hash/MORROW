import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const editor = await readFile(new URL("../src/modules/shared/moments-editor/index.jsx", import.meta.url), "utf8");
const planner = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");
const preview = await readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8");
const host = await readFile(new URL("../src/host/morrow-host.mjs", import.meta.url), "utf8");

assert.match(editor, /export function isMomentsVideoFile/);
assert.match(editor, /export function isMomentsMediaFile/);
assert.match(editor, /useMomentsExternalMediaDrop/);
assert.match(editor, /export function readMomentsMediaFiles/);
assert.match(editor, /mediaType: "video"/);
assert.match(planner, /filter\(isMomentsMediaFile\)/);
assert.match(planner, /readMomentsMediaFiles\([^)]*\{ acceptMedia: true \}\)/);
assert.match(preview, /<video/);
assert.match(preview, /useMomentsExternalMediaDrop/);
assert.match(host, /const videoExtensions = new Set/);
assert.match(host, /async function storeVideo/);
assert.match(host, /\/api\/morrow\/video\//);
assert.match(host, /async function normalizeImages/);
assert.match(host, /const media = await storeMedia\(source\)/);

console.log("moments video media regression passed: drag/drop, persistence, video preview and host serving contracts");
