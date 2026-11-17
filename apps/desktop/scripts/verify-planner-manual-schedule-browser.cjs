const assert = require("node:assert/strict");
const path = require("node:path");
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
  const window = new BrowserWindow({ width: 1500, height: 1000, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/scripts/fixtures/planner-manual-schedule.html`);
    await waitFor(window, "Array.from(document.querySelectorAll('.library-detail-actions button')).some((node) => node.textContent.includes('排期'))", "内容库排期入口未渲染");
    await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.library-detail-actions button')).find((node) => node.textContent.includes('排期')).click()");
    await waitFor(window, "document.querySelector('.library-duplicate-dialog')", "手动排期弹窗未打开");
    const fieldLabel = await window.webContents.executeJavaScript("document.querySelector('.library-duplicate-fields label').textContent");
    assert.match(fieldLabel, /发布日期/, "手动排期必须使用固定发布日期，而非起始日期");
    await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.library-duplicate-fields input[type="date"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '2026-08-28');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const slot = document.querySelector('.library-duplicate-fields select');
      const slotSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      slotSetter.call(slot, 'afternoon');
      slot.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.library-duplicate-dialog footer button')).find((node) => node.textContent.includes('生成')).click()");
    await waitFor(window, "window.__manualScheduleSnapshots.some((snapshot) => snapshot.posts.filter((post) => post.assetId === 'manual-ad').length === 3)", "手动排期没有写入三条记录");
    const result = await window.webContents.executeJavaScript(`(() => {
      const snapshot = window.__manualScheduleSnapshots.find((item) => item.posts.filter((post) => post.assetId === 'manual-ad').length === 3);
      return snapshot.posts.filter((post) => post.assetId === 'manual-ad').map((post) => ({ date: post.date, slot: post.slot, snapshotDate: post.scheduleSnapshot?.date, snapshotSlot: post.scheduleSnapshot?.slot }));
    })()`);
    assert.deepEqual(result, [
      { date: "2026-08-28", slot: "afternoon", snapshotDate: "2026-08-28", snapshotSlot: "afternoon" },
      { date: "2026-08-28", slot: "afternoon", snapshotDate: "2026-08-28", snapshotSlot: "afternoon" },
      { date: "2026-08-28", slot: "afternoon", snapshotDate: "2026-08-28", snapshotSlot: "afternoon" },
    ], "冲突位置上的手动排期必须全部精确保留在 2026-08-28 下午");
    console.log("planner manual browser regression passed: fixed date, exact slot, collision co-location, and schedule snapshots");
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
