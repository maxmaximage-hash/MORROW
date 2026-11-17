import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(root, "src");
const checkedExtensions = new Set([".js", ".jsx", ".mjs"]);
const failures = [];

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(filePath) : [filePath];
  });
}

for (const file of [...walk(sourceRoot), path.join(root, "vite.config.mjs")]) {
  if (!checkedExtensions.has(path.extname(file))) continue;
  const source = fs.readFileSync(file, "utf8");
  if (source.includes("/api/moments")) failures.push(`${file}: 不得调用朋友圈模拟器 API`);
  if (/from\s+["'][^"']*应用源码|import\s*\(\s*["'][^"']*应用源码/.test(source)) failures.push(`${file}: 不得导入朋友圈模拟器源码`);
  const importPattern = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
  for (const match of source.matchAll(importPattern)) {
    const specifier = match[1];
    if (!specifier.startsWith(".")) continue;
    const resolved = path.resolve(path.dirname(file), specifier);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) failures.push(`${file}: 相对导入越过 MORROW 项目边界 -> ${specifier}`);
  }
}

if (failures.length) {
  console.error(["MORROW 独立性检查失败：", ...failures.map((failure) => `- ${failure}`)].join("\n"));
  process.exit(1);
}

console.log("MORROW 独立性检查通过：未跨目录导入朋友圈模拟器源码，也未调用模拟器 API。");
