const assert = require("node:assert/strict");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false } });
  await server.listen();
  const address = server.httpServer.address();
  const window = new BrowserWindow({
    width: 1680,
    height: 1040,
    show: false,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/scripts/fixtures/moments-drag-performance.html`);
    await waitFor(window, "document.querySelectorAll('.planner-sortable-image').length === 9", "朋友圈编辑九图未渲染");
    const points = await window.webContents.executeJavaScript(`(() => {
      const tiles = Array.from(document.querySelectorAll('.planner-sortable-image'));
      const center = (node) => { const rect = node.getBoundingClientRect(); return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }; };
      return { from: center(tiles[0]), to: center(tiles[8]) };
    })()`);
    window.webContents.sendInputEvent({ type: "mouseMove", x: points.from.x, y: points.from.y });
    window.webContents.sendInputEvent({ type: "mouseDown", x: points.from.x, y: points.from.y, button: "left", clickCount: 1 });
    window.webContents.sendInputEvent({ type: "mouseMove", x: points.from.x + 8, y: points.from.y + 8, button: "left" });
    await waitFor(window, "document.querySelector('.planner-sortable-image.is-dragging')", "九图拖动未激活");
    const liveText = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('[id^="DndLiveRegion"]')).map((node) => node.textContent || '').join(' ')`);
    assert(!/data:image|base64/i.test(liveText), "拖动辅助文本不得携带 Base64 图片数据");
    assert(liveText.length < 512, `拖动辅助文本异常过长：${liveText.length}`);

    const startedAt = performance.now();
    for (let step = 1; step <= 120; step += 1) {
      const ratio = step / 120;
      window.webContents.sendInputEvent({
        type: "mouseMove",
        x: Math.round(points.from.x + (points.to.x - points.from.x) * ratio),
        y: Math.round(points.from.y + (points.to.y - points.from.y) * ratio),
        button: "left",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    const beforeMouseUp = performance.now();
    window.webContents.sendInputEvent({ type: "mouseUp", x: points.to.x, y: points.to.y, button: "left", clickCount: 1 });
    const afterMouseUp = performance.now();
    const waitStarted = performance.now();
    await waitFor(window, `(() => {
      const snapshot = window.__momentsDragSnapshots.at(-1);
      const post = snapshot?.posts?.find((item) => item.id === 'drag-performance-post');
      const asset = snapshot?.assets?.find((item) => item.id === post?.assetId);
      return Boolean(post?.assetId && asset?.images?.[0] !== window.__momentsDragInitialImages[0]);
    })()`, "九图拖动排序没有写回 canonical asset");
    const waitForMs = performance.now() - waitStarted;
    const elapsedMs = performance.now() - startedAt;
    const targetIndex = await window.webContents.executeJavaScript("window.__momentsDragOrder.indexOf('drag-media-0')");
    assert(targetIndex > 0, `首图拖动后仍停在原位：${targetIndex}`);
    assert(elapsedMs < 1200, `九图 120 步拖动耗时过长：${elapsedMs.toFixed(1)}ms`);
    console.log(`moments drag browser performance passed: 9 x 1MiB legacy images, 120 moves in ${elapsedMs.toFixed(1)}ms (loop ${ (beforeMouseUp - startedAt).toFixed(1)}ms, wait ${waitForMs.toFixed(1)}ms), target index ${targetIndex}`);
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
