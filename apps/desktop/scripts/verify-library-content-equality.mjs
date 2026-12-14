import assert from "node:assert/strict";
import { libraryEditorContentMatches } from "../src/morrow/library-content-equality.mjs";

const source = {
  profile: { nickname: "测试客户", signature: "✨ 保留换行\n第二行", avatar: "morrow-asset://avatar" },
  theme: "dark",
  watermark: { enabled: true, text: "MORROW", opacity: 0.3 },
  planner: {
    selectedId: "post-a",
    posts: [{ id: "post-a", assetId: "asset-a", date: "2026-12-12", slot: "afternoon", draftRevision: 2 }],
    assets: [{
      id: "asset-a", text: "文案🎾\n第二行", contentType: "ad", tags: ["生活"],
      images: [{ id: "image-a", src: "morrow-asset://original-a", width: 1200, height: 1800, provenance: { sourceId: "original-a", sourceName: "原图.jpg" } }],
      copyVariants: [{ id: "copy-a", label: "文案一", text: "文案🎾\n第二行" }, { id: "copy-b", label: "文案二", text: "另一条配文" }],
      metadata: { campaign: "冬季", mediaAnnotations: { byMediaId: { "image-a": { x: 12, y: 18 } } } },
      updatedAt: "2026-12-12T00:00:00.000Z",
    }],
    projects: [{ id: "project-a", name: "客户项目" }],
    tags: [{ name: "生活", type: "ad" }],
    templates: [],
    publishedDates: ["2026-12-01", "2026-12-02"],
  },
};
const clone = () => structuredClone(source);
let checks = 0;
function check(name, expected, persisted, matches) {
  const expectedBefore = structuredClone(expected);
  const persistedBefore = structuredClone(persisted);
  assert.equal(libraryEditorContentMatches(expected, persisted), matches, name);
  assert.deepEqual(expected, expectedBefore, `${name}: comparison must not mutate expected editor state`);
  assert.deepEqual(persisted, persistedBefore, `${name}: comparison must not mutate persisted data`);
  checks += 1;
}
function different(name, mutate) {
  const persisted = clone();
  mutate(persisted);
  check(name, source, persisted, false);
}

check("ordinary save echo", source, clone(), true);
check("root savedAt only", source, { ...clone(), savedAt: "2026-12-12T00:01:00.000Z" }, true);
check("root storage timestamps differ", { ...clone(), savedAt: "earlier" }, { ...clone(), savedAt: "later" }, true);
function reverseObjectKeys(value) {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]));
}
check("JSON object key order is irrelevant at every depth", source, reverseObjectKeys(clone()), true);
const undefinedFields = clone();
undefinedFields.profile.optional = undefined;
undefinedFields.planner.assets[0].metadata.optional = undefined;
undefinedFields.planner.posts[0].unused = undefined;
check("undefined object properties disappear in JSON transport", undefinedFields, clone(), true);
check("undefined properties in response also disappear", clone(), undefinedFields, true);
const cleanup = clone();
cleanup.planner.purgeMediaFiles = ["old-photo.jpg"];
cleanup.planner.smartFolders = [{ id: "legacy-view" }];
check("host strips only known planner cleanup and legacy fields", cleanup, clone(), true);
check("cleanup field differences are not editor differences", cleanup, { ...clone(), planner: { ...clone().planner, purgeMediaFiles: [], smartFolders: [] } }, true);

const scheduled = clone();
scheduled.planner.posts[0].scheduleSnapshot = { status: "planned", images: [{ id: "snapshot-image-a", src: "morrow-asset://snapshot-original" }] };
const scheduledEcho = structuredClone(scheduled);
scheduledEcho.planner.posts[0].scheduleSnapshot.mediaFiles = [];
check("derived empty schedule media index equals an omitted index", scheduled, scheduledEcho, true);
const indexedSchedule = structuredClone(scheduled);
indexedSchedule.planner.posts[0].scheduleSnapshot.mediaFiles = ["snapshot-original.jpg"];
check("removing a nonempty schedule media index remains significant", indexedSchedule, scheduledEcho, false);
const changedScheduleImage = structuredClone(scheduledEcho);
changedScheduleImage.planner.posts[0].scheduleSnapshot.images[0].src = "morrow-asset://changed-snapshot-original";
check("real schedule images remain significant even with an empty derived index", scheduled, changedScheduleImage, false);

different("remote post addition", (state) => state.planner.posts.push({ id: "post-b", assetId: "asset-a", date: "2026-12-13" }));
different("remote post deletion", (state) => { state.planner.posts = []; });
different("remote content asset addition", (state) => state.planner.assets.push({ id: "asset-b", text: "远端新增配文", images: [] }));
different("remote content asset deletion", (state) => { state.planner.assets = []; });
different("remote project addition", (state) => state.planner.projects.push({ id: "project-b", name: "另一个客户" }));
different("remote project deletion", (state) => { state.planner.projects = []; });
different("remote project metadata change", (state) => { state.planner.projects[0].name = "客户更名"; });
different("caption text change", (state) => { state.planner.assets[0].text = "新文案🎾\n第二行"; });
different("caption line break is meaningful", (state) => { state.planner.assets[0].text = "文案🎾 第二行"; });
different("profile change", (state) => { state.profile.nickname = "远端更新的昵称"; });
different("theme change", (state) => { state.theme = "light"; });
different("watermark setting change", (state) => { state.watermark.opacity = 0.5; });
different("post schedule change", (state) => { state.planner.posts[0].date = "2026-12-14"; });
different("post revision metadata change", (state) => { state.planner.posts[0].draftRevision += 1; });
different("host normalized image reference must hydrate", (state) => { state.planner.assets[0].images[0].src = "/api/morrow/library-assets/canonical/image-a"; });
different("host normalized image shape must hydrate", (state) => { state.planner.assets[0].images[0].height = 1799; });
different("image provenance metadata change", (state) => { state.planner.assets[0].images[0].provenance.sourceId = "another-original"; });
different("ad alternate caption change while primary unchanged", (state) => { state.planner.assets[0].copyVariants[1].text = "广告第二版本已改"; });
different("ad alternate caption removal", (state) => { state.planner.assets[0].copyVariants.pop(); });
different("ad versions reorder", (state) => { state.planner.assets[0].copyVariants.reverse(); });
different("media annotation metadata change", (state) => { state.planner.assets[0].metadata.mediaAnnotations.byMediaId["image-a"].x = 13; });
different("arbitrary content metadata change", (state) => { state.planner.assets[0].metadata.campaign = "春季"; });
different("nested metadata must not inherit planner ignored-field exemptions", (state) => { state.planner.assets[0].metadata.purgeMediaFiles = ["meaningful metadata value"]; });
different("nested savedAt remains meaningful metadata", (state) => { state.planner.assets[0].metadata.savedAt = "remote event"; });
different("asset updatedAt remains meaningful metadata", (state) => { state.planner.assets[0].updatedAt = "2026-12-12T00:02:00.000Z"; });
different("explicit null is not an absent property", (state) => { state.planner.assets[0].metadata.optional = null; });
different("array order remains meaningful", (state) => { state.planner.publishedDates.reverse(); });
different("empty object is not an empty array", (state) => { state.planner.templates = {}; });
different("false is not a missing value", (state) => { state.planner.assets[0].metadata.approved = false; });

// A sparse local array must not hide a real remote item at the missing index.
const sparse = clone();
sparse.planner.posts = [{ id: "post-a" }, , { id: "post-c" }];
const filled = clone();
filled.planner.posts = [{ id: "post-a" }, { id: "post-b" }, { id: "post-c" }];
check("sparse expected array cannot swallow a remote insertion", sparse, filled, false);

console.log(`Library editor content equality regression passed: ${checks} cases, ordinary echoes stay mounted and real remote edits/normalizations remain detectable.`);
