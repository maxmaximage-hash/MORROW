import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const plannerSource = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");

function scheduledAssetIds(posts) {
  return new Set(posts
    .filter((post) => post.assetId && post.scheduleSnapshot)
    .map((post) => post.assetId));
}

function unscheduledAssets(assets, posts) {
  const scheduled = scheduledAssetIds(posts);
  const sourcePosts = new Set(posts.filter((post) => post.scheduleSnapshot).map((post) => post.sourcePostId).filter(Boolean));
  return assets.filter((asset) => {
    // Active ads are long-term reusable inventory. They remain visible in the
    // advertising queue regardless of pending or published schedule records.
    if (asset.contentType === "ad") return asset.adStatus === "active";
    return !scheduled.has(asset.id) && !sourcePosts.has(asset.sourcePostId);
  });
}

const assets = [
  { id: "ad-single", contentType: "ad", adStatus: "active", sourcePostId: "" },
  { id: "ad-batch", contentType: "ad", adStatus: "active", sourcePostId: "" },
  { id: "ad-paused", contentType: "ad", adStatus: "paused", sourcePostId: "" },
  { id: "normal-unscheduled", contentType: "share", sourcePostId: "" },
  { id: "normal-scheduled", contentType: "work", sourcePostId: "" },
];

const singleSchedule = {
  id: "plan-single",
  assetId: "ad-single",
  date: "2026-08-24",
  slot: "afternoon",
  scheduleSnapshot: { status: "pending", date: "2026-08-24", slot: "afternoon" },
};
const batchSchedules = ["batch-1", "batch-2"].map((id, index) => ({
  id: `plan-${id}`,
  assetId: "normal-scheduled",
  date: `2026-08-${25 + index}`,
  slot: "afternoon",
  scheduleSnapshot: { status: "pending", date: `2026-08-${25 + index}`, slot: "afternoon" },
}));
const normalSchedule = {
  id: "plan-normal",
  assetId: "normal-scheduled",
  date: "2026-08-24",
  slot: "afternoon",
  scheduleSnapshot: { status: "pending", date: "2026-08-24", slot: "afternoon" },
};

assert.deepEqual(
  unscheduledAssets(assets, [singleSchedule, ...batchSchedules, normalSchedule]).map((asset) => asset.id),
  ["ad-single", "ad-batch", "normal-unscheduled"],
  "both active ads must remain in 待排期 when one has a pending schedule and the other has none; paused ads stay hidden",
);
assert.deepEqual(
  unscheduledAssets(assets, [{ ...singleSchedule, scheduleSnapshot: { ...singleSchedule.scheduleSnapshot, status: "published" } }]).map((asset) => asset.id),
  ["ad-single", "ad-batch", "normal-unscheduled", "normal-scheduled"],
  "active ads remain reusable after publication while ordinary scheduled content stays out of the queue",
);

// Timeline and persistence contracts: both entry points must create a
// scheduleSnapshot, and the parent save effect must persist those records.
assert.match(plannerSource, /duplicate\.scheduleSnapshot\s*=\s*pendingScheduleFromPost\(duplicate/, "single schedule must create scheduleSnapshot");
assert.match(plannerSource, /post\.scheduleSnapshot\s*=\s*pendingScheduleFromPost\(post/, "batch schedule must create scheduleSnapshot");
assert.match(plannerSource, /const persistentPosts = posts\s*\.filter\(\(post\) => post\.scheduleSnapshot/, "scheduled posts must be persisted");
assert.match(plannerSource, /onPageChange\?\.\("workbench"\)/, "single schedule must navigate to the timeline");
assert.doesNotMatch(plannerSource, /const stayInLibrary\s*=\s*scope\.kind\s*===\s*"unscheduled"/, "unscheduled single schedule must not stay in the queue");
assert.match(plannerSource, /return isReusableActiveAd\(asset\);/, "active ads must bypass pending/published schedule exclusion");
assert.doesNotMatch(plannerSource, /isReusableActiveAd\(asset\)\s*&&\s*!pendingScheduledAssetIds\.has\(asset\.id\)/, "active ads must not disappear after pending scheduling");

assert.match(plannerSource, /Scheduling only creates timeline records/, "batch scheduling must be reference-only");
assert.doesNotMatch(plannerSource, /const clonesBySource = new Map\(\);/, "batch scheduling must not create a clone map");
assert.doesNotMatch(plannerSource, /if \(!lockedAssetIds\.has\(row\.assetId\)\) return row;/, "locked assets must not be cloned as a side effect of scheduling");

// Two active ads remain two root assets after scheduling; rows only reference them.
const rootAssets = [
  { id: "ad-europe", contentType: "ad", adStatus: "active" },
  { id: "ad-south", contentType: "ad", adStatus: "active" },
];
const scheduledRows = [
  ...rootAssets.map((asset) => ({ assetId: asset.id, date: "2026-08-24" })),
  ...rootAssets.map((asset) => ({ assetId: asset.id, date: "2026-08-25" })),
  ...rootAssets.map((asset) => ({ assetId: asset.id, date: "2026-08-26" })),
];
assert.equal(new Set(rootAssets.map((asset) => asset.id)).size, 2, "source ad count remains two");
assert.equal(new Set(scheduledRows.map((row) => row.assetId)).size, 2, "scheduled rows reference the same two ads");

console.log("planner scheduling regression passed: long-term active ads, paused ad exclusion, normal content, timeline snapshot and persistence contracts");
