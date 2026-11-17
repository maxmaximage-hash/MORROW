import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, "..");
const localVendorDirectory = path.join(
  desktopDirectory,
  "src/modules/creation-studio/runtime/modules/shared/vendor/gravity-people-library/1.0.0",
);

const [morrowApp, creationStudio, creationRuntime, peopleDialog, peopleCss, peopleAdapter] = await Promise.all([
  readFile(path.join(desktopDirectory, "src/morrow/MorrowApp.jsx"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/index.jsx"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/App.jsx"), "utf8"),
  readFile(path.join(localVendorDirectory, "PeopleLibrary.jsx"), "utf8"),
  readFile(path.join(localVendorDirectory, "people-library.css"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/apps/simulator/people-library-adapter.js"), "utf8"),
]);

assert.doesNotMatch(morrowApp, /onNavigate\("people"\)/, "人物库不得成为 MORROW 顶层导航入口");
assert.doesNotMatch(morrowApp, /peopleLibraryRequest/, "MORROW 根层不得保存会在重新进入模拟器时重放的人物库打开请求");
assert.doesNotMatch(creationStudio, /peopleLibraryRequest/, "Shadow DOM 适配层不得透传旧的人物库自动打开请求");
assert.doesNotMatch(creationRuntime, /peopleLibraryRequest/, "创作运行时不得消费旧的人物库自动打开请求");
assert.match(creationRuntime, /setPeopleLibraryOpen\(true\)/, "创作运行时必须复用现有人物库弹窗");
assert.match(creationRuntime, /<PeopleLibraryDialog people=\{people\}/, "人物库入口必须继续使用共享 PeopleLibraryDialog");
assert.match(creationRuntime, /sharedAvatarSource=\{sharedAvatarSource\}/, "人物库弹窗必须接收共享头像源状态");
assert.match(creationRuntime, /onRefresh=\{\(\) => void refreshPeopleLibrary\(\)\}/, "人物库必须提供刷新共享头像源入口");
assert.doesNotMatch(creationRuntime, /onImport=\{addPeople\}|onRefresh=\{\(\) => refreshSocialLibrary|onReveal=\{revealPeopleLibrary\}|onUpdate=\{updatePerson\}|onDelete=\{deletePerson\}/, "正式人物库不得向旧本地导入/打开/刷新/假编辑/假删除入口传递控制");

for (const legacyText of ["人物库文件夹", "批量导入女性头像", "批量导入男性头像", "打开</button>", "刷新</button>"]) {
  assert.doesNotMatch(peopleDialog, new RegExp(legacyText), `人物库弹窗不得继续展示旧本地入口：${legacyText}`);
}
assert.match(peopleDialog, /共享头像源|已同步|离线使用上次可信版本|来源不可用/, "人物库必须展示共享头像源状态");
assert.match(peopleDialog, /刷新共享头像源/, "人物库必须允许用户主动重新读取 Eagle 共享清单");
assert.match(peopleDialog, /没有已登记写回协议/, "人物库必须说明当前不能假写回 Eagle");
assert.match(peopleDialog, /writebackMode = "readonly"/, "人物库默认必须是只读写回语义");
assert.doesNotMatch(peopleCss, /gravity-people-library-import|gravity-people-library-location/, "人物库样式不得保留旧本地文件夹和批量导入入口");
assert.match(peopleAdapter, /writeMode: "readonly-shared-source"/, "人物库 adapter 必须禁止共享源只读状态下的自动保存");
assert.match(peopleAdapter, /importMode: "readonly"/, "人物库 adapter 不得继续暴露导入模式");
assert.doesNotMatch(peopleAdapter, /localStorage|moments-social-library-v1/, "共享人物库不得回退到浏览器本地人物副本");

console.log("人物库集成验证通过：正式人物库已移除旧本地文件夹/打开/刷新/批量导入口，改为共享头像源只读状态面板，且不保留假写回控制。");
