import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  copyTextToClipboardBestEffort,
  startPublishCollectionRequest,
} from "../src/planner/publish-collection-request.mjs";

const plannerSource = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");
const plannerCss = await readFile(new URL("../src/planner/planner.css", import.meta.url), "utf8");
const hostSource = await readFile(new URL("../src/host/morrow-host.mjs", import.meta.url), "utf8");

assert.doesNotMatch(plannerSource, />准备发布</, "all collection buttons must use the 发布归集 label");
assert.match(plannerSource, /className="editor-prepare-publish"[\s\S]*?disabled=\{Boolean\(publishAction\) \|\| !variant\.capabilities\.assetFolder\}[\s\S]*?>[\s\S]*?发布归集/, "timeline collection must be independent from submitted and published state");
assert.doesNotMatch(plannerSource, /className="editor-prepare-publish"[\s\S]{0,240}(!isSubmitted|isPublishedLocked)/, "timeline collection must not inherit publication-state locks");
assert.match(plannerCss, /button:not\(\.editor-publish-state-toggle\):not\(\.editor-prepare-publish\)/, "the read-only editor must leave the collection button interactive");

const libraryCollection = plannerSource.slice(
  plannerSource.indexOf("async function prepareLibraryAsset"),
  plannerSource.indexOf("async function duplicateAssetToDate"),
);
assert.doesNotMatch(libraryCollection, /cloneRootAsset|setPosts|copied-to-schedule|compactPendingScheduleRecord/, "library collection must not clone assets or create schedules");
assert.match(libraryCollection, /prepareContentForPublishing\(source\)/, "library collection must still write the selected material to the publish folder");

const timelineCollectionStart = plannerSource.indexOf("async function preparePostForPublishing");
const timelineCollection = plannerSource.slice(
  timelineCollectionStart,
  plannerSource.indexOf("async function submitPost", timelineCollectionStart),
);
assert.match(timelineCollection, /editablePostFromRecord\(postRecord, assetById\.get\(postRecord\.assetId\)\)/, "timeline collection must use live editor data for an unsubmitted draft");
assert.doesNotMatch(timelineCollection, /const post = scheduledPostFromRecord/, "timeline collection must not reject drafts merely because they have no schedule snapshot");
assert.doesNotMatch(timelineCollection, /if \(!post\) return/, "collection failures must never silently leave a stale 0% progress state");

assert.match(plannerSource, /正在归集发布素材/, "the editor progress must describe collection");
assert.match(hostSource, /正在归集发布素材/, "the host progress must describe collection");
assert.doesNotMatch(hostSource, /准备发布/, "host-facing messages must use the collection concept");

const hostCollection = hostSource.slice(
  hostSource.indexOf("async function replacePublishStaging"),
  hostSource.indexOf("async function streamPublishStaging"),
);
assert.doesNotMatch(hostCollection, /await ensureLibrary\(/, "collection must not recreate or validate the full NAS Library tree");
assert.match(hostCollection, /path\.join\(morrowDataRoot, "\.runtime", "publish-staging"\)/, "internal collection staging must stay on the local SSD");
assert.doesNotMatch(hostCollection, /temporaryRoot: libraryPath\(/, "publish image transforms must not create temporary directories on the NAS Library");
assert.doesNotMatch(hostCollection, /prepareMorrowPublishedImage|renderMediaAnnotationBuffer|normalizeMorrowExportOptions/, "original collection may not render or re-encode media");

let requestStarted = false;
let clipboardStarted = false;
const neverSettles = new Promise(() => {});
const result = await Promise.race([
  startPublishCollectionRequest({
    request: () => {
      requestStarted = true;
      return Promise.resolve("collected");
    },
    copyText: () => {
      clipboardStarted = true;
      return neverSettles;
    },
  }),
  new Promise((_, reject) => setTimeout(() => reject(new Error("collection was blocked by clipboard")), 100)),
]);
assert.equal(result, "collected", "a permanently pending clipboard Promise must not block collection");
assert.equal(requestStarted, true, "the Host request must start immediately");
await new Promise((resolve) => queueMicrotask(resolve));
assert.equal(clipboardStarted, true, "clipboard copying remains a best-effort convenience");

const fakeDocument = {
  body: { appendChild() {} },
  createElement: () => ({ style: {}, setAttribute() {}, select() {}, remove() {} }),
  execCommand: () => true,
};
assert.equal(copyTextToClipboardBestEffort("文案", { documentApi: fakeDocument, navigatorApi: {} }), true, "synchronous clipboard fallback should remain available");

console.log("publish collection regression passed: available across states, status-neutral, local-staged, and never blocked by clipboard");
