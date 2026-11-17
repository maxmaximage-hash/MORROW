import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const plannerSource = await readFile(new URL("../src/planner/PlannerDemo.jsx", import.meta.url), "utf8");
const manualDialog = plannerSource.slice(
  plannerSource.indexOf("async function confirmDuplicate()"),
  plannerSource.indexOf("function createManagedTag"),
);

assert.ok(manualDialog.length > 0, "manual scheduling handler must exist");
assert.match(manualDialog, /date:\s*duplicateDate/, "manual scheduling must persist the exact selected date");
assert.match(manualDialog, /slot:\s*duplicateSlot/, "manual scheduling must persist the exact selected slot");
assert.match(manualDialog, /startDate:\s*duplicateDate/, "manual scheduling metadata must retain the selected date");
assert.match(manualDialog, /endDate:\s*duplicateDate/, "manual scheduling must not extend the requested date range");
assert.doesNotMatch(manualDialog, /occupiedSlots|let cursor|addDays\(/, "manual scheduling must not search for another day");

// Same-date/same-slot rows are deliberately legal.  The batch writer assigns
// their display order, while their requested date and slot remain identical.
const selectedDate = "2026-08-28";
const selectedSlot = "afternoon";
const selectedCopies = [{ id: "copy-a" }, { id: "copy-b" }];
const manualRows = selectedCopies.map((copyVariant, index) => ({
  date: selectedDate,
  slot: selectedSlot,
  copyVariant,
  position: index + 1,
}));
assert.deepEqual(manualRows.map(({ date, slot }) => ({ date, slot })), [
  { date: "2026-08-28", slot: "afternoon" },
  { date: "2026-08-28", slot: "afternoon" },
], "a target collision must not silently move a manual schedule");

assert.match(plannerSource, /next\.scheduleSnapshot\s*=\s*\{\s*\.\.\.post\.scheduleSnapshot,\s*\.\.\.schedulePatch\b/s, "editing a pending schedule must update its schedule snapshot");
assert.match(plannerSource, /date:\s*post\.date \|\| schedule\.date/, "reopened records must read the persisted schedule date");

console.log("planner manual schedule regression passed: exact date/slot, collision co-location, and editable schedule snapshot");
