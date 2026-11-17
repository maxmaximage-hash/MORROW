import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "src/planner/PlannerDemo.jsx"), "utf8");
const styles = fs.readFileSync(path.join(root, "src/planner/planner.css"), "utf8");

for (const marker of [
  "function timelineGap",
  "function reflowTimelineDates",
  "manualDateLocked",
  "reflowTimelineDates(updated, record.id)",
  "const nextDate = date || addDays(previous?.date || today, timelineGap(0))",
  "return reflowTimelineDates(reordered, draggedId)",
]) {
  if (!source.includes(marker)) throw new Error(`排期日期策略缺少：${marker}`);
}

const updatePost = source.slice(source.indexOf("function updatePost(patch)"), source.indexOf("function addPublishEvent"));
if (!/const isDateOnlyPatch = patchKeys\.length === 1 && patchKeys\[0\] === "date" && Boolean\(String\(patch\?\.date/.test(updatePost)) {
  throw new Error("已发布内容的日期编辑必须显式限制为 date-only patch");
}
if (!/if \(!record \|\| \(isPublishedRecord && !isDateOnlyPatch\)\) return;/.test(updatePost)) {
  throw new Error("已发布内容正文/媒体仍需锁定，仅允许日期 patch");
}
if (!/manualDateLocked: true/.test(updatePost)) {
  throw new Error("手动修改日期必须写入 manualDateLocked 锚点");
}
if (!/reflowTimelineDates\(updated, record\.id\)/.test(updatePost)) {
  throw new Error("日期编辑后必须触发后续时间轴重排");
}
if (!/is-published-date-editable/.test(source) || !/editor-published-date-field/.test(source)) {
  throw new Error("已发布日期字段缺少可编辑入口标记");
}
if (!styles.includes(".planner-editor-scroll.is-content-locked.is-published-date-editable .editor-published-date-field input")) {
  throw new Error("已发布日期字段仍被内容锁定样式拦截");
}

// Contract-level cadence check: the first unlocked row is +7 days, the next
// is +6, and a manual anchor resets the cadence for rows after it.
const addDate = (date, days) => {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + days);
  return value.toISOString().slice(0, 10);
};
const cadence = (records, anchorId) => {
  const ordered = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const anchorIndex = ordered.findIndex((record) => record.id === anchorId);
  let cursor = ordered[anchorIndex].date;
  let gapIndex = 0;
  return ordered.map((record, index) => {
    if (index <= anchorIndex) return record;
    if (record.manualDateLocked) {
      cursor = record.date;
      gapIndex = 0;
      return record;
    }
    cursor = addDate(cursor, gapIndex % 2 === 0 ? 7 : 6);
    gapIndex += 1;
    return { ...record, date: cursor };
  });
};
const reflowed = cadence([
  { id: "published-anchor", date: "2026-08-27", manualDateLocked: true },
  { id: "unlocked-a", date: "2026-09-01" },
  { id: "unlocked-b", date: "2026-09-02" },
  { id: "manual-stop", date: "2026-09-20", manualDateLocked: true },
  { id: "unlocked-after-stop", date: "2026-09-21" },
], "published-anchor");
const byId = new Map(reflowed.map((record) => [record.id, record]));
if (byId.get("unlocked-a").date !== "2026-09-03" || byId.get("unlocked-b").date !== "2026-09-09") {
  throw new Error("未锁定内容未按 7/6 天节奏重排");
}
if (byId.get("manual-stop").date !== "2026-09-20" || byId.get("unlocked-after-stop").date !== "2026-09-27") {
  throw new Error("后续手动锚点未锁定并重置排期节奏");
}

console.log("planner timeline date policy source checks passed");
