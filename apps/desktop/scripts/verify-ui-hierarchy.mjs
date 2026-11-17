import assert from "node:assert/strict";
import fs from "node:fs/promises";

const [shell, simulator, packageJson] = await Promise.all([
  fs.readFile(new URL("../src/morrow/MorrowApp.jsx", import.meta.url), "utf8"),
  fs.readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  fs.readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
]);

assert.match(packageJson.version, /^\d+\.\d+\.0$/, "npm 内部版本必须使用三段式源码版本");
assert.match(shell, /const displayVersion = packageMetadata\.version\.replace\(\/\\\.0\$\/, ""\)/, "可见版本必须紧凑显示为 1.1");
assert.match(shell, /function MorrowGlobalTools[\s\S]*\u8d44源库[\s\S]*\u4eba物库/, "顶层必须提供全局资源库和人物库");
assert.match(shell, /className="morrow-section-toolbar"[\s\S]*\u6c34印[\s\S]*\u8d26号设置/, "水印与账号设置必须位于发布工作台第二行");
const appHeaderStart = shell.indexOf('<header className="app-header morrow-app-header">');
const appHeaderEnd = shell.indexOf("</header>", appHeaderStart);
const appHeader = shell.slice(appHeaderStart, appHeaderEnd);
assert.ok(appHeaderStart >= 0 && appHeaderEnd > appHeaderStart, "MORROW 顶层 header 缺失");
assert.match(appHeader, /className="morrow-header-actions"[\s\S]*MorrowGlobalTools[\s\S]*LicenseStatusButton/, "全局工具与授权入口必须共用右侧 header actions 容器");
assert.doesNotMatch(appHeader, /\n\s{8}<LicenseStatusButton/, "授权入口不得作为三列 header 的第四个直接子节点而隐式换行");
const globalTools = shell.slice(shell.indexOf("function MorrowGlobalTools"), shell.indexOf("function MorrowLaunchScreen"));
assert.doesNotMatch(globalTools, /\u6c34印|\u8d26号设置/, "顶层全局工具不得混入发布板块设置");

const managerStart = simulator.indexOf("function ProjectManagementModal");
const managerEnd = simulator.indexOf("function ProjectCopyDialog", managerStart);
const manager = simulator.slice(managerStart, managerEnd);
assert.ok(managerStart >= 0 && managerEnd > managerStart, "共享项目管理组件缺失");
assert.match(manager, /<strong>\u9879目管理<\/strong>/, "两个模拟器必须共用项目管理标题");
assert.doesNotMatch(manager, /\u65b0建项目|\u4eba物库|\u6253开项目文件/, "项目管理内部不得继续提供新建或人物库事实根入口");
assert.match(simulator, /<ProjectManagementModal kind="moments"/, "朋友圈必须使用共享项目管理");
assert.match(simulator, /<ProjectManagementModal kind="chat"/, "聊天必须使用共享项目管理");
assert.match(simulator, /onNew=\{activeWorkspace === "chat" \? requestNewChatRecord : requestNewMomentsProject\}/, "顶部新建必须分别创建模块项目");
assert.match(simulator, /\u5f53前朋友圈项目有未保存的修改/, "朋友圈顶部新建必须先处理未保存状态");
assert.match(simulator, /<button className="text-button" onClick=\{requestNewPost\}>/, "新建单条朋友圈只保留在左侧编辑标题后");

console.log("MORROW 导航层级、header 授权入口与共享项目管理验证通过。");
