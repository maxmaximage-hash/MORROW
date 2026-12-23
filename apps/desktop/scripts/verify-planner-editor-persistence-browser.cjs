const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");

// Opt in to testing exactly the installed privacy renderer while another task
// edits the source tree. The snapshot is temporary, under MORROW, and read-only
// to Vite; no real Host/Library or installed App files are written.
function installedMediaSnapshot() {
  if (process.env.MORROW_VERIFY_INSTALLED_MEDIA !== "1") return null;
  const appRoot = "/Applications/MORROW.app/Contents";
  const bundle = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", path.join(appRoot, "Info.plist")], { encoding: "utf8" }).trim();
  assert.equal(bundle, "com.maxbrain.morrow");
  const sourceRoot = path.join(appRoot, "Resources/app");
  const tempRoot = path.join(root, ".test-artifacts");
  fs.mkdirSync(tempRoot, { recursive: true });
  const snapshotRoot = fs.mkdtempSync(path.join(tempRoot, "installed-privacy-"));
  const prefixes = ["src/modules/shared/media-annotation"];
  for (const relative of prefixes) fs.cpSync(path.join(sourceRoot, relative), path.join(snapshotRoot, relative), { recursive: true });
  const hashes = Object.fromEntries(["preview.jsx", "index.mjs", "quad-renderer.js"].map((file) => [file, crypto.createHash("sha256").update(fs.readFileSync(path.join(snapshotRoot, prefixes[0], file))).digest("hex")]));
  return {
    snapshotRoot, hashes,
    plugin: {
      name: "verify-installed-privacy-source", enforce: "pre",
      resolveId(source, importer) {
        if (!source.startsWith(".") && !source.startsWith("/")) return null;
        const originalImporter = importer?.startsWith(snapshotRoot) ? path.join(root, path.relative(snapshotRoot, importer)) : importer;
        const resolved = source.startsWith("/src/") ? path.join(root, source.slice(1)) : source.startsWith(".") && originalImporter ? path.resolve(path.dirname(originalImporter), source) : source;
        const relative = path.relative(root, resolved);
        if (prefixes.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))) return path.join(snapshotRoot, relative);
        if (importer?.startsWith(snapshotRoot) && source.startsWith(".")) return resolved;
        return null;
      },
    },
  };
}

function watermarkFixturePlugin() {
  return { name: "isolated-watermark-payload", configureServer(server) {
    server.middlewares.use("/api/watermark-preview-layout", (_request, response) => {
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="16"><rect width="80" height="16" fill="#ffffff"/><text x="2" y="12" font-size="10" fill="#000000">WATERMARK</text></svg>')}`;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ width: 240, height: 240, placements: [{ asset: "fixture", left: 150, top: 220 }], assets: { fixture: { dataUrl, width: 80, height: 16 } } }));
    });
  } };
}

async function waitFor(window, expression, message, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function setFormValue(window, selector, value) {
  await window.webContents.executeJavaScript(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) throw new Error('missing form control: ${selector}');
    const prototype = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
}

async function openLibraryAsset(window, text) {
  await waitFor(window, `Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes(${JSON.stringify(text)}))`, `内容库未找到：${text}`);
  await window.webContents.executeJavaScript(`(() => {
    const card = Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes(${JSON.stringify(text)}));
    const edit = Array.from(card.querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑');
    if (!edit) throw new Error('缺少编辑入口');
    edit.click();
  })()`);
  await waitFor(window, "document.querySelector('.library-content-editor')", `内容编辑器未打开：${text}`);
}

async function closeLibraryEditor(window) {
  await window.webContents.executeJavaScript(`document.querySelector('.editor-head-actions button:last-child').click()`);
}

async function publishedAnnotationState(window, imageIndex) {
  return window.webContents.executeJavaScript(`(() => {
    const asset = window.__plannerDurable.assets.find((item) => item.id === 'published-edit-asset');
    const post = window.__plannerDurable.posts.find((item) => item.id === 'published-edit-post');
    const image = asset.images[${imageIndex}];
    const annotationEntry = Object.entries(asset.mediaAnnotations.byMediaId).find(([id, recipe]) => image?.id ? id === image.id : recipe.sourceRef === (image?.src || image));
    const mediaId = annotationEntry?.[0];
    const { mediaAnnotations, ...publishedContent } = post.scheduleSnapshot;
    return {
      mediaId,
      assetRecipe: annotationEntry?.[1],
      snapshotRecipe: mediaId ? post.scheduleSnapshot.mediaAnnotations?.byMediaId?.[mediaId] : null,
      protectedContent: {
        assetText: asset.text, assetImages: asset.images, assetTags: asset.tags, assetType: asset.contentType,
        postStatus: post.status, postAssetId: post.assetId, postDate: post.date, postSlot: post.slot,
        publishedContent,
      },
    };
  })()`);
}

async function setAnnotationIntensity(window, value) {
  await setFormValue(window, '.media-annotation-intensity input[type="range"]', String(value));
  await waitFor(window, `document.querySelector('.media-annotation-intensity b')?.textContent === '${value}'`, "打码强度未更新");
}

async function closeAnnotationAndLightbox(window) {
  await window.webContents.executeJavaScript("document.querySelector('[aria-label=\"关闭图片打码\"]').click()");
  await waitFor(window, "!document.querySelector('.media-annotation-editor')", "打码编辑器未关闭");
  await waitFor(window, `(() => {
    const canvas = document.querySelector('.image-preview-annotated-frame .morrow-privacy-preview-overlay');
    if (!canvas?.width || !canvas?.height) return false;
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0);
  })()`, "退出编辑器后的大图没有实际打码像素");
  await window.webContents.executeJavaScript("document.querySelector('.image-preview-close').click()");
  await waitFor(window, "!document.querySelector('.image-preview-overlay')", "大图未关闭");
}

async function verifyPrivacyToggle(window) {
  await window.webContents.executeJavaScript(`window.__privacyProbe = () => {
    const tile = document.querySelector('.planner-preview-column .publish-image-open');
    const canvas = tile?.querySelector('.morrow-privacy-preview-overlay');
    if (!canvas?.width || !canvas?.height) return null;
    const region = (x, y, width, height) => {
      const pixels = canvas.getContext('2d').getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), Math.max(1, Math.floor(width * canvas.width)), Math.max(1, Math.floor(height * canvas.height))).data;
      let alpha = 0, hash = 2166136261;
      for (let i = 0; i < pixels.length; i += 1) { hash = Math.imul(hash ^ pixels[i], 16777619); if (i % 4 === 3) alpha += pixels[i]; }
      return { alpha, hash: hash >>> 0 };
    };
    const watermark = tile.querySelector('.morrow-shared-watermark-layer img');
    const bounds = watermark?.getBoundingClientRect();
    const text = tile.querySelector('.media-preview-text-frame');
    const textBounds = text?.getBoundingClientRect();
    const tileBounds = tile.getBoundingClientRect();
    return {
      mask: region(.2, .2, .4, .2), text: region(0, .68, 1, .3), full: region(0, 0, 1, 1),
      textDom: text?.outerHTML || '', textVisible: Boolean(text?.textContent.includes('KEEP TEXT') && textBounds.width > 0 && textBounds.height > 0 && getComputedStyle(text).visibility !== 'hidden'),
      lowerRect: { x: Math.round(tileBounds.left), y: Math.round(tileBounds.top + tileBounds.height * .68), width: Math.floor(tileBounds.width), height: Math.floor(tileBounds.height * .3) },
      watermark: watermark?.outerHTML || '', watermarkVisible: Boolean(watermark?.complete && watermark.naturalWidth > 0 && bounds?.width > 0 && bounds?.height > 0 && getComputedStyle(watermark).visibility !== 'hidden'),
      recipes: JSON.stringify({ asset: window.__plannerLatest.assets.find((a) => a.id === 'published-edit-asset').mediaAnnotations, post: window.__plannerLatest.posts.find((p) => p.id === 'published-edit-post').scheduleSnapshot.mediaAnnotations }),
    };
  }; void 0`);
  await waitFor(window, "window.__privacyProbe()?.mask.alpha > 0 && (window.__privacyProbe()?.text.alpha > 0 || window.__privacyProbe()?.textVisible) && window.__privacyProbe()?.watermarkVisible", "可见打码、文字或水印测试素材未实际渲染");
  async function probe() {
    const state = await window.webContents.executeJavaScript("window.__privacyProbe()");
    const image = await window.webContents.capturePage(state.lowerRect);
    state.lowerScreenshotHash = crypto.createHash('sha256').update(image.toBitmap()).digest('hex');
    return state;
  }
  const before = await probe();
  async function clickToggle(label) {
    const point = await window.webContents.executeJavaScript(`(() => {
      const node = Array.from(document.querySelectorAll('.planner-preview-actions button')).find((button) => button.textContent === ${JSON.stringify(label)});
      if (!node) throw new Error('missing privacy toggle');
      const rect = node.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    window.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
    window.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
  }
  await clickToggle("隐藏打码");
  await waitFor(window, "window.__privacyProbe()?.mask.alpha === 0", "实际点击隐藏打码后，打码区域 canvas 像素没有清空");
  const hidden = await probe();
  assert.deepEqual(hidden.text, before.text, "隐藏打码不得更改文字区域像素");
  assert.equal(hidden.textDom, before.textDom, "隐藏打码不得更改文字图层");
  assert.equal(hidden.lowerScreenshotHash, before.lowerScreenshotHash, "实际合成截图中文字和水印区域像素必须保持一致");
  assert.equal(hidden.watermark, before.watermark, "隐藏打码不得更改水印");
  assert.equal(hidden.watermarkVisible, true, "隐藏打码后水印仍应可见");
  assert.equal(hidden.recipes, before.recipes, "隐藏打码不得改写资产或已发布快照配方");
  await clickToggle("显示打码");
  await waitFor(window, "window.__privacyProbe()?.mask.alpha > 0", "实际点击显示打码后，没有恢复打码像素");
  const restored = await probe();
  assert.deepEqual(restored, before, "显示打码应完整恢复原像素，同时保留文字、水印与配方");
  console.log("installed privacy toggle pixels passed:", JSON.stringify({ shownAlpha: before.mask.alpha, hiddenAlpha: hidden.mask.alpha, restoredAlpha: restored.mask.alpha, textVisible: before.textVisible || before.text.alpha > 0, unchangedTextWatermarkPixels: before.lowerScreenshotHash, watermarkVisible: restored.watermarkVisible, recipeUnchanged: restored.recipes === before.recipes }));
}

async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const installed = installedMediaSnapshot();
  // Do not warm the application's real Library through vite.config.js.
  const server = await createServer({ root, configFile: false, logLevel: "error", plugins: [react(), watermarkFixturePlugin(), ...(installed ? [installed.plugin] : [])], server: { host: "127.0.0.1", port: 4187, strictPort: true } });
  await server.listen();
  const address = server.httpServer.address();
  const window = new BrowserWindow({
    width: 1500,
    height: 1000,
    show: false,
    webPreferences: { partition: `morrow-planner-persistence-${Date.now()}`, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/scripts/fixtures/planner-editor-persistence.html`);
    await waitFor(window, "window.__plannerController && document.querySelector('.library-sidebar-nav')", "自动同步夹具未渲染");
    const forbiddenActions = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).map((node) => node.textContent.trim()).filter((text) => ['保存到内容库', '保存并排期', '提交编辑'].includes(text))`);
    assert.deepEqual(forbiddenActions, [], "朋友圈编辑器不得依赖保存或提交编辑按钮");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.editor-submit-post'))"), false, "内容库编辑器不应显示时间线提交按钮");

    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-sidebar-nav button')).find((node) => node.textContent.includes('全部内容')).click()`);
    await openLibraryAsset(window, "发布时正文必须保持");
    const publishedEditorState = await window.webContents.executeJavaScript(`(() => {
      const type = document.querySelector('.editor-content-type-field select');
      const textarea = document.querySelector('.library-content-editor textarea');
      const image = document.querySelector('.moments-content-image-tile');
      return {
        typeEnabled: Boolean(type && !type.disabled && getComputedStyle(type).pointerEvents !== 'none'),
        bodyProtected: Boolean(textarea && (textarea.matches(':disabled') || getComputedStyle(textarea).pointerEvents === 'none')),
        imageViewable: Boolean(image && getComputedStyle(image).pointerEvents !== 'none' && image.getAttribute('aria-disabled') !== 'true'),
        imageMutationControlsAbsent: !document.querySelector('.moments-content-image-remove, .moments-content-image-add'),
      };
    })()`);
    assert.deepEqual(publishedEditorState, { typeEnabled: true, bodyProtected: true, imageViewable: true, imageMutationControlsAbsent: true }, "已发布内容可查看原图，但不得改动正文和图片");
    await window.webContents.executeJavaScript("document.querySelectorAll('.moments-content-image-tile')[1].click()");
    await waitFor(window, "document.querySelector('.image-preview-count')?.textContent.replace(/\\s/g, '') === '2/2'", "已发布内容库图片不能打开对应大图");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.image-preview-annotate'))"), false, "已发布大图不得提供打码修改入口");
    await window.webContents.executeJavaScript("document.querySelector('.image-preview-close').click()");

    await window.webContents.executeJavaScript("window.__plannerCommitMode = 'error'");
    await setFormValue(window, ".editor-content-type-field select", "ad");
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-error')", "Host 500 未显示同步失败");
    await window.webContents.executeJavaScript(`document.querySelector('.editor-tag-add').click()`);
    await waitFor(window, "document.querySelector('.editor-tag-picker')", "标签选择器未打开");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.editor-tag-picker-list button')).find((node) => node.textContent.includes('广告标签')).click()`);
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.library-content-editor'))"), true, "同步失败不得关闭编辑器");
    assert.equal(await window.webContents.executeJavaScript("document.querySelector('.library-editor-sync-state').textContent.includes('已同步')"), false, "同步失败不得显示已同步");

    await window.webContents.executeJavaScript("window.__plannerCommitMode = 'success'");
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-saved') && window.__plannerDurable.assets.find((item) => item.id === 'published-edit-asset')?.tags?.includes('广告标签')", "Host 恢复后没有自动重试", 240);
    const published = await window.webContents.executeJavaScript(`(() => {
      const asset = window.__plannerDurable.assets.find((item) => item.id === 'published-edit-asset');
      const post = window.__plannerDurable.posts.find((item) => item.id === 'published-edit-post');
      return { type: asset.contentType, tags: asset.tags, text: asset.text, images: asset.images.length, snapshotType: post.scheduleSnapshot.contentType, snapshotText: post.scheduleSnapshot.text };
    })()`);
    assert.equal(published.type, "ad", "已发布内容分类未自动落盘");
    assert(published.tags.includes("广告标签"), "已发布内容标签未自动落盘");
    assert.deepEqual({ text: published.text, images: published.images, snapshotType: published.snapshotType, snapshotText: published.snapshotText }, { text: "发布时正文必须保持", images: 2, snapshotType: "share", snapshotText: "发布时正文必须保持" }, "已发布快照和受保护素材不得被元数据编辑改写");
    await closeLibraryEditor(window);
    await waitFor(window, "!document.querySelector('.library-content-editor')", "已同步编辑器未关闭");

    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-sidebar-nav button')).find((node) => node.textContent.trim().startsWith('分享')).click()`);
    await waitFor(window, "document.querySelector('button[aria-label=\"新建分享朋友圈\"]')", "分享内容新建入口未出现");
    await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="新建分享朋友圈"]').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')", "新建编辑器未打开");
    const attemptsBeforeTyping = await window.webContents.executeJavaScript("window.__plannerCommitAttempts.length");
    await setFormValue(window, ".library-content-editor textarea", "逐");
    await waitFor(window, "window.__plannerLatest.assets.filter((item) => item.text === '逐').length === 1", "首个有效输入未建立唯一 canonical asset");
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(await window.webContents.executeJavaScript("window.__plannerCommitAttempts.length"), attemptsBeforeTyping, "文本输入应先经过 400ms 防抖");
    await setFormValue(window, ".library-content-editor textarea", "逐字输入无需保存按钮");
    await waitFor(window, "window.__plannerDurable.assets.some((item) => item.text === '逐字输入无需保存按钮')", "文本停顿后未自动落盘", 240);
    assert.equal(await window.webContents.executeJavaScript("window.__plannerDurable.assets.filter((item) => item.text.startsWith('逐字输入')).length"), 1, "连续输入不得生成多个草稿副本");

    await window.webContents.executeJavaScript("window.__plannerCommitMode = 'error'");
    await setFormValue(window, ".library-content-editor textarea", "逐字输入无需保存按钮，关闭前 flush");
    await closeLibraryEditor(window);
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-error')", "关闭前 flush 失败未报错");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.library-content-editor'))"), true, "flush 失败时编辑器不得关闭");
    await window.webContents.executeJavaScript("window.__plannerCommitMode = 'success'");
    await waitFor(window, "window.__plannerDurable.assets.some((item) => item.text.endsWith('关闭前 flush')) && document.querySelector('.library-editor-sync-state.is-saved')", "flush 失败后未自动重试", 240);
    await closeLibraryEditor(window);
    await waitFor(window, "!document.querySelector('.library-content-editor')", "同步恢复后仍无法关闭编辑器");

    await window.webContents.executeJavaScript("window.__setPlannerFixturePage('workbench')");
    await waitFor(window, "document.querySelector('[data-post-id=published-edit-post]')", "已发布时间线内容未显示");
    await window.webContents.executeJavaScript("document.querySelector('[data-post-id=published-edit-post]').click()");
    await waitFor(window, "document.querySelectorAll('.publish-image-open').length === 2", "已发布发布页没有只读大图入口");
    const protectedBeforeAnnotation = (await publishedAnnotationState(window, 1)).protectedContent;
    await window.webContents.executeJavaScript("document.querySelectorAll('.publish-image-open')[1].click()");
    await waitFor(window, "document.querySelector('.image-preview-count')?.textContent.replace(/\\s/g, '') === '2/2'", "已发布发布页图片未打开对应原图");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.image-preview-annotate'))"), true, "已发布发布页大图必须保留打码入口");
    await window.webContents.executeJavaScript("document.querySelector('.image-preview-annotate').click()");
    await waitFor(window, "document.querySelector('.media-quad-privacy-editor')?.clientWidth > 0", "已发布图片打码编辑器未打开");
    const drawPoints = await window.webContents.executeJavaScript(`(() => {
      const rect = document.querySelector('.media-annotation-image-stage').getBoundingClientRect();
      return { from: { x: Math.round(rect.left + rect.width * .2), y: Math.round(rect.top + rect.height * .2) }, to: { x: Math.round(rect.left + rect.width * .65), y: Math.round(rect.top + rect.height * .6) } };
    })()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...drawPoints.from });
    window.webContents.sendInputEvent({ type: 'mouseDown', ...drawPoints.from, button: 'left', clickCount: 1 });
    window.webContents.sendInputEvent({ type: 'mouseMove', ...drawPoints.to, button: 'left' });
    window.webContents.sendInputEvent({ type: 'mouseUp', ...drawPoints.to, button: 'left', clickCount: 1 });
    await waitFor(window, "document.querySelectorAll('.media-quad-handle').length === 4", "已发布图片未生成可编辑四角选区");
    await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.media-annotation-effect-tabs button')).find((node) => node.textContent.trim() === '马赛克').click()");
    await setAnnotationIntensity(window, 18);
    await waitFor(window, `(() => {
      const asset = window.__plannerDurable.assets.find((item) => item.id === 'published-edit-asset');
      const image = asset.images[1];
      return Object.entries(asset.mediaAnnotations.byMediaId).some(([id, recipe]) => (image?.id ? id === image.id : recipe.sourceRef === (image?.src || image)) && recipe.privacy.regions.length === 1 && recipe.privacy.effect === 'pixelate' && recipe.privacy.intensity === 18);
    })()`, "已发布图片打码没有即时持久化到资产");
    await closeAnnotationAndLightbox(window);
    const firstAnnotated = await publishedAnnotationState(window, 1);
    assert.deepEqual(firstAnnotated.assetRecipe, firstAnnotated.snapshotRecipe, "已发布打码必须同步资产和当前发布快照");
    assert.deepEqual(firstAnnotated.protectedContent, protectedBeforeAnnotation, "打码不得改写正文、图序、分类标签或发布状态");
    await waitFor(window, `['.planner-preview-column .publish-image-open', '.moments-content-image-tile'].every((selector) => {
      const canvas = document.querySelectorAll(selector)[1]?.querySelector('.morrow-privacy-preview-overlay');
      return canvas?.width && canvas?.height && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0);
    })`, "已发布图片打码未同时显示在手机预览和右侧缩略图");
    await window.webContents.executeJavaScript("document.querySelectorAll('.publish-image-open')[1].click()");
    await waitFor(window, "document.querySelector('.image-preview-annotate')", "重开已发布大图后打码入口消失");
    await window.webContents.executeJavaScript("document.querySelector('.image-preview-annotate').click()");
    await waitFor(window, "document.querySelectorAll('.media-quad-handle').length === 4 && document.querySelector('.media-annotation-intensity b')?.textContent === '18'", "重开后打码区域或强度回退");
    await closeAnnotationAndLightbox(window);
    await window.webContents.executeJavaScript("document.querySelectorAll('.moments-content-image-tile')[0].click()");
    await waitFor(window, "document.querySelector('.image-preview-count')?.textContent.replace(/\\s/g, '') === '1/2'", "已发布编辑页图片未打开对应原图");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.image-preview-annotate'))"), true, "已发布编辑页大图必须保留打码入口");
    await window.webContents.executeJavaScript("document.querySelector('.image-preview-annotate').click()");
    await waitFor(window, "document.querySelectorAll('.media-quad-handle').length === 4", "右侧入口未加载原有打码区域");
    await setAnnotationIntensity(window, 20);
    await waitFor(window, `Object.values(window.__plannerDurable.posts.find((item) => item.id === 'published-edit-post').scheduleSnapshot.mediaAnnotations.byMediaId).some((recipe) => recipe.privacy.regions.length === 1 && recipe.privacy.intensity === 20)`, "右侧入口打码强度未同步发布快照");
    await closeAnnotationAndLightbox(window);
    const secondAnnotated = await publishedAnnotationState(window, 0);
    assert.deepEqual(secondAnnotated.assetRecipe, secondAnnotated.snapshotRecipe, "右侧入口打码必须同步资产和当前发布快照");
    assert.deepEqual(secondAnnotated.protectedContent, protectedBeforeAnnotation, "右侧入口打码不得改写已发布正文、图片和状态");
    assert.deepEqual((await publishedAnnotationState(window, 1)).assetRecipe, firstAnnotated.assetRecipe, "编辑第一张图片不得改写第二张图片的打码");
    await window.webContents.executeJavaScript("document.querySelectorAll('.moments-content-image-tile')[0].click()");
    await waitFor(window, "document.querySelector('.image-preview-annotate')", "右侧入口重开后打码按钮消失");
    await window.webContents.executeJavaScript("document.querySelector('.image-preview-annotate').click()");
    await waitFor(window, "document.querySelectorAll('.media-quad-handle').length === 4 && document.querySelector('.media-annotation-intensity b')?.textContent === '20'", "右侧入口重开后打码区域或强度回退");
    await closeAnnotationAndLightbox(window);
    console.log('published image annotation passed: both workbench entries, native rectangle, durable asset/snapshot sync, visible pixels, reopen and immutable body/image order/status');
    if (installed) {
      console.log("installed privacy source SHA256:", JSON.stringify(installed.hashes));
      await verifyPrivacyToggle(window);
    }
    await waitFor(window, "document.querySelector('[data-post-id=\"timeline-nine-post\"]')", "九图时间线内容未显示");
    await window.webContents.executeJavaScript(`document.querySelector('[data-post-id="timeline-nine-post"]').click()`);
    await waitFor(window, "document.querySelectorAll('.moments-content-image-tile').length === 9", "九图编辑器未渲染");
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.editor-submit-post'))"), true, "时间线九图编辑必须保留完成编辑状态的提交按钮");
    const points = await window.webContents.executeJavaScript(`(() => {
      const tiles = Array.from(document.querySelectorAll('.moments-content-image-tile'));
      const center = (node) => { const rect = node.getBoundingClientRect(); return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }; };
      return { from: center(tiles[0]), to: center(tiles[8]) };
    })()`);
    window.webContents.sendInputEvent({ type: "mouseMove", x: points.from.x, y: points.from.y });
    window.webContents.sendInputEvent({ type: "mouseDown", x: points.from.x, y: points.from.y, button: "left", clickCount: 1 });
    window.webContents.sendInputEvent({ type: "mouseMove", x: points.from.x + 8, y: points.from.y + 8, button: "left" });
    await waitFor(window, "document.querySelector('.moments-content-image-tile.is-dragging')", "九图拖动未激活");
    for (let step = 1; step <= 24; step += 1) {
      const ratio = step / 24;
      window.webContents.sendInputEvent({
        type: "mouseMove",
        x: Math.round(points.from.x + (points.to.x - points.from.x) * ratio),
        y: Math.round(points.from.y + (points.to.y - points.from.y) * ratio),
        button: "left",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    window.webContents.sendInputEvent({ type: "mouseUp", x: points.to.x, y: points.to.y, button: "left", clickCount: 1 });
    await waitFor(window, `(() => {
      const identity = (image) => image?.id || image?.src || image;
      const images = window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset')?.images;
      return images?.length === 9 && identity(images[0]) !== identity(window.__plannerInitialNineImages[0]);
    })()`, "九图拖动顺序未立即落盘", 240);

    await setFormValue(window, ".planner-editor-grid input[type=date]", "2026-08-28");
    await setFormValue(window, ".planner-editor-grid select:not(.editor-content-type-field select)", "afternoon");
    await waitFor(window, "(() => { const post = window.__plannerDurable.posts.find((item) => item.id === 'timeline-nine-post'); const asset = window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset'); return post?.assetId === 'timeline-nine-asset' && post?.date === '2026-08-28' && post?.slot === 'afternoon' && post?.scheduleSnapshot?.date === '2026-08-28' && post?.scheduleSnapshot?.slot === 'afternoon' && asset?.contentType === 'work' && asset?.tags?.includes('海外作品') && asset?.tags?.includes('九图顺序'); })()", "仅修改日期和时段时 canonical 排期绑定未立即同步", 240);
    const movedSchedule = await window.webContents.executeJavaScript(`(() => {
      const post = window.__plannerDurable.posts.find((item) => item.id === 'timeline-nine-post');
      const asset = window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset');
      return {
        date: post?.date,
        slot: post?.slot,
        assetId: post?.assetId,
        snapshotDate: post?.scheduleSnapshot?.date,
        snapshotSlot: post?.scheduleSnapshot?.slot,
        snapshotStatus: post?.scheduleSnapshot?.status,
        oldPositionCount: window.__plannerDurable.posts.filter((item) => item.id === 'timeline-nine-post' && item.date === '2026-08-27' && item.slot === 'afternoon').length,
        assetImages: asset?.images?.length,
        assetText: asset?.text,
        assetTags: asset?.tags,
      };
    })()`);
    assert.deepEqual(movedSchedule, {
      date: '2026-08-28',
      slot: 'afternoon',
      assetId: 'timeline-nine-asset',
      snapshotDate: '2026-08-28',
      snapshotSlot: 'afternoon',
      snapshotStatus: 'pending',
      oldPositionCount: 0,
      assetImages: 9,
      assetText: '测试文案',
      assetTags: ['海外作品', '九图顺序'],
    }, '已排期内容改期必须保留 canonical asset、快照、九图正文标签，并从原位置唯一移除');
    await setFormValue(window, ".editor-content-type-field select", "case");
    await window.webContents.executeJavaScript(`document.querySelector('.editor-tag-add').click()`);
    await waitFor(window, "document.querySelector('.editor-tag-picker')", "案例标签选择器未打开");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.editor-tag-picker-list button')).find((node) => node.textContent.includes('案例标签')).click()`);
    await waitFor(window, "window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset')?.contentType === 'case' && window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset')?.tags?.includes('案例标签')", "分类或标签未立即同步", 240);
    await window.webContents.executeJavaScript(`document.querySelector('.moments-content-image-remove').click()`);
    await waitFor(window, "window.__plannerDurable.assets.find((item) => item.id === 'timeline-nine-asset')?.images?.length === 8", "删除媒体后未立即同步", 240);

    await window.webContents.executeJavaScript("window.__setPlannerFixturePage('library')");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-sidebar-nav button')).find((node) => node.textContent.includes('全部内容')).click()`);
    await openLibraryAsset(window, "测试文案");
    const reopened = await window.webContents.executeJavaScript(`({ type: document.querySelector('.editor-content-type-field select').value, imageCount: document.querySelectorAll('.moments-content-image-tile').length, tagVisible: document.body.textContent.includes('案例标签') })`);
    assert.deepEqual(reopened, { type: "case", imageCount: 8, tagVisible: true }, "跨入口重开必须读取同一 canonical 状态");
    await closeLibraryEditor(window);
    await waitFor(window, "!document.querySelector('.library-content-editor')", "跨入口重开后无法关闭");
    await openLibraryAsset(window, "测试文案");
    assert.equal(await window.webContents.executeJavaScript("document.querySelectorAll('.moments-content-image-tile').length"), 8, "连续重开媒体状态回退");

    await window.webContents.executeJavaScript("window.__plannerCommitMode = 'conflict'");
    await setFormValue(window, ".editor-content-type-field select", "work");
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-conflict')", "revision conflict 未显示冲突状态");
    const attemptsAtConflict = await window.webContents.executeJavaScript("window.__plannerCommitAttempts.length");
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.equal(await window.webContents.executeJavaScript("window.__plannerCommitAttempts.length"), attemptsAtConflict, "revision conflict 后不得继续自动覆盖");
    assert.equal(await window.webContents.executeJavaScript("document.querySelector('.library-editor-sync-state').textContent.includes('已同步')"), false, "revision conflict 不得显示已同步");
    await closeLibraryEditor(window);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('.library-content-editor'))"), true, "revision conflict 时关闭不得丢弃 dirty 内容");

    console.log("planner autosync browser passed: no save action, canonical first input, debounce, immediate metadata/media/order sync, retry, flush gate, cross-entry reopen and conflict stop");
  } finally {
    window.destroy();
    await server.close();
    if (installed) fs.rmSync(installed.snapshotRoot, { recursive: true, force: true });
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
