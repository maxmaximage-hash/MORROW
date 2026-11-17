import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(workspace, "src/morrow/MorrowApp.jsx"), "utf8");

const persistentMounts = source.match(/className="morrow-creation-persistent"/g) || [];
if (persistentMounts.length !== 1) throw new Error("MorrowApp 必须只保留一个持久化 CreationStudio 挂载点");
if (!source.includes('style={{ display: area === "create" ? "contents" : "none" }}')) {
  throw new Error("CreationStudio 离开朋友圈工作区时必须隐藏而不是卸载");
}
const creationStudioCount = source.match(/<CreationStudio\b/g) || [];
if (creationStudioCount.length !== 1) throw new Error("CreationStudio 应使用单一持久化生命周期");
if (!source.includes('area !== "create" && (')) throw new Error("发布工作台内容必须在朋友圈工作区外渲染");

console.log("creation workspace persistence source checks passed");
