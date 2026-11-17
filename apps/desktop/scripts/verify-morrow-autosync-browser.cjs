const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");

async function waitFor(window, expression, message, attempts = 240) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function setFormValue(window, selector, value) {
  await window.webContents.executeJavaScript(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) throw new Error('missing control: ${selector}');
    const prototype = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
}

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false } });
  await server.listen();
  const address = server.httpServer.address();
  const window = new BrowserWindow({
    width: 1500,
    height: 1000,
    show: false,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/scripts/fixtures/morrow-autosync.html`);
    await waitFor(window, "window.__morrowBeforeClose && document.querySelector('.morrow-launch-actions button.publish')", "MorrowApp 未完成隔离加载");
    await window.webContents.executeJavaScript("document.querySelector('.morrow-launch-actions button.publish').click()");
    await waitFor(window, "Array.from(document.querySelectorAll('.morrow-global-navigation button')).some((node) => node.textContent.includes('朋友圈内容库'))", "MorrowApp 发布工作区未打开");
    await waitFor(window, `(() => {
      const post = window.__morrowHost.state.planner.posts.find((item) => item.id === 'inline-canonical-post');
      const asset = window.__morrowHost.state.planner.assets.find((item) => item.id === post?.assetId);
      return Boolean(post?.assetId && asset?.sourcePostId === post.id && asset.text === '测试文案' && asset.images.length === 3 && asset.tags.includes('海外作品') && !('text' in post) && !('images' in post) && !('tags' in post));
    })()`, "MorrowApp 未把有效内联草稿迁移为唯一 canonical asset");
    const canonicalBeforeRestart = await window.webContents.executeJavaScript(`(() => {
      const post = window.__morrowHost.state.planner.posts.find((item) => item.id === 'inline-canonical-post');
      return { assetId: post.assetId, assetCount: window.__morrowHost.state.planner.assets.length };
    })()`);
    await window.webContents.reload();
    await waitFor(window, "document.querySelector('.morrow-launch-actions button.publish')", "MorrowApp canonical 迁移后重载失败");
    await window.webContents.executeJavaScript("document.querySelector('.morrow-launch-actions button.publish').click()");
    await waitFor(window, `(() => {
      const post = window.__morrowHost.state.planner.posts.find((item) => item.id === 'inline-canonical-post');
      return post?.assetId === ${JSON.stringify(canonicalBeforeRestart.assetId)} && window.__morrowHost.state.planner.assets.length === ${canonicalBeforeRestart.assetCount};
    })()`, "canonical 草稿重启后重复建档或 identity 漂移");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.morrow-global-navigation button')).find((node) => node.textContent.includes('朋友圈内容库')).click()`);
    await waitFor(window, "document.querySelector('.library-item')", "MorrowApp 内容库未渲染");
    await setFormValue(window, ".library-search-input", "测试文案");
    await waitFor(window, "Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes('测试文案') && node.textContent.includes('3 张图'))", "canonical 草稿未在内容库跨入口出现");
    await window.webContents.executeJavaScript(`Array.from(Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes('测试文案')).querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')?.textContent.includes('海外作品') && document.querySelectorAll('.library-content-editor .planner-sortable-image').length === 3", "内容库未重开同一 canonical 草稿");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-content-editor button')).find((node) => node.textContent.trim() === '关闭').click()`);
    await setFormValue(window, ".library-search-input", "MorrowApp 自动同步核心");
    await waitFor(window, "Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes('MorrowApp 自动同步核心'))", "核心回归内容未筛选出来");
    await window.webContents.executeJavaScript(`Array.from(Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes('MorrowApp 自动同步核心')).querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')", "MorrowApp 编辑器未打开");

    await setFormValue(window, ".editor-content-type-field select", "work");
    await waitFor(window, "window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.contentType === 'work' && document.querySelector('.library-editor-sync-state.is-saved')", "MorrowApp 离散字段未立即同步");

    const attemptsBeforeText = await window.webContents.executeJavaScript("window.__morrowSaveAttempts.length");
    await setFormValue(window, ".library-content-editor textarea", "MorrowApp 文本防抖同步");
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(await window.webContents.executeJavaScript("window.__morrowSaveAttempts.length"), attemptsBeforeText, "MorrowApp 文本应经过防抖");
    await waitFor(window, "window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.text === 'MorrowApp 文本防抖同步'", "MorrowApp 文本停顿后未同步");

    await setFormValue(window, ".library-content-editor textarea", "入口切换前必须 flush");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.morrow-global-navigation button')).find((node) => node.textContent.includes('发布工作台')).click()`);
    await waitFor(window, "document.querySelector('.morrow-global-navigation button.active')?.textContent.includes('发布工作台') && window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.text === '入口切换前必须 flush'", "MorrowApp 入口切换前未 flush 并 await");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.morrow-global-navigation button')).find((node) => node.textContent.includes('朋友圈内容库')).click()`);
    await waitFor(window, "document.querySelector('.library-item')", "MorrowApp 切回内容库失败");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-item button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')", "MorrowApp 切换入口后未重开 canonical 内容");

    await window.webContents.executeJavaScript("window.__morrowHostMode = 'error'");
    await setFormValue(window, ".editor-content-type-field select", "case");
    await waitFor(window, "document.querySelector('.morrow-save-error') && document.querySelector('.library-editor-sync-state.is-error')", "MorrowApp Host 500 未报错");
    assert.equal(await window.webContents.executeJavaScript("document.querySelector('.library-editor-sync-state').textContent.includes('已同步')"), false, "Host 500 不得显示已同步");
    await window.webContents.executeJavaScript("window.__morrowHostMode = 'success'");
    await waitFor(window, "window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.contentType === 'case' && document.querySelector('.library-editor-sync-state.is-saved')", "MorrowApp Host 恢复后未自动重试");

    await window.webContents.executeJavaScript("window.__morrowHostMode = 'bad-echo'");
    await setFormValue(window, ".editor-content-type-field select", "ad");
    await waitFor(window, "document.querySelector('.morrow-save-error')?.textContent.includes('同步响应与内容')", "Host 写错 canonical 对象时 MorrowApp 未拒绝假成功");
    assert.equal(await window.webContents.executeJavaScript("document.querySelector('.library-editor-sync-state').textContent.includes('已同步')"), false, "Host 回显不一致不得显示已同步");
    await window.webContents.executeJavaScript("window.__morrowHostMode = 'success'");
    await waitFor(window, "window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.contentType === 'ad' && document.querySelector('.library-editor-sync-state.is-saved')", "Host 回显恢复后未自动重试");

    await setFormValue(window, ".library-content-editor textarea", "窗口关闭前必须 flush");
    await window.webContents.executeJavaScript("window.__morrowBeforeClose()");
    await waitFor(window, "window.__morrowCloseResults.at(-1)?.saved === true && window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.text === '窗口关闭前必须 flush'", "MorrowApp 关闭前未 flush 并 await");

    await window.webContents.executeJavaScript("window.__morrowHostMode = 'conflict'");
    await setFormValue(window, ".editor-content-type-field select", "share");
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-conflict')", "MorrowApp revision conflict 未显示");
    const attemptsAtConflict = await window.webContents.executeJavaScript("window.__morrowSaveAttempts.length");
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(await window.webContents.executeJavaScript("window.__morrowSaveAttempts.length"), attemptsAtConflict, "MorrowApp revision conflict 后不得自动覆盖");
    await window.webContents.executeJavaScript("window.__morrowBeforeClose()");
    await waitFor(window, "window.__morrowCloseResults.at(-1)?.saved === false", "revision conflict 时关闭 flush 不得报成功");

    console.log("MorrowApp autosync integration passed: debounce, immediate sync, 500 retry, echo validation, close flush and conflict stop");
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
