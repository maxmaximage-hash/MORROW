import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");

function addDays(value, count) {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + count);
  return date.toISOString().slice(0, 10);
}

function range(start, end) {
  const rows = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) rows.push(cursor);
  return rows;
}

// Isolated model for the user-facing quick-schedule contract: selected items
// cycle through every requested date, at the requested daily rate, while a
// collision only blocks the same date+slot.
function buildRows({ items, start, end, dailyCount, slot, occupied = [] }) {
  const occupiedKeys = new Set(occupied.map(({ date, slot: value }) => `${date}:${value}`));
  const dates = range(start, end);
  const rows = [];
  for (const date of dates) {
    let targetDate = date;
    while (occupiedKeys.has(`${targetDate}:${slot}`)) targetDate = addDays(targetDate, 1);
    for (const item of items) {
      for (let index = 0; index < dailyCount; index += 1) {
        rows.push({ item, date: targetDate, slot });
      }
    }
  }
  return rows;
}

const rows = buildRows({
  items: ["content-a", "content-b"],
  start: "2026-08-24",
  end: "2026-08-27",
  dailyCount: 1,
  slot: "afternoon",
});
assert.deepEqual(rows.map((row) => row.date), ["2026-08-24", "2026-08-24", "2026-08-25", "2026-08-25", "2026-08-26", "2026-08-26", "2026-08-27", "2026-08-27"]);
assert.deepEqual(rows.map((row) => row.item), ["content-a", "content-b", "content-a", "content-b", "content-a", "content-b", "content-a", "content-b"]);
assert.equal(rows.length, 8, "two selected contents with 每天 1 条 must produce two rows per day");

const repeatedRows = buildRows({
  items: ["content-a", "content-b"],
  start: "2026-08-24",
  end: "2026-08-24",
  dailyCount: 2,
  slot: "afternoon",
});
assert.equal(repeatedRows.length, 4, "dailyCount is per selected content");

const slotAwareRows = buildRows({
  items: ["content-a"],
  start: "2026-08-24",
  end: "2026-08-24",
  dailyCount: 1,
  slot: "afternoon",
  occupied: [{ date: "2026-08-24", slot: "evening" }],
});
assert.equal(slotAwareRows[0].date, "2026-08-24", "a different slot must not force a date shift");

assert.match(source, /const \[batchEndDate, setBatchEndDate\]/, "quick schedule must expose an end date");
assert.match(source, /结束日期<input type="date"/, "quick schedule end-date control must be rendered");
assert.match(source, /while \(cursor <= rangeEndDate/, "quick schedule must iterate through the selected date range");
assert.match(source, /for \(const \{ asset, copyVariant \} of selectedItems\)/, "quick schedule must schedule every selected content each day");
assert.doesNotMatch(source, /itemIndex % selectedItems\.length/, "quick schedule must not rotate one selected content per day");
assert.match(source, /const occupiedSlots = new Set\(posts/, "batch conflicts must be tracked by date and slot");
assert.match(source, /occupiedSlots\.has\(`\$\{cursor\}:\$\{normalizeSlotId\(batchSlot\)\}`\)/, "batch conflicts must only match the target slot");
assert.match(source, /occupiedSlots\.has\(`\$\{cursor\}:\$\{normalizeSlotId\(duplicateSlot\)\}`\)/, "single ad conflicts must only match the target slot");
assert.match(source, /if \(lastPost\.date > planningEndDate\) setPlanningEndDate\(lastPost\.date\)/, "actual last batch row must extend the timeline");

console.log("planner quick-range regression passed: end date, daily cycling, slot-aware conflicts and timeline extension");
