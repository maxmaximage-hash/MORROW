import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const plannerCss = await readFile(new URL("../src/planner/planner.css", import.meta.url), "utf8");

const summaryRule = plannerCss.match(/(?:^|\n)\.manager-day-summary\s*\{([^}]*)\}/)?.[1] ?? "";
const statusRule = plannerCss.match(/(?:^|\n)\.manager-day-summary\s*>\s*span\s*\{([^}]*)\}/)?.[1] ?? "";
const dotRule = plannerCss.match(/(?:^|\n)\.manager-day-summary\s*>\s*span\s+i\s*\{([^}]*)\}/)?.[1] ?? "";

assert.match(summaryRule, /flex-shrink:\s*0/, "day status summary must remain visible in constrained widths");
assert.match(statusRule, /font-size:\s*(?:1[1-9]|[2-9]\d)px/, "day status labels must use a clearly readable font size");
assert.match(statusRule, /font-weight:\s*(?:[6-9]00|bold)/, "day status labels must have sufficient weight");
assert.match(dotRule, /width:\s*(?:[7-9]|\d{2,})px/, "day status dots must remain clearly visible");
assert.match(dotRule, /height:\s*(?:[7-9]|\d{2,})px/, "day status dots must remain clearly visible");

console.log("planner day summary legibility regression passed: labels and dots remain clearly readable");
