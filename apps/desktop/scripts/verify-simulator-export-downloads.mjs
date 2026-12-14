import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [packageSource, preloadSource, desktopSource, appSource, privacyCanvasSource, chatSource, lightboxSource] = await Promise.all([
  readFile(new URL("../package.json", import.meta.url), "utf8"),
  readFile(new URL("../electron/preload.cjs", import.meta.url), "utf8"),
  readFile(new URL("../electron/creation-desktop.cjs", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/react.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8"),
]);

assert.match(packageSource, /"test:simulator-export-downloads"\s*:\s*"node scripts\/verify-simulator-export-downloads\.mjs"/);
assert.match(packageSource, /"test:chat-privacy-react"\s*:\s*"node scripts\/verify-chat-privacy-react\.cjs"/, "聊天组件回归不得启动独立 Electron");
assert.match(preloadSource, /saveSimulatorExport: \(dataUrl, name\) => invokeCreation\("saveSimulatorExport", \{ dataUrl, name \}\)/, "preload 必须只暴露统一模拟器导出桥接");
assert.match(desktopSource, /const directory = app\.getPath\("downloads"\);/, "模拟器导出必须每次解析系统 Downloads");
assert.match(desktopSource, /await fsp\.open\(filePath, "wx"\)/, "同名导出必须排他创建，禁止覆盖现有文件");
assert.match(desktopSource, /\$\{baseName\} \(\$\{copyNumber\}\)\$\{extension\}/, "同名导出必须改用递增副本名");
assert.doesNotMatch(desktopSource, /chooseOneTimeExportDirectory|getExportDirectorySettings|saveImageToExportDirectory/, "模拟器不得保留自定义导出目录流程");
assert.doesNotMatch(appSource, /ExportDestinationDialog|chooseOneTimeExportDirectory/, "运行时不得显示模拟器导出位置选择");
assert.match(appSource, /exportDirectory: _legacyExportDirectory/, "旧项目的 exportDirectory 只能作为兼容字段被丢弃");
assert.match(appSource, /saveCaptureArtifacts[\s\S]*saveSimulatorExport\(capture\.jpegDataUrl, fileName\)/, "所有最终 JPG 必须经同一保存器写入 Downloads");
assert.match(appSource, /requestExport\("publish"\)[\s\S]*requestExport\("batch"\)[\s\S]*requestExport\(timelinePreviewMode === "detail" \? "detail" : "timeline", "current"\)[\s\S]*requestExport\("timeline", "full"\)/,
  "发布、批量、详情、主页当前/长图都必须路由统一导出");
assert.match(appSource, /onExport=\{\(scope\) => requestExport\("chat", scope\)\}/, "聊天当前屏与长图必须路由统一导出");
assert.match(appSource, /JPG 已保存到下载/, "成功状态必须明确告知系统下载目录");

assert.match(privacyCanvasSource, /drawOverlay\?\.\(renderContext, \{ phase: "under-masks"[\s\S]*regions\.forEach[\s\S]*drawOverlay\?\.\(renderContext, \{ phase: "above-masks"/, "高亮必须在隐私遮罩下层镂空、上层描边");
assert.match(privacyCanvasSource, /currentOverlay\?\.enabled\s*\|\|\s*\(currentLayer\?\.previewVisible && privacyLayerHasMasks\(currentLayer\)\)/, "仅高亮时仍必须有固定底图");
assert.match(lightboxSource, /event\.key === "ArrowLeft"[\s\S]*event\.key === "ArrowRight"/, "共享大图预览必须支持键盘前后切换");
assert.match(lightboxSource, /image-preview-count/, "共享大图预览必须显示当前序号");
assert.match(lightboxSource, /disabled=\{currentIndex === 0\}[\s\S]*disabled=\{currentIndex === items\.length - 1\}/, "共享大图预览必须在首尾禁用对应箭头");

console.log("模拟器下载导出与共享预览静态回归通过：统一 Downloads 保存、无覆盖副本、高亮合成和 Lightbox 导航契约均已验证。");
