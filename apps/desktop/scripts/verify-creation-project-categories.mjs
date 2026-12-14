import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath) => fs.readFile(path.join(here, "..", relativePath), "utf8");
const [host, bridge, preload, runtime, styles] = await Promise.all([
  read("src/modules/creation-studio/host/creation-host.mjs"),
  read("electron/creation-desktop.cjs"),
  read("electron/preload.cjs"),
  read("src/modules/creation-studio/runtime/App.jsx"),
  read("src/modules/creation-studio/runtime/styles.css"),
]);

const required = [
  [host, ".morrow-project-categories.json", "Library 分类 sidecar"],
  [host, "async function createProjectCategory", "创建分类"],
  [host, "async function renameProjectCategory", "重命名分类"],
  [host, "async function deleteProjectCategory", "删除分类"],
  [host, "async function assignProjectCategory", "项目归类"],
  [host, "async function reorderManagedProjects", "项目手动排序"],
  [host, "projectOrder", "项目顺序持久化"],
  [host, "/api/morrow/creation/project-categories", "分类查询 API"],
  [host, "entry.name === projectCategoriesFileName", "项目列表跳过分类 sidecar"],
  [host, "delete store.assignments[projectId]", "删除项目清理分类映射"],
  [host, "const sourceCategoryId", "复制项目继承分类"],
  [bridge, 'case "listProjectCategories"', "桌面分类查询桥接"],
  [bridge, 'case "createProjectCategory"', "桌面创建分类桥接"],
  [bridge, 'case "renameProjectCategory"', "桌面重命名分类桥接"],
  [bridge, 'case "deleteProjectCategory"', "桌面删除分类桥接"],
  [bridge, 'case "assignProjectCategory"', "桌面归类桥接"],
  [bridge, 'case "reorderManagedProjects"', "桌面排序桥接"],
  [preload, "listProjectCategories:", "预加载分类查询入口"],
  [preload, "createProjectCategory:", "预加载创建分类入口"],
  [preload, "renameProjectCategory:", "预加载重命名分类入口"],
  [preload, "deleteProjectCategory:", "预加载删除分类入口"],
  [preload, "assignProjectCategory:", "预加载归类入口"],
  [preload, "reorderManagedProjects:", "预加载排序入口"],
  [runtime, "projectCategoryFilter", "分类筛选状态"],
  [runtime, "添加分类", "分类创建入口"],
  [runtime, "重命名分类", "分类重命名入口"],
  [runtime, "删除分类", "分类删除入口"],
  [runtime, "onReorderProjects", "项目排序控件"],
  [runtime, "onAssignCategory", "项目卡片归类控件"],
  [runtime, "library-project-category-select", "项目卡片分类选择"],
  [runtime, "async function assignProjectCategory", "项目卡片归类处理"],
  [runtime, "project-group-header", "分类大纲分组"],
  [runtime, "draggable={!isChat && !openingId && !pinSavingId}", "项目拖动排序"],
  [runtime, "该分类还没有项目", "分类筛选空态"],
  [styles, ".project-category-toolbar", "分类管理样式"],
  [styles, ".project-group-header", "分类大纲样式"],
];
for (const [source, needle, label] of required) assert.ok(source.includes(needle), `缺少${label}: ${needle}`);
assert.match(host, /projectCategoriesSaveQueue\.catch\(\(\) => \{\}\)\.then\(task\)/, "分类写入必须串行化");
assert.match(host, /writeJsonAtomic\(projectCategoriesFilePath\(\)/, "分类配置必须原子写入");
assert.match(runtime, /categoryFilter === "uncategorized"/, "未分类筛选必须有明确语义");
console.log("creation project categories source checks passed");
