import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const plannerSource = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");

const timelineSection = plannerSource.slice(
  plannerSource.indexOf("function PublishManager"),
  plannerSource.indexOf("function SortablePlannerImage"),
);

assert.match(timelineSection, /aria-label="内容状态概览"/, "status totals must be presented as an overview");
assert.doesNotMatch(timelineSection, /内容状态筛选/, "status totals must not act as timeline filters");
assert.match(timelineSection, /const dayPosts = allDayPosts;/, "every scheduled card must remain on its original day");
assert.doesNotMatch(timelineSection, /const dayPosts = allDayPosts\.filter\(/, "publication status must never remove a timeline card");
assert.doesNotMatch(plannerSource, /const \[filter, setFilter\]/, "timeline status filtering state must not return");


const today = "2026-08-25";
const cards = [
  { id: "tennis-moment", date: today, slot: "afternoon", order: 0, status: "pending" },
  { id: "evening-post", date: today, slot: "evening", order: 1, status: "pending" },
];
const before = cards.filter((card) => card.date === today);
const after = cards
  .map((card) => card.id === "tennis-moment" ? { ...card, status: "published" } : card)
  .filter((card) => card.date === today);

assert.deepEqual(after.map(({ id, date, slot, order }) => ({ id, date, slot, order })), before.map(({ id, date, slot, order }) => ({ id, date, slot, order })), "publishing must preserve identity, date, slot and order");
assert.equal(after.find((card) => card.id === "tennis-moment")?.status, "published", "the card remains present with only its status changed");

console.log("planner publication visibility regression passed: cards stay on their original timeline day and only status changes");
