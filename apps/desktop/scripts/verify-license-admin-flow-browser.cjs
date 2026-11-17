const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { app, BrowserWindow } = require("electron");
const root = path.resolve(__dirname, "..");
const screenshots = path.resolve(root, "../../backups/license-ux-20261025");

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
const evaluate = (window, code) => window.webContents.executeJavaScript(code);
async function value(window, selector, next) {
  await evaluate(window, `(() => { const node=document.querySelector(${JSON.stringify(selector)}); if(!node)throw Error('missing control'); const prototype=node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype,'value').set.call(node,${JSON.stringify(next)}); node.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true})); })()`);
}
async function click(window, selector) { await evaluate(window, `document.querySelector(${JSON.stringify(selector)}).click()`); }
async function row(window, name) { await evaluate(window, `Array.from(document.querySelectorAll('.license-device-row')).find(node=>node.textContent.includes(${JSON.stringify(name)})).click()`); }
async function textButton(window, text, scope = ".license-center") { await evaluate(window, `Array.from(document.querySelectorAll(${JSON.stringify(scope + " button")})).find(node=>node.textContent.trim()===${JSON.stringify(text)}).click()`); }
async function shot(window, name) { await evaluate(window, "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))"); const image = await window.webContents.capturePage(); await fs.writeFile(path.join(screenshots, name), image.toPNG()); }

async function run() {
  const { createServer } = await import("vite");
  const react = (await import("@vitejs/plugin-react")).default;
  const server = await createServer({ root, configFile: false, plugins: [react()], logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false } });
  await server.listen();
  const window = new BrowserWindow({ width: 1400, height: 960, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  await fs.mkdir(screenshots, { recursive: true });
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/license-admin-center.html`);
    await waitFor(window, "document.querySelectorAll('.license-device-row').length===6", "设备聚合列表未加载");
    assert.equal(await evaluate(window, "Boolean(document.querySelector('.license-center-form'))"), false, "默认不应铺开新建表单");
    assert.equal(await evaluate(window, "document.querySelector('.license-device-footer').textContent.includes('10 次签发')"), true);
    await row(window, "林晓");
    assert.equal(await evaluate(window, "document.querySelector('.license-detail-deadline strong').textContent.includes('2026/11/24')"), true, "最近代次不能被历史更长到期覆盖");
    await shot(window, "02-device-overview.png");
    await value(window, "[aria-label='搜索用户或设备码']", "1111-2222 … 7777-8888");
    await waitFor(window, "document.querySelectorAll('.license-device-row').length===1", "简写设备码搜索失败");
    await value(window, "[aria-label='搜索用户或设备码']", "林晓");
    assert.equal(await evaluate(window, "document.querySelectorAll('.license-device-row').length"), 1);
    await value(window, "[aria-label='搜索用户或设备码']", "");
    await value(window, "[aria-label='筛选授权状态']", "soon");
    await waitFor(window, "document.querySelectorAll('.license-device-row').length===1 && document.querySelector('.license-device-row').textContent.includes('陈宇')", "到期筛选错误");
    await value(window, "[aria-label='筛选授权状态']", "all");
    await row(window, "林晓");
    await click(window, "#license-detail-tab-history");
    await waitFor(window, "document.querySelectorAll('.license-history-record').length===3", "同设备签发历史未归并");
    assert.equal(await evaluate(window, "document.querySelectorAll('.license-history-record details[open]').length"), 0, "历史不应默认暴露整屏凭证");
    await shot(window, "03-device-history.png");
    await row(window, "王喆");
    assert.equal(await evaluate(window, "document.querySelector('.license-detail-actions button:nth-child(2)').disabled"), true, "已到期不能通过主操作发旧码");
    await row(window, "待核对");
    assert.equal(await evaluate(window, "document.querySelector('.license-detail-actions button:first-child').disabled && document.querySelector('.license-stop-link').disabled"), true, "非法设备身份不能续期或停用");
    await row(window, "周可");
    assert.equal(await evaluate(window, "document.querySelector('.license-stop-link').disabled"), false, "各份单独撤销过仍应允许批量整机凭证");
    await textButton(window, "查看并复制停用凭证");
    assert.equal(await evaluate(window, "document.querySelector('.license-success-warning').textContent.includes('仅针对选中的历史授权')"), true, "旧单码凭证不得冒充整机凭证");
    await textButton(window, "完成");
    await row(window, "Mia"); await click(window, "#license-detail-tab-history");
    await evaluate(window, "document.querySelector('.license-history-record details').open=true");
    await textButton(window, "查看停用凭证");
    assert.equal(await evaluate(window, "document.querySelector('.license-success-warning').textContent.includes('2 次历史授权')"), true, "历史批量凭证应保留真实范围");
    await textButton(window, "完成"); await row(window, "周可"); await click(window, ".license-stop-link");
    await waitFor(window, "document.querySelector('.license-stop-page')", "设备停用确认未打开");
    await waitFor(window, "document.activeElement.textContent==='取消，保留授权'", "危险确认应在下一布局帧聚焦取消");
    assert.equal(await evaluate(window, "document.activeElement.textContent==='取消，保留授权'"), true, "危险操作默认焦点必须取消");
    const requestsBeforeCancel = await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-revoke').length");
    await evaluate(window, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await waitFor(window, "document.querySelector('.license-center--overview')", "ESC应返回设备总览");
    assert.equal(await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-revoke').length"), requestsBeforeCancel);
    await click(window, ".license-stop-link"); await shot(window, "04-device-stop-confirm.png");
    await textButton(window, "确认生成停用凭证");
    await waitFor(window, "document.querySelector('.license-success-warning')?.textContent.includes('2 次历史授权')", "整设备凭证范围错误");
    assert.equal(await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-revoke').at(-1).payload.scope"), "device");
    await click(window, ".license-success-copy");
    await waitFor(window, "window.__adminFixture.clipboard.includes('离线停用凭证') && window.__adminFixture.clipboard.includes('只有在使用端导入后才会生效')", "交付不得宣称已远程停用");
    await textButton(window, "完成");

    await textButton(window, "新增授权");
    await waitFor(window, "document.querySelector('.license-center-form')", "新增表单未打开");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权设备码\"]').value"), "", "新增授权不得默认管理员本机设备码");
    await value(window, "[aria-label='授权用户名称']", "许宁 · 插画工作室");
    await value(window, "[aria-label='授权设备码']", "invalid");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权设备码\"]').getAttribute('aria-invalid')==='true' && document.querySelector('.license-center-form button[type=submit]').disabled"), true);
    await value(window, "[aria-label='授权设备码']", "AAAABBBBCCCCDDDDEEEEFFFF11112222");
    await textButton(window, "7 天");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权截止时间\"]').value"), "2026-11-01T16:00");
    await textButton(window, "自定义"); await value(window, "[aria-label='授权截止时间']", "2027-01-02T03:04:05");
    assert.equal(await evaluate(window, "(() => { const button=document.querySelector('.license-center-form button[type=submit]').getBoundingClientRect(); const dialog=document.querySelector('.license-center').getBoundingClientRect(); return button.bottom<=dialog.bottom-5 && button.top>=dialog.top; })()"), true, "主要提交操作必须在桌面首屏保持可见");
    await shot(window, "05-new-authorization.png");
    await evaluate(window, "window.__adminFixture.mode='issue-error'"); await click(window, ".license-center-form button[type=submit]");
    await waitFor(window, "document.querySelector('.license-center-error')?.textContent.includes('隔离签发失败')", "签发失败未回显");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权用户名称\"]').value"), "许宁 · 插画工作室", "失败后必须保留输入");
    await evaluate(window, "window.__adminFixture.mode='success'"); await click(window, ".license-center-form button[type=submit]");
    await waitFor(window, "document.querySelector('.license-success-page')", "生成后未进入独立交付成功态");
    assert.equal(await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-issue').at(-1).payload.expiresAt"), "2027-01-02T03:04:05+08:00");
    await click(window, ".license-success-copy");
    await waitFor(window, "window.__adminFixture.clipboard.includes('先安装管理员发来的最新版') && window.__adminFixture.clipboard.includes('MORROW1.')", "复制交付说明不完整");
    await shot(window, "06-ready-to-share.png");
    await evaluate(window, "window.__adminFixture.copyFailure=true"); await click(window, ".license-success-copy");
    await waitFor(window, "document.querySelector('.license-center-error')?.textContent.includes('复制失败')", "剪贴板失败需明确告知");
    await evaluate(window, "window.__adminFixture.copyFailure=false"); await click(window, ".license-success-copy");
    await waitFor(window, "!document.querySelector('.license-center-error')", "复制恢复后应清除复制错误");
    await textButton(window, "完成"); await row(window, "许宁"); await textButton(window, "续期授权");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权设备码\"]').readOnly"), true, "续期设备必须锁定");
    assert.equal(await evaluate(window, "document.querySelector('[aria-label=\"授权截止时间\"]').value"), "2027-02-01T03:04:05", "续期应从较晚的现期限加30天");
    await value(window, "[aria-label='授权用户名称']", "许宁 · 更新名称");
    await click(window, ".license-center-form button[type=submit]"); await waitFor(window, "document.querySelector('.license-success-page')", "续期未完成");
    assert.equal(await evaluate(window, "window.__adminFixture.records.filter(r=>r.subject==='许宁 · 插画工作室').length"), 1, "续期不得篡改历史名称");
    await textButton(window, "完成");

    await evaluate(window, "window.__adminFixture.mode='load-error'"); await textButton(window, "刷新");
    await waitFor(window, "document.querySelector('.license-center-error')", "加载错误未回显"); await shot(window, "07-recoverable-error.png");
    await evaluate(window, "window.__adminFixture.mode='success'"); await textButton(window, "重新加载");
    await waitFor(window, "!document.querySelector('.license-center-error') && document.querySelector('.license-device-row')", "读取失败无法恢复");
    await evaluate(window, "window.__adminFixture.records=[]"); await textButton(window, "刷新");
    await waitFor(window, "document.querySelector('.license-center-empty strong')?.textContent==='还没有用户授权'", "空记录状态错误"); await shot(window, "08-first-authorization-empty.png");
    await evaluate(window, "window.__adminFixture.records=structuredClone(window.__adminFixture.initial)"); await textButton(window, "刷新");
    await waitFor(window, "document.querySelectorAll('.license-device-row').length===6", "恢复夹具失败");
    await evaluate(window, "window.__adminFixture.mode='load-pending'"); await textButton(window, "刷新");
    await waitFor(window, "document.querySelector('.license-center-empty')?.textContent.includes('正在读取')", "加载中应有明确反馈");
    await shot(window, "10-loading-records.png");
    await evaluate(window, "window.__adminFixture.mode='success';window.__adminFixture.resolvePendingLoad()");
    await waitFor(window, "document.querySelectorAll('.license-device-row').length===6", "加载完成后未恢复列表");
    window.setSize(560, 900);
    await shot(window, "09-small-screen.png");
    assert.equal(await evaluate(window, "document.documentElement.scrollWidth<=innerWidth && document.querySelector('.license-center').getBoundingClientRect().width<=innerWidth"), true, "小屏不得横向溢出");
    window.setSize(1400, 960);
    await evaluate(window, "(() => { const items=Array.from(document.querySelectorAll('.license-center button:not([disabled]),.license-center input,.license-center select,.license-center summary')).filter(node=>node.getClientRects().length); items.at(-1).focus(); items.at(-1).dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true})); window.__firstFocusable=items[0]; })()");
    assert.equal(await evaluate(window, "document.activeElement===window.__firstFocusable"), true, "模态焦点必须留在管理区");
    await textButton(window, "新增授权");
    await value(window, "[aria-label='授权用户名称']", "超时测试用户"); await value(window, "[aria-label='授权设备码']", "AAAABBBBCCCCDDDDEEEEFFFF33334444");
    await evaluate(window, "window.__adminFixture.shortTimeout=true;window.__adminFixture.mode='issue-timeout'");
    const issueBefore = await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-issue').length");
    await click(window, ".license-center-form button[type=submit]");
    await waitFor(window, "document.querySelector('.license-center-error')?.textContent.includes('操作结果尚未确认')", "签发超时应明确结果未知");
    assert.equal(await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-admin-issue').length"), issueBefore + 1, "超时不得自动重复签发");
    await evaluate(window, "window.__adminFixture.mode='success';window.__adminFixture.shortTimeout=false;document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));");
    await waitFor(window, "document.querySelector('.license-center--overview')", "表单ESC未回总览");
    await evaluate(window, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await waitFor(window, "window.__adminFixture.closed===1", "总览ESC未退出");

    await evaluate(window, "window.__adminFixture.showGate()");
    await waitFor(window, "document.querySelector('.license-lock-panel textarea')", "授权使用端未加载");
    const delivery = await evaluate(window, "window.__adminFixture.clipboard");
    await value(window, ".license-lock-panel textarea", delivery); await click(window, ".license-activate-button");
    await waitFor(window, "window.__adminFixture.activatePayload?.token?.startsWith('MORROW1.')", "整段说明未提取授权码");
    assert.equal(await evaluate(window, "window.__adminFixture.activatePayload.token.includes('使用方法')"), false);
    const countBeforeMultiple = await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-activate').length");
    await value(window, ".license-lock-panel textarea", "MORROW1.YQ.Yg MORROW1.Yw.ZA"); await click(window, ".license-activate-button");
    await waitFor(window, "document.querySelector('.license-message')?.textContent.includes('检测到多份')", "多份凭证不能擅自选一份");
    assert.equal(await evaluate(window, "window.__adminFixture.requests.filter(r=>r.endpoint==='license-activate').length"), countBeforeMultiple);
    await evaluate(window, "window.__adminFixture.records=[];window.__adminFixture.mode='load-error';window.__adminFixture.open()");
    await waitFor(window, "document.querySelector('.license-center-empty strong')?.textContent==='授权记录尚未读取'", "初次读取失败不能误称没有用户授权");
    await shot(window, "11-first-load-error.png");
    await click(window, "[aria-label='关闭授权管理']");
    console.log("license admin center Chromium flow passed: device aggregation/search/filter, latest/history, exact Beijing expiry, empty-device create, renewal, delivery copy/paste, offline scope, danger cancel, timeout/error/empty, keyboard and small viewport");
  } finally { window.destroy(); await server.close(); }
}
app.whenReady().then(run).then(() => app.quit()).catch((error) => { console.error(error.stack || error); app.exit(1); });
