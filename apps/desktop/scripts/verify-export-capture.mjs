import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [appSource, captureSource, momentsPreviewSource, chatSource, preloadSource, desktopSource, hostSource, mainSource, morrowAppSource, stylesSource] = await Promise.all([
  readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/shared/export/capture.js", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx", import.meta.url), "utf8"),
  readFile(new URL("../electron/preload.cjs", import.meta.url), "utf8"),
  readFile(new URL("../electron/creation-desktop.cjs", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/host/creation-host.mjs", import.meta.url), "utf8"),
  readFile(new URL("../electron/main.cjs", import.meta.url), "utf8"),
  readFile(new URL("../src/morrow/MorrowApp.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/styles.css", import.meta.url), "utf8"),
]);

assert.match(appSource, /import \{ capturePreviewPixels \} from "\.\.\/\.\.\/shared\/export\/capture\.js";/);
assert.doesNotMatch(captureSource, /html-to-image|toJpeg|toPng/, "最终导出捕获层不得克隆或重渲染 DOM");
assert.doesNotMatch(appSource, /html-to-image|capturePreviewJpg/, "创作最终导出不得回退到旧 DOM 截图");
assert.match(captureSource, /window\.desktop\.capturePreviewPixels\(/, "当前屏必须调用 Electron 原生像素捕获");
assert.match(captureSource, /function ensureCaptureNodeInViewport[\s\S]*scrollIntoView[\s\S]*capturePreviewPixels/, "批量切换后截图前必须把当前预览完整滚入可视区域，避免捕获下边界越界");
assert.match(captureSource, /await ensureCaptureNodeInViewport\(node\)/, "每条批量导出和当前导出都必须经过可视区域门禁");
assert.match(captureSource, /if \(kind === "moments"\)[\s\S]*await waitForMomentsPreviewSettled[\s\S]*await ensureCaptureNodeInViewport\(node\)/, "朋友圈图片和布局稳定后必须重新测量可视区域，避免二次布局移动造成下边界越界");
assert.match(captureSource, /ensureCaptureNodeInViewport[\s\S]*scrollIntoView\(\{ block: "center", inline: "nearest" \}\)/, "截图前必须把预览滚入完整可见窗口，避免下边界越界");
assert.match(captureSource, /const restoreCaptureViewport = await ensureCaptureNodeInViewport\(node[\s\S]*capture = await window\.desktop\.capturePreviewPixels/, "每次原生截图前必须重新校正最终布局几何，避免图片稳定后矩形再次越界");
assert.match(captureSource, /let restoreCaptureViewport = \(\) => \{\};[\s\S]*restoreCaptureViewport = await ensureCaptureNodeInViewport\(node\)[\s\S]*restoreCaptureViewport\(\)/, "导出前滚动预览后必须恢复用户原来的页面滚动位置");
assert.match(captureSource, /jpegQuality:\s*EXPORT_JPEG_QUALITY/, "当前屏必须明确要求最高 JPG 质量");
assert.match(captureSource, /EXPORT_JPEG_QUALITY = 100/, "长图与当前屏必须使用同一最高 JPG 质量");
assert.match(desktopSource, /image\.toJPEG\(jpegQuality\)/, "Electron 不得把高质量截图再次固定压缩为 95");
assert.match(appSource, /getImageSrc=\{\(image\) => displayImageSrc\(image, true\)\}/, "日常预览必须先请求轻量缩略图");
assert.match(appSource, /function ThumbnailBackedImage[\s\S]*displayImageSrc\(image, true\)[\s\S]*data-morrow-full-src/, "编辑区与发布预览必须统一使用缩略图，并为导出保留原图提升标记");
assert.match(appSource, /<MomentsContentEditor\b[\s\S]*renderMedia: \(\{ item \}\) => <ThumbnailBackedImage image=\{item\} alt=\{item\.name \|\| "已上传图片"\}/, "共享朋友圈编辑器的媒体适配器必须使用缩略图，并保留导出原图提升标记");
assert.equal((appSource.match(/renderMedia: \(\{ item \}\) => <ThumbnailBackedImage image=\{item\}/g) || []).length, 2, "独立与canonical朋友圈编辑器都必须使用ThumbnailBackedImage");
assert.match(appSource, /<MomentsPublishPreview[\s\S]*getImageSrc=\{\(image\) => displayImageSrc\(image, true\)\}/, "发布页预览不得直接解码原始大图");
assert.match(captureSource, /promoteVisiblePreviewImages/, "导出必须只把当前可见缩略图临时提升为原图");
assert.match(captureSource, /img\[data-morrow-full-src\]/, "导出原图提升必须使用受控的图片标记");
assert.match(captureSource, /async function waitForImage\(/, "导出必须逐张等待媒体资源");
assert.match(captureSource, /await image\.decode\?\.\(\);/, "截图前必须等待每张图片 decode 完成");
assert.match(captureSource, /canonicalImageSource[\s\S]*imageSource[\s\S]*imageSnapshots[\s\S]*assertImageSnapshots/, "导出必须冻结并核对 DOM src 与 currentSrc 快照");
assert.match(captureSource, /promotedResources\.assertStable\(\);[\s\S]*window\.desktop\.capturePreviewPixels[\s\S]*assertImageSnapshots\(visibleSnapshots, "导出已停止"\);/, "截图前后必须验证媒体没有换源、未完成或丢失自然尺寸");
assert.match(captureSource, /data-morrow-export-promote/, "临时原图换源必须带标记，避免组件把导出失败写回预览状态");
assert.match(momentsPreviewSource, /onLoad=\{\(event\) => \{ if \(event\.currentTarget\.dataset\.morrowExportPromote === "true"\) return; setLoaded\(true\); \}\}/, "临时原图换源期间不得让图片 onLoad 触发 React 重渲染并把缩略图 src 写回");
assert.doesNotMatch(captureSource, /if \(!image\.naturalWidth\) \{[\s\S]*image\.setAttribute\("src", src\)/, "原图加载失败不得静默回退缩略图后继续导出");
assert.match(captureSource, /freezeTimelineImageResources/, "朋友圈完整长图必须在捕获前冻结同一组轻量图片资源");
assert.match(captureSource, /promoteFullResolution:\s*false/, "朋友圈完整长图不得在每个滚动分段提升 4K 原图");
assert.match(captureSource, /waitForMomentsScrollSettled/, "每个朋友圈长图分段必须等待资源、滚动和布局稳定");
assert.match(captureSource, /assertTimelinePixelsPainted/, "每个朋友圈长图分段必须审核实际 compositor 像素，不能只信任 decode");
assert.match(captureSource, /TIMELINE_PIXEL_CAPTURE_ATTEMPTS/, "像素未绘制时必须按像素信号重试或明确失败");
assert.match(captureSource, /waitForMomentsPreviewSettled/, "所有朋友圈导出入口都必须等待资源、字体、DOM 几何与连续稳定帧");
assert.match(captureSource, /expectedImageSources/, "批量导出必须把当前草稿的预期图片资源签名传入捕获层");
assert.match(captureSource, /verifyTimelinePixels: kind === "moments"/, "朋友圈当前屏与批量导出必须审核真实 compositor 像素");
assert.match(captureSource, /MOMENTS_STABLE_FRAME_COUNT/, "朋友圈导出必须等待连续稳定帧，不得只依赖固定延时");
assert.match(captureSource, /placeholderColor:[\s\S]*colorDistance >= 8/, "像素门禁必须比较真实占位色，不得把合法的纯色图片误判为灰块");
assert.match(desktopSource, /Page\.captureScreenshot/, "Electron 必须从 Chromium 高密度 compositor 捕获");
assert.match(desktopSource, /setZoomFactor\(1\)/, "导出必须临时把持久页面缩放归一到 100% 后再测量捕获区域");
assert.match(desktopSource, /captureNodeId[\s\S]*remeasureCaptureNode/, "页面缩放归一后必须重新测量当前可见预览，不能复用旧缩放矩形");
assert.match(desktopSource, /data-morrow-capture-node[\s\S]*shadowRoot/, "原生捕获重新测量必须跨越 CreationStudio ShadowRoot 查找实时节点");
assert.match(desktopSource, /setZoomFactor\(originalZoomFactor\)/, "导出完成或失败后必须恢复用户原来的页面缩放");
assert.doesNotMatch(desktopSource, /请先把 MORROW 页面缩放恢复为 100% 后再导出/, "持久页面缩放不得直接阻断导出");
assert.match(captureSource, /data-morrow-capture-node[\s\S]*captureNodeId/, "当前朋友圈导出必须为原生捕获提供可重新测量的实时节点标记");
assert.match(chatSource, /captureNodeId/, "聊天隐私实时捕获必须在页面缩放归一后同样重新测量节点");
assert.match(mainSource, /function enforceMorrowPageZoom[\s\S]*setZoomFactor\(1\)/, "MORROW 启动时必须把持久页面缩放恢复为 100%");
assert.match(mainSource, /setVisualZoomLevelLimits\?\.\(1, 1\)/, "MORROW 启动时必须锁定受支持的 100% 页面缩放范围");
assert.match(mainSource, /did-finish-load[\s\S]*enforceMorrowPageZoom/, "页面加载完成后必须再次校正持久页面缩放");
assert.match(morrowAppSource, /morrow-header-actions[\s\S]*MorrowGlobalTools[\s\S]*LicenseStatusButton/, "MORROW 顶栏必须把全局工具和授权入口放在同一右侧容器，不能产生隐式第二行");
assert.match(stylesSource, /\.morrow-header-actions\s*\{[\s\S]*grid-column:\s*3[\s\S]*display:\s*flex/, "MORROW 顶栏右侧容器必须固定在第三列并横向排列，不能把授权入口裁在标题栏下方");
assert.match(desktopSource, /const scale = targetWidth \/ \(sourceWidth \* devicePixelRatio\)/, "高密度捕获必须直接由 Chromium 按目标密度渲染，不得先截小图再放大");
assert.match(desktopSource, /overscanCssPixels/, "小数预览几何必须为 Chromium 裁边预留安全像素");
assert.match(desktopSource, /image\.crop\(\{ x: 0, y: 0, width: targetWidth, height: targetHeight \}\)/, "高密度截图必须裁回严格目标尺寸，不能容忍少像素输出");
assert.doesNotMatch(desktopSource, /capturePage\(/, "导出不得退回桌面缩小预览的低密度截图再放大");
assert.match(preloadSource, /capturePreviewPixels:/, "preload 必须只暴露受限捕获桥接");
assert.match(captureSource, /scope !== "full"/, "共享捕获必须区分当前屏与完整长图");
assert.match(captureSource, /node\.scrollTop = previousScrollTop[\s\S]*onScrollSettled/, "朋友圈长图完成后必须恢复滚动位置");
assert.match(captureSource, /messages\.scrollTop = previousScrollTop[\s\S]*onScrollSettled/, "聊天长图完成后必须恢复消息滚动位置");
assert.match(captureSource, /headerHeight \+ contentHeight \+ footerHeight/, "聊天长图只能保留一次顶部与一次输入栏");
assert.match(captureSource, /context\.drawImage\(/, "长图只能拼接已捕获像素");
assert.match(appSource, /saveCaptureArtifacts[\s\S]*saveSimulatorExport\(capture\.jpegDataUrl/, "正式导出只能保存 JPG 成品");
assert.doesNotMatch(appSource.match(/async function saveCaptureArtifacts[\s\S]*?\n  \}/)?.[0] || "", /pngDataUrl|验收母版/, "PNG 只能由内部视觉验收工具保留，不得写入用户导出目录");
assert.match(appSource, /pixelRatio: preferredPixelRatio = 3/, "所有预览必须固定按 430×932 的 3 倍输出");
assert.doesNotMatch(appSource, /pixelRatio:[^\n]*\? 3 : 2|pixelRatio: 2/, "朋友圈与聊天不得再维护 2×/3×两套成品尺寸");
assert.match(appSource, /preparePixelCapture/, "聊天导出必须刷新同一可见打码画布");
assert.doesNotMatch(appSource, /frame\.style\.height|frame\.style\.overflow/, "完整长图不得扩高或重排预览 DOM");
assert.doesNotMatch(appSource, /batch-export-host|batchCaptureRef|batchExportRef/, "批量导出不得使用屏幕外第二套发布页");
assert.match(appSource, /flushSync\(\(\) => setDraft[\s\S]*publishCaptureRef\.current/, "批量导出必须逐项使用当前可见发布预览");
assert.match(chatSource, /导出当前[\s\S]*完整长图/, "聊天必须提供当前屏和完整长图两个范围");
assert.match(hostSource, /data:image\\\/\(\?:jpeg\|png\)/, "Host 必须按真实 MIME 保存 PNG/JPEG，而不是把 PNG 伪装成 JPG");
assert.match(captureSource, /await document\.fonts\.ready/);
assert.match(captureSource, /node\.querySelectorAll\("img"\)/);
assert.match(captureSource, /node\.classList\.add\("is-export-capture"\)[\s\S]*finally[\s\S]*node\.classList\.remove\("is-export-capture"\)/, "导出时必须只临时移除最外层手机圆角裁切");
assert.match(appSource, /data-morrow-export-exclude/, "全局提示必须标记为导出排除层");
assert.match(captureSource, /suppressExportOverlays\(node\)/, "原生截图前必须临时隐藏覆盖手机画面的全局提示");
assert.match(appSource, /window\.clearTimeout\(notify\.timer\);\s*flushSync\(\(\) => setToast\(""\)\);[\s\S]*capturePreviewPixels\(/, "每次导出必须先卸载全局提示并等待界面刷新，再调用原生截图");
assert.match(captureSource, /if \(scope !== "full"\) \{[\s\S]*return await captureVisibleFrame\(node, pixelRatio/, "原生捕获完成前不得提前恢复手机圆角");
assert.match(captureSource, /kind === "chat"\) return await captureChatLongFrame/, "聊天长图完成前不得提前恢复手机圆角");
assert.match(captureSource, /return await captureScrollableFrame/, "朋友圈长图完成前不得提前恢复手机圆角");
assert.match(appSource, /JPG 已保存到下载/);
assert.doesNotMatch(appSource, /JPG 与 PNG 母版已导出/);

console.log("所见即所得导出验证通过：最终路径只捕获实时预览像素，当前屏/长图/打码同源，并恢复滚动状态。");
