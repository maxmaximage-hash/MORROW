import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const host = await fs.readFile(path.join(root, "src/modules/creation-studio/host/creation-host.mjs"), "utf8");

assert.match(host, /Promise\.all\(files\.map\(async \(filePath\) =>/,
  "项目列表必须并发读取每个项目摘要，避免 NAS 延迟按项目数累加");
assert.match(host, /Promise\.all\(childDirectories\.map\(\(childDirectory\) => visit\(childDirectory\)\)\)/,
  "项目目录必须并发遍历，避免 SMB/NAS 目录延迟让项目管理一直停留在读取中");
assert.match(host, /\.filter\(Boolean\)/,
  "项目列表必须过滤损坏记录后再排序返回");
assert.match(host, /const orderIndex = new Map\(categoryStore\.projectOrder/,
  "项目列表必须读取持久化项目顺序");
assert.match(host, /aIndex !== bIndex \? aIndex - bIndex : String\(b\.updatedAt\)/,
  "未记录在项目顺序中的项目仍须按更新时间兜底排序");
assert.match(host, /if \(preferredPath\)[\s\S]*?loadProjectForDesktop\(candidate\)[\s\S]*?findProjectFile\(projectId, preferredPath\)/,
  "打开项目应优先直接读取已确认的 preferredPath，避免先读摘要再重复打开");
console.log("creation project list concurrency source checks passed");
