const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const root = path.resolve(__dirname, "..");

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
async function text(window, value) {
  await window.webContents.executeJavaScript(`(() => {
    const node = document.querySelector('.editor-panel textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}
async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const window = new BrowserWindow({ width: 1500, height: 1000, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/creation-license-recovery.html`);
    await waitFor(window, "document.querySelector('.editor-panel textarea')", "独立创作 React 夹具未就绪");
    await text(window, "到期时保留的朋友圈草稿");
    await waitFor(window, "window.__creationAttempts.length > 0 && document.querySelector('.project-save-status.is-error')", "到期保存失败未保留错误状态");
    await window.webContents.executeJavaScript("window.__creationSaveMode='success'; window.dispatchEvent(new Event('morrow:license-restored'))");
    await waitFor(window, "window.__creationDurable?.posts?.some(p=>p.text==='到期时保留的朋友圈草稿') && document.querySelector('.project-save-status.is-saved')", "续期未在无需再次输入时恢复独立创作保存");
    assert.equal(await window.webContents.executeJavaScript("window.__creationDurable.posts.length"), 1);
    assert.equal(await window.webContents.executeJavaScript("new Set(window.__creationAttempts.map(a=>a.payload.posts[0]?.id).filter(Boolean)).size"), 1, "失败重试不得创建重复草稿身份");

    await window.webContents.executeJavaScript("document.getElementById('root').style.display='none'; window.__creationSaveMode='conflict'");
    await text(window, "隐藏创作工作区仍有未同步草稿");
    await waitFor(window, "document.querySelector('.project-save-status.is-error')", "隐藏工作区冲突未出现");
    const failed = await window.webContents.executeJavaScript("window.__flushCreation()");
    assert.equal(failed.registered, 1, "关闭事件必须同步注册创作 flush promise");
    assert.deepEqual(failed.results, [false], "创作保存冲突必须阻止关闭");
    await window.webContents.executeJavaScript("window.__creationSaveMode='success'");
    const saved = await window.webContents.executeJavaScript("window.__flushCreation()");
    assert.deepEqual(saved.results, [true], "关闭前必须保存隐藏工作区的最新草稿");
    assert.equal(await window.webContents.executeJavaScript("window.__creationDurable.posts[0].text"), "隐藏创作工作区仍有未同步草稿");

    await window.webContents.executeJavaScript("window.__creationSaveMode='hold'; window.__creationHeldRelease=null");
    await text(window, "已经在途的旧版本");
    await waitFor(window, "window.__creationHeldRelease", "旧保存未进入受控等待");
    await text(window, "排队关闭必须保存的最新版本");
    await window.webContents.executeJavaScript("window.__creationFlushPending=window.__flushCreation(); window.__creationSaveMode='success'; window.__creationHeldRelease()");
    assert.deepEqual((await window.webContents.executeJavaScript("window.__creationFlushPending")).results, [true]);
    assert.equal(await window.webContents.executeJavaScript("window.__creationDurable.posts[0].text"), "排队关闭必须保存的最新版本", "保存队列不能使用旧 React 闭包覆盖新内容");
    assert.equal(await window.webContents.executeJavaScript("window.__creationDurable.posts.length"), 1);
    const before = await window.webContents.executeJavaScript("window.__creationRevision");
    await window.webContents.executeJavaScript("Promise.all([window.__flushCreation(),window.__flushCreation()])");
    assert.equal(await window.webContents.executeJavaScript("window.__creationRevision"), before, "无 dirty 时重复关闭 flush 不应产生重复写入");
    console.log("独立创作授权恢复浏览器验证通过：到期失败保留、续期自动重试、稳定草稿ID、隐藏工作区关闭flush、冲突阻止关闭、在途保存后最新快照与CAS守卫。");
  } finally { window.destroy(); await server.close(); }
}
app.whenReady().then(run).then(()=>app.quit(), error=>{ console.error(error); app.exit(1); });
