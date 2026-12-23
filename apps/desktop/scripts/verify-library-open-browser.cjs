const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const dist = path.resolve(__dirname, "../dist");
const qa = path.resolve(__dirname, "../../../data/qa");
fs.mkdirSync(qa, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(qa, "library-open-"));
app.setPath("userData", sandbox);
const directory = path.join(sandbox, "示例.library");
const opened = [];
let picks = 0;
const startup = Promise.withResolvers();

// Only serve built assets and in-memory fixtures. No real Host or Library is mounted.
const server = http.createServer(async (req, res) => {
  const route = new URL(req.url, "http://localhost").pathname;
  if (!route.startsWith("/api/")) {
    const file = path.join(dist, route === "/" ? "index.html" : route);
    if (!file.startsWith(dist + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return res.writeHead(404).end();
    }
    const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
    res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
    return fs.createReadStream(file).pipe(res);
  }
  const send = (body, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (route === "/api/morrow/license-status") return send({ valid: true, reason: "active", expiresAt: new Date(Date.now() + 3600000) });
  if (route === "/api/morrow/library") {
    await startup.promise;
    return send({ error: "测试资源库暂时无法读取" }, 503);
  }
  if (route === "/api/morrow/libraries") {
    if (opened.length >= 2) return send({ error: "列表刷新失败" }, 503);
    return send({ active: directory, libraries: [{ name: "示例", directory, active: true, external: true }] });
  }
  if (route === "/api/morrow/library-pick-open") picks++;
  if (route === "/api/morrow/library-open" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    opened.push(JSON.parse(body).directory);
    if (opened.length === 1) return send({ error: "测试打开失败" }, 503);
    const date = new Date().toLocaleDateString("sv-SE");
    const planner = {
      posts: [{ id: "post", assetId: "asset", date, status: "pending", slot: "afternoon" }],
      assets: [{ id: "asset", text: opened.length === 2 ? "恢复的排期内容" : "重开的最新排期", images: [], contentType: "share" }],
      selectedId: "post", selectedDate: date, planningEndDate: date,
    };
    return send({ directory, sessionId: `test-session-${opened.length}`, revision: opened.length, state: { planner } });
  }
  return send({});
});

async function run() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const win = new BrowserWindow({ width: 1500, height: 980, show: false, webPreferences: { backgroundThrottling: false } });
  const js = (expression) => win.webContents.executeJavaScript(expression);
  async function wait(expression) {
    for (let i = 0; i < 160; i++) {
      if (await js(`Boolean(${expression})`)) return;
      await delay(50);
    }
    throw new Error(`等待超时 ${expression}\n${await js("document.body.innerText.slice(0,500)")}`);
  }
  const row = "document.querySelector('.library-manager-row-actions button:last-child')";
  const manager = "document.querySelector('.library-manager-dialog')";
  const openManager = "Array.from(document.querySelectorAll('.morrow-global-tools button')).find(b => b.innerText === '资源库')";
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    await wait("document.querySelector('.morrow-launch-actions button.publish')");
    await js("document.querySelector('.morrow-launch-actions button.publish').click()");
    startup.resolve();
    await wait(`${row} && !document.querySelector('.library-manager-section-head button')?.disabled`);
    const button = await js(`({ label: ${row}.innerText, disabled: ${row}.disabled })`);
    await js("document.querySelector('[aria-label=关闭资源库管理]').click()");
    await wait(`!${manager}`);
    const timeline = await js("!!document.querySelector('.planner-manager')");
    assert.deepEqual({ ...button, timeline }, { label: "打开", disabled: false, timeline: false }, "上次路径不应被视为已打开或显示空白排期");
    await wait("document.querySelector('.morrow-loading')?.innerText.includes('尚未打开资源库')");
    await js("document.querySelector('.morrow-loading button').click()");
    await wait(`${row} && !${row}.disabled`);
    await js(`${row}.click()`);
    await wait(`${manager}?.innerText.includes('测试打开失败') && !${row}.disabled`);
    assert.deepEqual(opened, [directory]);
    await js(`${row}.click()`);
    await wait(`!${manager} && document.querySelector('.planner-manager')?.innerText.includes('恢复的排期内容')`);
    await js(`${openManager}.click()`);
    await wait(`${manager}?.innerText.includes('列表刷新失败') && !${row}?.disabled`);
    assert.equal(await js(`${row}.innerText`), "重新打开");
    await js(`${row}.click()`);
    await wait(`!${manager} && document.querySelector('.planner-manager')?.innerText.includes('重开的最新排期')`);
    assert.deepEqual(opened, [directory, directory, directory]);
    assert.equal(picks, 0, "打开已列出的资源库不应触发文件选择器");
    console.log("Library open passed: unavailable startup, close, retry, direct open, restored post, failed list refresh, same-path reopen with updated post");
  } finally {
    startup.resolve();
    win.destroy();
    server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
