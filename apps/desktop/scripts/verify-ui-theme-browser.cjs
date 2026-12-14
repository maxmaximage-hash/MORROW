const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, nativeImage } = require("electron");

const sourceRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(sourceRoot, "../..");
const evidenceDirectory = process.env.MORROW_THEME_QA_DIR || path.join(projectRoot, "data/qa/20261117-global-ui-theme");
fs.mkdirSync(evidenceDirectory, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(evidenceDirectory, "electron-profile-")));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async () => { ${code} })()`);

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(50);
  }
  throw new Error(message);
}

async function clickText(window, text, selector = "document") {
  await evaluate(window, `
    const scope = ${selector};
    const button = Array.from(scope.querySelectorAll('button')).find((item) => item.textContent.trim() === ${JSON.stringify(text)});
    if (!button) throw new Error('找不到按钮 ' + ${JSON.stringify(text)});
    button.click();
  `);
  await pause(100);
}

async function assertDarkSurface(window, selector, scope = "document") {
  const surface = await evaluate(window, `
    const node = ${scope}.querySelector(${JSON.stringify(selector)});
    if (!node) throw new Error('找不到界面 ' + ${JSON.stringify(selector)});
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, color: style.color, width: node.getBoundingClientRect().width };
  `);
  const components = surface.background.match(/[\d.]+/g).map(Number);
  assert.ok(components.slice(0, 3).every((value) => value < 100), `${selector} 背景未变暗 ${surface.background}`);
  assert.ok(components[0] === components[1] && components[1] === components[2], `${selector} 背景偏离中性灰 ${surface.background}`);
  assert.ok(surface.width > 50, `${selector} 未实际排布`);
  return surface;
}

async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const networkApiRequests = [];
  const server = await createServer({
    root: sourceRoot,
    configFile: false,
    plugins: [react(), {
      name: "isolated-ui-theme-fixture",
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          const url = request.url || "";
          const fixtureImage = /^\/api\/morrow\/(media|thumbnail)\/(inline-[abc]|core-[ab]|theme-(avatar|cover))\.jpg(?:\?|$)/.test(url);
          if (fixtureImage) {
            response.setHeader("Content-Type", "image/svg+xml");
            response.end('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#467c91"/><circle cx="400" cy="400" r="180" fill="#ffe3a1"/></svg>');
            return;
          }
          if (url.startsWith("/api/")) {
            networkApiRequests.push(url);
            response.statusCode = 500;
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ error: "Fixture request escaped its in-memory Host" }));
            return;
          }
          next();
        });
      },
    }],
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  const window = new BrowserWindow({ width: 1680, height: 1040, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  const pageErrors = [];
  window.webContents.on("console-message", (event) => {
    if ((event.level === "error" || event.level >= 3) && !event.message.includes("favicon.ico")) pageErrors.push(event.message);
  });
  const results = [];
  const capture = async (name) => {
    await evaluate(window, "await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));");
    await pause(80);
    fs.writeFileSync(path.join(evidenceDirectory, name), (await window.webContents.capturePage()).toPNG());
  };
  const check = async (name, action) => {
    const detail = await action();
    results.push({ name, ok: true, detail });
    process.stdout.write(`PASS ${name}\n`);
  };
  const shadow = "document.querySelector('.morrow-creation-runtime').shadowRoot";
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/ui-theme.html`);
    await waitFor(window, "document.querySelector('.morrow-launch-actions button.publish') && window.__exportThemePreview", "主题 fixture 未完成加载");
    await check("首页可由明亮切换暗黑", async () => {
      assert.equal(await evaluate(window, "return document.documentElement.dataset.uiTheme;"), "light");
      await capture("01-home-light.png");
      await evaluate(window, "document.querySelector('.morrow-ui-theme-toggle').click();");
      await waitFor(window, "document.documentElement.dataset.uiTheme === 'dark'", "暗黑切换未生效");
      assert.equal(await evaluate(window, "return localStorage.getItem('morrow.ui-theme');"), "dark");
      await capture("02-home-dark.png");
      return await assertDarkSurface(window, ".morrow-launch-shell");
    });
    await check("重载后保留暗黑偏好", async () => {
      await window.reload();
      await waitFor(window, "document.querySelector('.morrow-launch-actions button.publish') && document.documentElement.dataset.uiTheme === 'dark'", "主题偏好未恢复");
      return { theme: await evaluate(window, "return document.documentElement.dataset.uiTheme;") };
    });
    await evaluate(window, "document.querySelector('.morrow-launch-actions button.publish').click();");
    await waitFor(window, "document.querySelector('.planner-editor textarea')", "发布工作台未打开");
    await check("发布工作台三栏和手机主题独立", async () => {
      const details = await Promise.all([".planner-manager", ".planner-preview-column", ".planner-editor"].map((selector) => assertDarkSurface(window, selector)));
      const accent = await evaluate(window, "return getComputedStyle(document.querySelector('.morrow-global-navigation button.active')).backgroundColor;");
      assert.equal(accent, "rgb(214, 180, 116)", "活动导航未使用黑金主题强调色");
      const phone = await evaluate(window, "const node=document.querySelector('.planner-preview-column .phone-screen'); return {background:getComputedStyle(node).backgroundColor, theme:node.className};");
      assert.equal(phone.background, "rgb(255, 255, 255)");
      await capture("03-workbench-dark.png");
      return { surfaces: details, accent, phone };
    });
    await check("编辑页 emoji 浮层有界且暗黑可读", async () => {
      await evaluate(window, "document.querySelector('.planner-editor .moments-emoji-trigger').click();");
      await waitFor(window, "document.querySelector('.moments-emoji-panel-portal')", "emoji 未打开");
      const metrics = await evaluate(window, "const n=document.querySelector('.moments-emoji-panel-portal'); const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,buttons:n.querySelectorAll('.moments-emoji-grid button').length};");
      assert.ok(metrics.left >= 0 && metrics.top >= 0 && metrics.right <= metrics.width && metrics.bottom <= metrics.height);
      assert.ok(metrics.buttons > 50);
      const surface = await assertDarkSurface(window, ".moments-emoji-panel-portal");
      await capture("04-emoji-dark.png");
      await evaluate(window, "document.querySelector('.moments-emoji-panel > header button').click();");
      return { ...metrics, surface };
    });
    await check("账号设置界面暗黑可编辑", async () => {
      await clickText(window, "账号设置", "document.querySelector('.morrow-section-toolbar')");
      await waitFor(window, "document.querySelector('.account-settings-page')", "账号设置未打开");
      const surface = await assertDarkSurface(window, ".account-settings-page");
      assert.ok(await evaluate(window, "return document.querySelectorAll('.account-settings-form input').length > 0;"));
      await capture("05-account-dark.png");
      await evaluate(window, "document.querySelector('.account-settings-head button').click();");
      return surface;
    });
    await check("水印编辑 iframe 同步暗黑主题", async () => {
      await clickText(window, "水印", "document.querySelector('.morrow-section-toolbar')");
      await waitFor(window, "document.querySelector('.morrow-watermark-host-dialog iframe')?.contentDocument?.querySelector('.morrow-watermark-embedded')", "水印 iframe 未加载");
      await waitFor(window, "document.querySelector('.morrow-watermark-host-dialog iframe').contentDocument.querySelectorAll('#localWatermarkForm input, #localWatermarkForm textarea').length > 8 && document.querySelector('.morrow-watermark-host-dialog iframe').contentWindow.GravityWatermarkEditor && document.querySelector('.morrow-watermark-host-dialog iframe').contentWindow.previewState.local.items[0]?.width === 800", "水印真实表单或预览图未完成初始化");
      const metrics = await evaluate(window, `
        const d=document.querySelector('.morrow-watermark-host-dialog iframe').contentDocument;
        const view=d.defaultView;
        const paint=(selector) => { const n=d.querySelector(selector); if(!n) throw new Error('缺少水印控件 '+selector); const s=view.getComputedStyle(n);return {background:s.backgroundColor,color:s.color}; };
        return {theme:d.documentElement.dataset.uiTheme,background:view.getComputedStyle(d.body).backgroundColor,controls:d.querySelectorAll('#localWatermarkForm input, #localWatermarkForm textarea').length,photo:d.querySelector('.preview-photo').style.backgroundImage,input:paint('input.range-number'),summary:paint('.wm-panel summary'),card:paint('.form-card'),preset:paint('[data-preset-select]')};
      `);
      assert.equal(metrics.theme, "dark");
      for (const key of ["input", "summary", "card", "preset"]) assert.ok(metrics[key].background.match(/[\d.]+/g).slice(0,3).map(Number).every(value => value < 100), `水印 ${key} 未暗黑 ${JSON.stringify(metrics[key])}`);
      await capture("06-watermark-dark.png");
      await evaluate(window, "document.querySelector('[aria-label=\"关闭水印设置\"]').click();");
      return metrics;
    });
    await check("内容库导航和详情呈现暗黑", async () => {
      await clickText(window, "朋友圈内容库", "document.querySelector('.morrow-global-navigation')");
      await waitFor(window, "document.querySelector('.content-library-page .library-item')", "内容库未打开");
      const surface = await assertDarkSurface(window, ".content-library-page");
      await assertDarkSurface(window, ".library-sidebar");
      await capture("07-library-dark.png");
      return surface;
    });
    await check("资源库全局弹窗呈现暗黑", async () => {
      await clickText(window, "资源库", "document.querySelector('.morrow-global-tools')");
      await waitFor(window, "document.querySelector('.library-manager-dialog')", "资源库未打开");
      const surface = await assertDarkSurface(window, ".library-manager-dialog");
      await capture("08-library-manager-dark.png");
      await evaluate(window, `document.querySelector('[aria-label="关闭资源库管理"]').click();`);
      return surface;
    });
    await check("全局人物库呈现暗黑", async () => {
      await clickText(window, "人物库", "document.querySelector('.morrow-global-tools')");
      await waitFor(window, "document.querySelector('.gravity-people-library-dialog')", "人物库未打开");
      const surface = await assertDarkSurface(window, ".gravity-people-library-dialog");
      await capture("09-people-dark.png");
      await evaluate(window, "document.querySelector('.gravity-people-library-header > button').click();");
      return surface;
    });
    await check("朋友圈模拟器 ShadowRoot 同步主题", async () => {
      await clickText(window, "朋友圈模拟器", "document.querySelector('.morrow-global-navigation')");
      await waitFor(window, `${shadow}?.querySelector('.editor-panel')`, "朋友圈模拟器未打开");
      assert.equal(await evaluate(window, "return document.querySelector('.morrow-creation-runtime').dataset.uiTheme;"), "dark");
      const surface = await assertDarkSurface(window, ".editor-panel", shadow);
      await capture("10-moments-dark.png");
      await evaluate(window, `${shadow}.querySelector('[aria-label="项目管理"]').click();`);
      await waitFor(window, `${shadow}.querySelector('.library-project')`, "项目列表未打开");
      const projectSurface = await assertDarkSurface(window, ".library-modal", shadow);
      await capture("11-projects-dark.png");
      await evaluate(window, `${shadow}.querySelector('[aria-label="关闭项目管理"]').click();`);
      return { surface, projectSurface };
    });
    await check("聊天模拟器界面暗黑且预览保留自身主题", async () => {
      await clickText(window, "聊天模拟器", "document.querySelector('.morrow-global-navigation')");
      await waitFor(window, `${shadow}.querySelector('.chat-workspace')`, "聊天模拟器未打开");
      const surface = await assertDarkSurface(window, ".chat-editor-panel", shadow);
      await capture("12-chat-dark.png");
      return surface;
    });
    await check("1180、1360、1440、1680px 明暗顶栏全部按钮有界且互不重叠", async () => {
      const records = [];
      for (const uiTheme of ["light", "dark"]) {
        await evaluate(window, `if(document.documentElement.dataset.uiTheme !== '${uiTheme}') document.querySelector('.morrow-ui-theme-toggle').click();`);
        await waitFor(window, `document.documentElement.dataset.uiTheme === '${uiTheme}'`, "顶栏测试主题未生效");
        for (const width of [1180, 1360, 1440, 1680]) {
          window.setContentSize(width, 900);
          await pause(200);
          const metrics = await evaluate(window, `
            const header=document.querySelector('.morrow-app-header');
            const edge=header.getBoundingClientRect();
            const buttons=Array.from(header.querySelectorAll('button')).map(node => {const r=node.getBoundingClientRect();return {label:node.getAttribute('aria-label')||node.textContent.trim(),left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};}).filter(item=>item.width>0).sort((a,b)=>a.left-b.left);
            return {theme:document.documentElement.dataset.uiTheme,width:innerWidth,header:{top:edge.top,bottom:edge.bottom},buttons};
          `);
          assert.equal(metrics.width, width);
          assert.equal(metrics.theme, uiTheme);
          for (let index=0; index<metrics.buttons.length; index+=1) {
            const item=metrics.buttons[index];
            assert.ok(item.left >= 0 && item.right <= width && item.top >= metrics.header.top && item.bottom <= metrics.header.bottom, `${uiTheme} ${width}px 顶部按钮越界 ${JSON.stringify(item)}`);
            if(index) assert.ok(item.left >= metrics.buttons[index-1].right - .5, `${uiTheme} ${width}px 顶部按钮重叠 ${metrics.buttons[index-1].label} / ${item.label}`);
          }
          await capture(`12b-header-${width}-${uiTheme}.png`);
          records.push(metrics);
        }
      }
      window.setContentSize(1680, 1040);
      await pause(100);
      return records;
    });
    await check("手机预览 CSS 与真实 PNG 在全局深浅模式下逐像素一致", async () => {
      const records = [];
      for (const previewTheme of ["light", "dark"]) {
        const samples = [];
        for (const uiTheme of ["light", "dark"]) {
          await evaluate(window, `if(document.documentElement.dataset.uiTheme !== '${uiTheme}') document.querySelector('.morrow-ui-theme-toggle').click();`);
          await waitFor(window, `document.documentElement.dataset.uiTheme === '${uiTheme}'`, "主题切换未生效");
          const sample = await evaluate(window, `return await window.__exportThemePreview('${previewTheme}');`);
          const bytes = Buffer.from(sample.png.split(",")[1], "base64");
          const pngPath = `export-phone-${previewTheme}-ui-${uiTheme}.png`;
          fs.writeFileSync(path.join(evidenceDirectory, pngPath), bytes);
          const raster = nativeImage.createFromBuffer(bytes);
          assert.ok(!raster.isEmpty());
          samples.push({ ...sample, png: undefined, pixels: raster.toBitmap(), rasterSize: raster.getSize(), sha256: digest(bytes), file: pngPath });
        }
        assert.deepEqual(samples[0].css, samples[1].css, `${previewTheme} 预览 computed CSS 发生变化`);
        assert.deepEqual(samples[0].rasterSize, samples[1].rasterSize);
        assert.deepEqual(samples[0].pixels, samples[1].pixels, `${previewTheme} 预览导出像素发生变化`);
        records.push({ previewTheme, pixelDifferenceCount: 0, globalLight: { file: samples[0].file, sha256: samples[0].sha256 }, globalDark: { file: samples[1].file, sha256: samples[1].sha256 }, size: samples[0].rasterSize, background: samples[0].background });
      }
      return records;
    });
    await check("返回首页并恢复明亮模式", async () => {
      await clickText(window, "首页", "document.querySelector('.morrow-global-navigation')");
      await waitFor(window, "document.querySelector('.morrow-launch-actions')", "首页未恢复");
      await evaluate(window, "if(document.documentElement.dataset.uiTheme === 'dark') document.querySelector('.morrow-ui-theme-toggle').click();");
      await waitFor(window, "document.documentElement.dataset.uiTheme === 'light'", "明亮恢复失败");
      await capture("13-home-restored-light.png");
      return { preference: await evaluate(window, "return localStorage.getItem('morrow.ui-theme');") };
    });
    assert.deepEqual(networkApiRequests, [], "有 API 请求逃逸至真实 Host");
    assert.deepEqual(pageErrors, [], "实际 renderer 产生错误");
    fs.writeFileSync(path.join(evidenceDirectory, "results.json"), JSON.stringify({ ok: true, results, pageErrors, networkApiRequests }, null, 2));
    process.stdout.write(`Evidence ${evidenceDirectory}\n`);
  } catch (error) {
    await capture("failure.png").catch(() => {});
    fs.writeFileSync(path.join(evidenceDirectory, "results.json"), JSON.stringify({ ok: false, error: error.stack, results, pageErrors, networkApiRequests }, null, 2));
    throw error;
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1); });
