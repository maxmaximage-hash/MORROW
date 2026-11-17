import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareChatPixelCapture, prepareChatPrivacyExport } from "../src/modules/creation-studio/runtime/modules/simulator/chat/privacy-export.js";

const desktopDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const messages = {
  scrollTop: 486,
  style: {
    values: new Map(),
    setProperty(name, value) {
      this.values.set(name, value);
    },
    removeProperty(name) {
      this.values.delete(name);
    },
  },
  classList: {
    values: new Set(),
    add(name) {
      this.values.add(name);
    },
    remove(name) {
      this.values.delete(name);
    },
  },
};
const observedStates = [];
const observeState = () => ({
  frozen: messages.classList.values.has("is-export-scroll-frozen"),
  scrollTop: messages.scrollTop,
  translatedBy: messages.style.values.get("--wechat-export-scroll-top") || "",
});
const privacyCanvas = {
  async refresh() {
    observedStates.push(observeState());
  },
};
const layoutStates = [];
const waitForLayout = async () => {
  layoutStates.push(observeState());
};
const statusTransitions = [];

const restore = await prepareChatPrivacyExport({
  messages,
  privacyCanvas,
  waitForLayout,
  freezeStatus: () => statusTransitions.push("frozen"),
  restoreStatus: () => statusTransitions.push("restored"),
});
const frozenState = { frozen: true, scrollTop: 0, translatedBy: "486px" };
assert.deepEqual(observeState(), frozenState, "导出准备必须冻结用户当前可见视口");
assert.deepEqual(observedStates, [frozenState], "导出前必须按冻结后的可见位置完成隐私画布刷新");
assert.deepEqual(layoutStates, [frozenState, frozenState], "隐私刷新前后都必须等待冻结布局稳定");
assert.deepEqual(statusTransitions, ["frozen"], "导出布局开始变化前必须冻结预览中的同一帧状态栏");

await restore();
const restoredState = { frozen: false, scrollTop: 486, translatedBy: "" };
assert.deepEqual(observeState(), restoredState, "导出后必须恢复用户原来的聊天浏览位置");
assert.deepEqual(observedStates, [frozenState, restoredState], "恢复滚动位置后必须再次刷新预览隐私画布");
assert.deepEqual(layoutStates, [frozenState, frozenState, restoredState, restoredState]);
assert.deepEqual(statusTransitions, ["frozen", "restored"], "导出结束必须恢复动态状态栏");

await restore();
assert.deepEqual(observedStates, [frozenState, restoredState], "恢复函数重复调用不得重复刷新或改变位置");

messages.scrollTop = 321;
observedStates.length = 0;
layoutStates.length = 0;
statusTransitions.length = 0;
const pixelCapture = await prepareChatPixelCapture({
  privacyCanvas,
  waitForLayout,
  freezeStatus: () => statusTransitions.push("frozen"),
  restoreStatus: () => statusTransitions.push("restored"),
});
assert.equal(messages.scrollTop, 321, "原生像素捕获准备不得修改真实聊天滚动位置");
assert.deepEqual(statusTransitions, ["frozen"]);
await pixelCapture.refresh();
assert.equal(messages.scrollTop, 321, "长图逐段刷新打码不得冻结或重排消息");
await pixelCapture.restore();
assert.equal(messages.scrollTop, 321, "原生像素捕获恢复后滚动位置必须不变");
assert.deepEqual(statusTransitions, ["frozen", "restored"]);

let blockingRefreshCount = 0;
const blockingRestoreTransitions = [];
const blockingPixelCapture = await prepareChatPixelCapture({
  privacyCanvas: {
    refresh() {
      blockingRefreshCount += 1;
      if (blockingRefreshCount > 1) return new Promise(() => {});
      return undefined;
    },
  },
  waitForLayout: async () => {},
  restoreRefreshTimeoutMs: 5,
  freezeStatus: () => blockingRestoreTransitions.push("frozen"),
  restoreStatus: () => blockingRestoreTransitions.push("restored"),
});
await Promise.race([
  blockingPixelCapture.restore(),
  new Promise((_, reject) => setTimeout(() => reject(new Error("隐私预览恢复不得永久阻塞导出收尾")), 250)),
]);
assert.deepEqual(blockingRestoreTransitions, ["frozen", "restored"], "恢复刷新超时时仍必须恢复状态栏");
assert.equal(blockingRefreshCount, 2, "恢复阶段应尝试刷新隐私画布后按时解锁");

await assert.rejects(
  prepareChatPixelCapture({
    privacyCanvas: { refresh: () => new Promise(() => {}) },
    waitForLayout: async () => {},
    captureRefreshTimeoutMs: 5,
  }),
  /聊天打码刷新超时/,
  "导出前打码刷新异常必须明确失败，不能让导出按钮永久等待",
);

const failedPrepareTransitions = [];
await assert.rejects(
  prepareChatPixelCapture({
    privacyCanvas: null,
    requirePrivacy: true,
    waitForLayout: async () => {},
    freezeStatus: () => failedPrepareTransitions.push("frozen"),
    restoreStatus: () => failedPrepareTransitions.push("restored"),
  }),
  /打码画布尚未准备完成/,
  "存在隐私区域时缺少画布必须停止导出，不能退回未打码 JPG",
);
assert.deepEqual(failedPrepareTransitions, ["frozen", "restored"], "导出准备失败后必须恢复冻结的状态栏");

const [appSource, chatSource, chatStyles, previewSource, privacyCanvasSource] = await Promise.all([
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/App.jsx"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/modules/simulator/chat/chat.css"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/shared/moments-preview/index.jsx"), "utf8"),
  readFile(path.join(desktopDirectory, "src/modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/react.jsx"), "utf8"),
]);

assert.match(appSource, /if \(!chatPrivacyExportRef\.current\?\.preparePixelCapture\)[\s\S]*chatPixelCapture = await chatPrivacyExportRef\.current\.preparePixelCapture\(\)[\s\S]*capturePixels\(node/, "聊天导出必须要求隐私控制器就绪并同步当前可见隐私画布后捕获真实像素");
assert.match(appSource, /classList\.remove\("is-pixel-capturing"\);[\s\S]*await chatPixelCapture\?\.restore\?\.\(\)[\s\S]*finally \{[\s\S]*setExporting\(""\)/, "聊天导出结束必须恢复预览状态并无条件解锁");
assert.match(chatSource, /privacyExportRef\.current = controller/, "微信聊天宿主必须暴露隐私导出同步控制器");
assert.match(chatSource, /freezeStatus:[\s\S]*setExportStatusSnapshot/, "聊天导出必须冻结当前预览状态栏快照");
assert.match(chatSource, /<PhoneStatusDisplay value=\{exportStatusSnapshot \|\| systemStatus\} \/>/, "预览与导出必须复用同一个状态栏 DOM");
assert.match(previewSource, /export function PhoneStatusDisplay\(\{ value \}\)/, "共享状态栏必须提供不自行刷新数据的纯展示组件");
assert.doesNotMatch(chatSource, /html-to-image|toPng|cloneChatScreenForPrivacyCapture|cloneNode\(/, "聊天隐私原像素不得再从隐藏 DOM 克隆重渲染");
assert.match(chatSource, /hiddenNodes = \[[\s\S]*style\.visibility = "hidden"[\s\S]*window\.desktop\.capturePreviewPixels/, "隐私原像素必须来自同一实时聊天预览的 compositor，且捕获只临时隐藏覆盖层");
assert.doesNotMatch(chatSource, /classList\.add\("is-export-capture"\)|classList\.add\("is-live-privacy-source"\)/, "实时隐私取样不得通过切换整屏捕获类触发布局重算");
assert.match(chatSource, /targetWidth: 430,[\s\S]*targetHeight: 932/, "隐私原像素必须保持聊天逻辑画布尺寸");
const resolveRegionsSource = chatSource.match(/function resolveChatPrivacyRegions[\s\S]*?\n\}/)?.[0] || "";
assert.match(resolveRegionsSource, /mergeChatPrivacyRegions\(\{[\s\S]*manualRegions,[\s\S]*smartRegions: smartPrivacyRegions\(target, layer\)/, "智能打码与手工框选必须合并为同一隐私画布区域集合");
assert.match(chatSource, /return \[alignedPrivacySample\(destinationRect\)\];/, "所有隐私区域必须从同一捕获画布的同坐标像素直接取样");
assert.doesNotMatch(chatSource, /sourceElement instanceof HTMLImageElement|naturalWidth \/ Math\.max/, "头像不得绕过实时预览快照单独从原图采样");
assert.doesNotMatch(chatSource, /PRIVACY_SCROLL_OVERSCAN|messageScrollDelta|expandedMessageSourceRect/, "不得再通过扩高克隆和推算偏移拼接手工框选取样");
assert.doesNotMatch(chatSource, /screenPrivacyClasses|smartPrivacyBlur|smartPrivacyPixelScale|titlePrivacyActive|is-privacy-masked/, "聊天 DOM 不得保留第二套智能打码渲染状态");
assert.match(chatSource, /requirePrivacy: privacyCaptureActive/, "存在隐私区域时导出控制器必须启用 fail-closed");
assert.doesNotMatch(chatSource, /normal JPG capture remains available if the privacy preview refresh fails/, "隐私刷新失败不得回退普通 JPG");

const canvasZIndex = Number(chatStyles.match(/\.wechat-privacy-editor \{ width:[^}]*z-index: (\d+)/)?.[1]);
const editorZIndex = Number(chatStyles.match(/\.wechat-privacy-editor \{ z-index: (\d+)/)?.[1]);
const headerZIndex = Number(chatStyles.match(/\.wechat-chat-top \{ z-index: (\d+)/)?.[1]);
assert.ok(canvasZIndex > headerZIndex, "隐私画布必须位于聊天标题导航层之上");
assert.ok(editorZIndex > canvasZIndex, "隐私编辑选框必须位于隐私效果画布之上");
assert.doesNotMatch(chatStyles, /is-privacy-effect-(?:blur|mosaic)|is-privacy-mask-(?:self|peer)-avatars|is-privacy-masked|image-rendering:\s*pixelated/, "CSS 只能负责布局与编辑框，不得承担标题或头像隐私效果");
assert.match(chatStyles, /\.wechat-chat-messages\.is-export-scroll-frozen > \* \{ transform: translateY\(calc\(-1 \* var\(--wechat-export-scroll-top, 0px\)\)\); \}/, "导出冻结态必须用原滚动偏移保持当前视口的 1:1 布局");
assert.match(chatStyles, /\.wechat-chat-screen\.is-pixel-capturing \.wechat-privacy-editor[\s\S]*visibility: hidden/, "像素捕获只能隐藏编辑辅助层，不能通过 display 重排聊天");
assert.match(chatSource, /hiddenNodes\.forEach\(\(node\) => \{ node\.style\.visibility = "hidden"; \}\)/, "实时隐私取样必须只隐藏合成遮罩，不能复制聊天 DOM");
assert.match(privacyCanvasSource, /generationRef[\s\S]*captureStateKeyRef[\s\S]*requestId !== refreshRequestRef\.current/, "共享隐私 Canvas 必须用渲染代次丢弃旧异步捕获");
assert.match(privacyCanvasSource, /captureKey !== captureStateKeyRef\.current/, "底图内容已变化时，旧异步捕获不得覆盖最新画布");
assert.match(privacyCanvasSource, /sourceRef\.current = \{[\s\S]*generation,/, "新底图必须标记对应捕获代次");
assert.doesNotMatch(privacyCanvasSource, /SquaresFour|点选元素|resolveElementMask|tool === "element"/, "聊天打码只保留可靠的框选，不得再暴露无效点选元素");
assert.doesNotMatch(chatSource, /resolveChatPrivacyElementMask|resolveElementMask/, "聊天宿主不得保留已移除的点选元素适配器");
assert.match(chatSource, /const privacyTool = normalized\.privacyLayer\.manualEnabled === false \? "" : "draw"/, "框选启用状态必须来自可持久化的隐私层开关");
assert.match(privacyCanvasSource, /role="checkbox"[\s\S]*aria-checked=\{layer\?\.manualEnabled !== false\}[\s\S]*onToolChange\?\.\(layer\?\.manualEnabled === false \? "draw" : ""\)/, "框选必须是控制手工框层的单一持久开关");
assert.match(resolveRegionsSource, /layer\.manualEnabled === false \? \[\] : layer\.items/, "框选关闭时手工区域必须从合成区域集合排除");
assert.match(privacyCanvasSource, /layer\?\.manualEnabled !== false \? layer\?\.items \|\| \[\] : \[\]/, "框选关闭时编辑边框必须隐藏但保留区域数据");
assert.match(chatStyles, /\.chat-privacy-selection-mode \{ grid-template-columns: 1fr; padding: 0; background: transparent; \}/, "聊天框选开关不得保留取消点选后的空白半格");
assert.match(privacyCanvasSource, /const captureStateKey = JSON\.stringify\(\{ contentKey, width, height \}\)/, "底图刷新状态必须与效果/强度状态分离");
assert.match(privacyCanvasSource, /if \(!force && sourceRef\.current\?\.generation === generationRef\.current\)/, "已有同代底图时必须复用它，不能为导出前准备重复隐藏打码层");
assert.match(chatSource, /changePrivacyType[\s\S]*privacyCanvasRef\.current\?\.redraw\(nextLayer\)[\s\S]*changePrivacyIntensity[\s\S]*privacyCanvasRef\.current\?\.redraw\(nextLayer\)/, "聊天效果和强度变更必须把新图层直接同步重绘到现有底图");
assert.match(privacyCanvasSource, /const redraw = useCallback\(\(nextLayer\)[\s\S]*layerRef\.current = nextLayer[\s\S]*return draw\(\)/, "同步重绘必须只更新当前图层并复用底图，不能重新异步捕获");
assert.match(chatSource, /const setScreenNode = useCallback\(\(node\) => \{[\s\S]*screenRef\.current = node;[\s\S]*\}, \[exportRef\]\);/, "聊天预览目标 ref 必须保持稳定，调整强度时不得短暂置空并清除隐私画布");

console.log("聊天隐私导出验证通过：单一 Canvas、最新代同步、fail-closed 和滚动恢复均正常。");
