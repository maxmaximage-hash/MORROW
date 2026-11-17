import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electronPackageRoot = path.join(desktopRoot, "node_modules", "electron");
const electronExecutable = path.join(electronPackageRoot, "dist", "Electron.app", "Contents", "MacOS", "Electron");
const installer = path.join(electronPackageRoot, "install.js");
const exists = (target) => fs.access(target).then(() => true).catch(() => false);

if (!(await exists(installer))) {
  console.log("Electron 开发依赖未安装，跳过运行时检查。");
} else if (await exists(electronExecutable)) {
  console.log("Electron arm64 运行时已就绪。");
} else {
  console.log("Electron 运行时缺失，正在补全跨电脑开发依赖……");
  await promisify(execFile)(process.execPath, [installer], { cwd: desktopRoot });
  if (!(await exists(electronExecutable))) throw new Error("Electron 运行时安装后仍不可用");
  console.log("Electron arm64 运行时已补全。");
}
