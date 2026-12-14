const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");
const qaBase = path.resolve(root, "../../data/qa/20261211-caption-usage-5.39");
fs.mkdirSync(qaBase, { recursive: true });
const qaRoot = fs.mkdtempSync(path.join(qaBase, "autosync-"));
for (const directory of ["runtime", "tmp", "electron-user-data"]) fs.mkdirSync(path.join(qaRoot, directory));
process.env.MORROW_DATA_ROOT = path.join(qaRoot, "runtime");
process.env.TMPDIR = path.join(qaRoot, "tmp");
app.setPath("userData", path.join(qaRoot, "electron-user-data"));

async function waitFor(window, expression, message, attempts = 240) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function setFormValue(window, selector, value) {
  return window.webContents.executeJavaScript(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) throw new Error('missing control: ${selector}');
    const prototype = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, ${JSON.stringify(value)});
    const inputAt = performance.now();
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return inputAt;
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
    // This assertion checks canonical identity across entry points, regardless
    // of the content library's current scheduling filter.
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-sidebar-nav button')).find((node) => node.textContent.startsWith('全部内容')).click()`);
    await setFormValue(window, ".library-search-input", "测试文案");
    await waitFor(window, "Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes('测试文案') && node.textContent.includes('3 张图'))", "canonical 草稿未在内容库跨入口出现");
    await window.webContents.executeJavaScript(`Array.from(Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes('测试文案')).querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')?.textContent.includes('海外作品') && document.querySelectorAll('.library-content-editor .moments-content-image-tile').length === 3", "内容库未重开同一 canonical 草稿");
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.library-content-editor button')).find((node) => node.textContent.trim() === '关闭').click()`);
    await setFormValue(window, ".library-search-input", "MorrowApp 自动同步核心");
    await waitFor(window, "Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes('MorrowApp 自动同步核心'))", "核心回归内容未筛选出来");
    await window.webContents.executeJavaScript(`Array.from(Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes('MorrowApp 自动同步核心')).querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-content-editor')", "MorrowApp 编辑器未打开");

    await setFormValue(window, ".editor-content-type-field select", "work");
    await waitFor(window, "window.__morrowHost.state.planner.assets.find((item) => item.id === 'morrow-core-asset')?.contentType === 'work' && document.querySelector('.library-editor-sync-state.is-saved')", "MorrowApp 离散字段未立即同步");

    const attemptsBeforeText = await window.webContents.executeJavaScript("window.__morrowSaveAttempts.length");
    const textInputAt = await setFormValue(window, ".library-content-editor textarea", "MorrowApp 文本防抖同步");
    await new Promise((resolve) => setTimeout(resolve, 180));
    const debounceProbe = await window.webContents.executeJavaScript(`({ elapsed: performance.now() - ${textInputAt}, attempts: window.__morrowSaveAttempts.slice(${attemptsBeforeText}).map((item) => ({ delta: item.at - ${textInputAt}, text: item.payload.state.planner.assets.find((asset) => asset.id === 'morrow-core-asset')?.text })) })`);
    if (debounceProbe.attempts.length) console.log('autosync debounce diagnostic:', JSON.stringify(debounceProbe));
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
    // The callback waits for a user decision; awaiting it here would prevent
    // the test from clicking that very confirmation dialog.
    await window.webContents.executeJavaScript("void window.__morrowBeforeClose(); true");
    await waitFor(window, "document.querySelector('.library-conflict-close-dialog')", "revision conflict 时关闭必须显示放弃修改确认");
    await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.library-conflict-close-dialog button')).find((node) => node.textContent.includes('取消退出')).click()");
    await waitFor(window, "window.__morrowCloseResults.at(-1)?.saved === false", "revision conflict 时关闭 flush 不得报成功");
    await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('.morrow-save-error button')).find((node) => node.textContent.includes('重新加载最新版本')).click()");
    await waitFor(window, "!document.querySelector('.morrow-save-error') && document.querySelector('.content-library-page') && window.__morrowLibraryReads >= 2", "revision conflict 后未重新加载最新 Library");
    // Explicit conflict recovery replaces the old edit session intentionally.
    // Reopen the saved asset and verify the rejected edit was not committed.
    await setFormValue(window, ".library-search-input", "窗口关闭前必须 flush");
    await waitFor(window, "Array.from(document.querySelectorAll('.library-item')).some((node) => node.textContent.includes('窗口关闭前必须 flush'))", "冲突恢复后缺少已保存内容");
    await window.webContents.executeJavaScript(`Array.from(Array.from(document.querySelectorAll('.library-item')).find((node) => node.textContent.includes('窗口关闭前必须 flush')).querySelectorAll('button')).find((node) => node.textContent.trim() === '编辑').click()`);
    await waitFor(window, "document.querySelector('.library-editor-sync-state.is-saved') && document.querySelector('.editor-content-type-field select')?.value === 'ad'", "revision conflict 后重新打开内容未恢复已保存版本");

    fs.writeFileSync(path.join(qaRoot, "result.json"), JSON.stringify({ ok: true, checks: ["canonical identity across entries", "normal save metadata preserves editor", "debounced text", "immediate metadata", "500 retry", "bad echo rejected", "close flush", "conflict blocks overwrite and close", "conflict reload restores saved content"], ...(await window.webContents.executeJavaScript("({ revision: window.__morrowHost.revision, saveAttempts: window.__morrowSaveAttempts.length })")) }, null, 2));
    console.log(`Autosync proof: ${qaRoot}`);
    console.log("MorrowApp autosync integration passed: debounce, immediate sync, 500 retry, echo validation, close flush, conflict recovery and safe close");
  } catch (error) {
    const diagnostic = await window.webContents.executeJavaScript(`({
      items: Array.from(document.querySelectorAll('.library-item')).map((node) => node.textContent),
      search: document.querySelector('.library-search-input')?.value,
      body: document.body.innerText,
      host: window.__morrowHost,
      attempts: window.__morrowSaveAttempts,
    })`).catch(() => null);
    fs.writeFileSync(path.join(qaRoot, "failure.json"), JSON.stringify(diagnostic, null, 2));
    fs.writeFileSync(path.join(qaRoot, "failure.png"), (await window.capturePage()).toPNG());
    console.error(`Autosync diagnostics: ${qaRoot}`);
    throw error;
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
