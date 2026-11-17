import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reflowMomentsDatesFromSequence } from "../src/modules/shared/moments-order.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = await fs.readFile(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8");

assert.match(source, /dateReflowCustomInterval/, "时间重排必须提供自定义间隔状态");
assert.match(source, /value=\{dateReflowCustomInterval\}/, "自定义间隔必须可编辑");
assert.match(source, /min=\"1\" max=\"365\" step=\"1\"/, "自定义间隔必须限制在1到365天整数");
assert.match(source, /dateReflowPattern === \"custom\" \? \[customInterval\]/, "应用重排必须使用自定义天数");
assert.match(source, /自定义间隔请输入1到365之间的整数天数/, "非法自定义间隔必须显示明确错误");

const posts = [1, 2].map((id) => ({ id: `post-${id}`, datetime: `2026-01-0${id}` }));
for (const interval of [3, 4, 5]) {
  const result = reflowMomentsDatesFromSequence(posts, { fromSequence: 1, startDate: "2026-01-01", pattern: [interval], preserveManual: false });
  const chronological = [...result].sort((a, b) => a.datetime.localeCompare(b.datetime));
  for (let index = 1; index < chronological.length; index += 1) {
    const previous = new Date(`${chronological[index - 1].datetime}T12:00:00`);
    const current = new Date(`${chronological[index].datetime}T12:00:00`);
    assert.equal(Math.round((current - previous) / 86_400_000), interval, `${interval}天自定义间隔未生效`);
  }
}
console.log("creation date reflow custom interval source checks passed");
