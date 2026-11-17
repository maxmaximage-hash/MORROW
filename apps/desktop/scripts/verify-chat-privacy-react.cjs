const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const privacyCanvas = read("src/modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/react.jsx");
const chat = read("src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx");
const packageJson = read("package.json");

assert.doesNotMatch(packageJson, /"test:chat-privacy-react"\s*:\s*"electron\b/, "组件回归不得启动独立 Electron fixture");
assert.doesNotMatch(fs.readFileSync(__filename, "utf8"), /require\(["']electron["']\)/, "组件回归本身必须无 GUI、无 Electron 进程");

assert.match(privacyCanvas, /const captureStateKey = JSON\.stringify\(\{ contentKey, width, height \}\);/, "底图捕获键只能由内容或布局决定");
assert.match(privacyCanvas, /const renderStateKey = JSON\.stringify\(\{[\s\S]*effectType:[\s\S]*intensity:[\s\S]*manualEnabled:[\s\S]*smartMasks:[\s\S]*items:[\s\S]*overlay,/,
  "效果、强度、智能开关、框选和高亮必须属于同步重绘状态");
assert.match(privacyCanvas, /if \(!captureChanged && sourceRef\.current\?\.image\) return undefined;/,
  "样式变化命中缓存底图时不得重新截图");
assert.match(privacyCanvas, /if \(!sourceRef\.current\?\.image\) return false;/,
  "捕获进行中必须保留上一帧，而不是先清空 Canvas");
assert.match(privacyCanvas, /renderContext\.clearRect[\s\S]*drawOverlay\?\.\(renderContext, \{ phase: "under-masks"[\s\S]*regions\.forEach[\s\S]*drawOverlay\?\.\(renderContext, \{ phase: "above-masks"[\s\S]*context\.clearRect[\s\S]*context\.drawImage\(renderCanvas, 0, 0\)/,
  "高亮、隐私遮罩和最终 Canvas 必须在离屏画布原子合成");
assert.match(privacyCanvas, /currentOverlay\?\.enabled\s*\|\|\s*\(currentLayer\?\.previewVisible && privacyLayerHasMasks\(currentLayer\)\)/,
  "仅启用高亮时仍必须捕获一次固定底图");

assert.match(chat, /const manualRegions = layer\.manualEnabled === false \? \[\] : layer\.items\.map/, "关闭框选必须立即把所有手工区域排除出合成");
assert.match(chat, /privacyEditing && !highlightEditing && privacyLayer\.manualEnabled !== false/, "关闭框选时必须卸载编辑覆盖层，隐藏手工/智能编辑边框并禁止指针交互");
assert.match(privacyCanvas, /if \(tool !== "draw" \|\| layer\?\.manualEnabled === false\)/, "关闭框选时必须禁止新建区域");
assert.match(privacyCanvas, /event\.target\?\.closest\?\./, "框选不能依赖严格的 overlay target，必须允许图片底层冒泡到编辑层");
assert.match(privacyCanvas, /onMouseDown=\{beginDrawing\}[\s\S]*onMouseMove=\{moveDrawing\}[\s\S]*onMouseUp=\{finishDrawing\}/, "正式 Electron 鼠标序列没有 PointerEvents 时仍必须支持框选");
assert.match(privacyCanvas, /\(layer\?\.manualEnabled !== false \? layer\?\.items \|\| \[\] : \[\]\)\.map/, "关闭框选时必须隐藏既有编辑边框并禁止拖动缩放");
assert.match(chat, /const manualEnabled = nextTool === "draw";[\s\S]*patchPrivacyLayer\(\{ manualEnabled \}\);[\s\S]*if \(!manualEnabled\) setSelectedPrivacyId\(""\);/,
  "框选开关必须保留区域数据、清除选中态，并在重新开启时恢复编辑能力");
assert.match(chat, /privacyCanvasRef\.current\?\.redraw\(nextLayer\);[\s\S]*onChange\(\{ \.\.\.normalized, privacyLayer: nextLayer \}\);/,
  "交互状态变化必须将 nextLayer 同步交给同一合成器");

console.log("聊天隐私组件回归通过：无 GUI 静态契约已验证缓存底图、原子合成、框选 off/on/off 与高亮层顺序。");
