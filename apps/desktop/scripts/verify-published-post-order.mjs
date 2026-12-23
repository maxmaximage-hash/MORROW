import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { moveMomentPost, reflowMomentsDatesAfter, reflowMomentsDatesFromSequence, sortMomentsPosts, upsertMomentPost } from "../src/modules/shared/moments-order.js";

const posts = [
  { id: "oct-30", text: "下次一起去吃饭吧", datetime: "2020-10-30" },
  { id: "oct-20", text: "中间内容", datetime: "2020-10-20" },
  { id: "oct-17", text: "今日心情", datetime: "2020-10-17" },
  { id: "oct-12", text: "较早内容", datetime: "2020-10-12" },
];

assert.deepEqual(sortMomentsPosts(posts).map((post) => post.id), ["oct-30", "oct-20", "oct-17", "oct-12"]);

const reordered = moveMomentPost(posts, "oct-30", "oct-17");
assert.deepEqual(reordered.map((post) => post.id), ["oct-20", "oct-17", "oct-30", "oct-12"]);
assert.equal(reordered.find((post) => post.id === "oct-30")?.datetime, "2020-10-07");
assert.deepEqual(reordered.map((post) => post.manualOrder), [0, 1, 2, 3]);
assert.deepEqual(reordered.map((post) => post.datetime), ["2020-10-20", "2020-10-13", "2020-10-07", "2020-09-30"]);

const afterRenderSort = sortMomentsPosts(reordered);
assert.deepEqual(afterRenderSort.map((post) => post.id), ["oct-20", "oct-17", "oct-30", "oct-12"]);

const afterSaveAndOpen = sortMomentsPosts(JSON.parse(JSON.stringify(reordered)));
assert.deepEqual(afterSaveAndOpen.map((post) => post.id), ["oct-20", "oct-17", "oct-30", "oct-12"]);

const edited = upsertMomentPost(afterSaveAndOpen, { ...afterSaveAndOpen[1], datetime: "2020-12-31", text: "edited" });
assert.deepEqual(edited.map((post) => post.id), ["oct-20", "oct-17", "oct-30", "oct-12"]);
assert.equal(edited[1].text, "edited");

const anchored = reflowMomentsDatesAfter(edited.map((post) => post.id === "oct-17" ? { ...post, manualDateLocked: true } : post), "oct-17");
assert.deepEqual(anchored.map((post) => post.datetime), ["2020-10-20", "2020-12-31", "2020-12-24", "2020-12-18"]);

const screenshotOrder = moveMomentPost([
  { id: "nov-27", datetime: "2026-11-27" },
  { id: "nov-13-empty", datetime: "2026-11-13" },
  { id: "nov-13-hh", datetime: "2026-11-13", text: "hh" },
  { id: "nov-06", datetime: "2026-11-06" },
], "nov-13-hh", "nov-13-empty");
assert.deepEqual(screenshotOrder.map((post) => post.datetime), ["2026-11-27", "2026-11-20", "2026-11-14", "2026-11-07"]);

const explicitReflow = reflowMomentsDatesFromSequence([
  { id: "first", datetime: "2026-10-24", manualOrder: 0, manualDateLocked: true },
  { id: "second", datetime: "2026-11-19", manualOrder: 1 },
  { id: "third", datetime: "2026-12-18", manualOrder: 2, manualDateLocked: true },
], { fromSequence: 1, startDate: "2026-10-24", pattern: [7, 6], preserveManual: false });
assert.deepEqual(explicitReflow.map((post) => post.datetime), ["2026-11-06", "2026-10-31", "2026-10-24"]);
assert.ok(explicitReflow.every((post) => !post.manualDateLocked), "显式时间重排必须清除选定范围内旧手动日期锁");

const withNewPost = upsertMomentPost(edited, { id: "new-post", text: "new", datetime: "2021-01-01" });
assert.deepEqual(withNewPost.map((post) => post.id), ["new-post", "oct-20", "oct-17", "oct-30", "oct-12"]);
assert.deepEqual(withNewPost.map((post) => post.manualOrder), [0, 1, 2, 3, 4]);

const [appSource, timelineSource] = await Promise.all([
  readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8"),
]);
assert.match(appSource, /buildMomentsExportItems\(project\.posts\)/, "批量导出必须消费手动顺序与倒序编号规则");
assert.match(appSource, /const posts = sortMomentsPosts\(loaded\.posts\)/, "项目重开必须消费手动顺序");
assert.match(appSource, /const sortedProjectPosts = useMemo\(\(\) => sortMomentsPosts\(project\.posts\)/, "已发布列表必须按项目手动顺序显示");
assert.match(appSource, /const timelinePreviewPosts = useMemo\(\(\) => deliverySnapshot \? sortMomentsPosts\(deliverySnapshot\.posts\) : sortedProjectPosts/, "预览与交付都必须使用已排序的朋友圈");
assert.match(appSource, /<TimelinePreview [^>]*posts=\{timelinePreviewPosts\}/, "朋友圈时间线必须接收已排序数据");
assert.match(timelineSource, /sortMomentsPosts\(posts\)\.forEach/, "共享时间线不得再次覆盖手动顺序");
assert.match(appSource, /function addMomentsDays\(value, amount\)/, "新建内容必须具备日期顺延工具");
assert.match(appSource, /const nextDate = baseDate \? addMomentsDays\(baseDate, 7\) : todayForInput\(\)/, "新建内容必须以上一条内容顺延七天");
assert.match(appSource, /reflowMomentsDatesFromSequence/, "已发布内容必须提供按序号的时间重排入口");
assert.match(appSource, /sequenceNumber=\{sortedProjectPosts\.length - index\}/, "已发布内容序号必须从底部第1条开始");

console.log("published post manual-order regression passed: drag, date sync, reopen, edit and insert");
