const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const sharp = require("sharp");

const sourceRoot = path.resolve(__dirname, "..");
const evidenceRoot = process.env.MORROW_DELIVERY_QA_DIR || path.resolve(sourceRoot, "../../data/qa/20261122-delivery");
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, "e2e-"));
const dataRoot = path.join(sandbox, "data");
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
app.setPath("userData", path.join(sandbox, "electron-profile"));
app.on("window-all-closed", () => {});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");
const evidence = { sandbox, results: [], operations: [], captures: [], consoleErrors: [] };
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async()=>{const scope=document.querySelector('.morrow-creation-runtime')?.shadowRoot||document;${code}})()`);

async function waitFor(window, expression, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(100);
  }
  await capture(window, "failure-window.png");
  evidence.failureUi = await evaluate(window, "return scope.querySelector('.creation-app')?.innerText||Array.from(scope.children).filter(n=>n.tagName!=='STYLE').map(n=>n.innerText||'').join('\\n').slice(-16000);");
  throw new Error(message);
}
async function click(window, selector, button = "left") {
  const point = await evaluate(window, `const n=scope.querySelector(${JSON.stringify(selector)})||document.querySelector(${JSON.stringify(selector)});if(!n)throw new Error('Missing '+${JSON.stringify(selector)});n.scrollIntoView({block:'center',inline:'nearest'});const r=n.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),disabled:Boolean(n.disabled)};`);
  assert.equal(point.disabled, false, `${selector} is disabled`);
  window.webContents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
  window.webContents.sendInputEvent({ type: "mouseDown", button, clickCount: 1, x: point.x, y: point.y });
  await pause(30);
  window.webContents.sendInputEvent({ type: "mouseUp", button, clickCount: 1, x: point.x, y: point.y });
  await pause(100);
}
async function confirmDeliveryTemplates(window) {
  await waitFor(window, "scope.querySelector('[data-testid=delivery-options]')", "Delivery template options did not open");
  const templateState = await evaluate(window, "const options=Array.from(scope.querySelectorAll('[data-testid=delivery-option]'));const person=options.find(n=>n.innerText.includes('5-人物原图'));return {exists:Boolean(person),checked:person?.querySelector('input')?.checked,firstGroup:options.some(n=>n.innerText.includes('6-第一组'))};");
  assert.deepEqual(templateState, { exists: true, checked: true, firstGroup: true }, "Person-original template and updated group numbering must appear in the real picker");
  const geometry = await evaluate(window, `const dialog=scope.querySelector('[data-testid=delivery-options]');const options=dialog?.querySelector('.delivery-template-options');const footer=dialog?.querySelector('footer');const d=dialog?.getBoundingClientRect();const f=footer?.getBoundingClientRect();return {viewportHeight:window.innerHeight,dialogBottom:d?.bottom,footerBottom:f?.bottom,optionsClientHeight:options?.clientHeight,optionsScrollHeight:options?.scrollHeight};`);
  assert.ok(geometry.dialogBottom <= geometry.viewportHeight + 1, `Delivery picker exceeds viewport: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.footerBottom <= geometry.viewportHeight + 1, `Delivery picker footer is clipped: ${JSON.stringify(geometry)}`);
  const confirmVisible = await evaluate(window, "const button=scope.querySelector('[data-testid=delivery-options-confirm]');const r=button.getBoundingClientRect();const hit=scope.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return button===hit||button.contains(hit);");
  assert.equal(confirmVisible, true, "Delivery template confirmation is covered by another dialog");
  await click(window, "[data-testid=delivery-options-confirm]");
}
async function cancelDeliveryTemplates(window) {
  await waitFor(window, "scope.querySelector('[data-testid=delivery-options]')", "Delivery template options did not open");
  await click(window, "[data-testid=delivery-options-cancel]");
}
async function capture(window, name) {
  fs.writeFileSync(path.join(sandbox, name), (await window.webContents.capturePage()).toPNG());
}
async function projectUiState(window) {
  return evaluate(window, `return {text:scope.querySelector('.moments-content-editor textarea')?.value,images:Array.from(scope.querySelectorAll('.moments-content-image-tile img'),n=>n.getAttribute('src')),mode:scope.querySelector('.detail-screen')?'detail':'timeline',rows:Array.from(scope.querySelectorAll('.post-row'),n=>n.innerText)};`);
}
async function tree(directory) {
  const result = {};
  for (const item of await fsp.readdir(directory, { withFileTypes: true })) {
    result[item.name] = item.isDirectory() ? await tree(path.join(directory, item.name)) : (await fsp.stat(path.join(directory, item.name))).size;
  }
  return result;
}
async function waitUntil(predicate, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await pause(50); }
  throw new Error(message);
}

async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const { createIsolatedLicenseService } = await import("./lib/isolated-license.mjs");
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));
  const host = await import("../src/host/morrow-host.mjs");
  const creationHost = await import("../src/modules/creation-studio/host/creation-host.mjs");
  const mainMiddleware = host.createMorrowApiMiddleware({ licenseService });
  const creationMiddleware = creationHost.createCreationApiMiddleware();
  const escaped = [];
  const server = await createServer({ root: sourceRoot, configFile: false, logLevel: "error", plugins: [react(), {
    name: "delivery-real-isolated-host",
    configureServer(vite) {
      vite.middlewares.use((request, response, next) => {
        if (!String(request.url).startsWith("/api/")) return next();
        Promise.resolve(mainMiddleware(request, response, () => creationMiddleware(request, response, () => {
          escaped.push(request.url); response.statusCode = 404; response.end(JSON.stringify({ error: `Unhandled isolated request ${request.url}` }));
        }))).catch((error) => { response.statusCode = 500; response.end(JSON.stringify({ error: error.message })); });
      });
    },
  }], server: { host: "127.0.0.1", port: 4187, strictPort: true } });
  await server.listen();
  const baseUrl = "http://127.0.0.1:4187/";
  const request = async (endpoint, body) => {
    const response = await fetch(`${baseUrl}api/morrow/${endpoint}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json();
    assert.ok(response.ok, `${endpoint}: ${JSON.stringify(value)}`);
    return value;
  };
  let window;
  const choices = [];
  const originalDialog = dialog.showOpenDialog;
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const check = async (name, fn) => { const detail = await fn(); evidence.results.push({ name, ok: true, detail }); process.stdout.write(`PASS ${name}\n`); };
  try {
    const library = await request("library-create", { name: "交付输出隔离验收" });
    evidence.library = library.directory;
    assert.ok(path.resolve(library.directory).startsWith(`${path.resolve(dataRoot)}${path.sep}`));
    const inputDirectory = path.join(sandbox, "source-originals");
    const destination = path.join(sandbox, "deliveries");
    await fsp.mkdir(inputDirectory); await fsp.mkdir(destination);
    const sources = [];
    for (let index = 0; index < 12; index++) {
      const extension = index % 2 ? ".png" : ".jpg";
      const width = index === 0 ? 4284 : 1000 + index * 40;
      const height = index === 0 ? 5712 : 800 + index * 50;
      const hue = Math.round(index * 360 / 12);
      const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${hue},70%,55%)"/><rect x="0" y="0" width="${width}" height="${height * .06}" fill="white"/><rect x="0" y="${height * .94}" width="${width}" height="${height * .06}" fill="black"/><text x="${width * .1}" y="${height * .36}" font-size="${width * .18}" font-weight="bold" fill="white">SOURCE ${index + 1}</text><path d="M0 ${height * .5}H${width}" stroke="black" stroke-width="${height * .02}"/></svg>`);
      let image = sharp(svg).withMetadata({ density: 300 });
      const bytes = await (extension === ".png" ? image.png() : image.jpeg({ quality: 96 })).toBuffer();
      const filePath = path.join(inputDirectory, `source-${String(index + 1).padStart(2, "0")}${extension}`);
      await fsp.writeFile(filePath, bytes);
      const color = [...await sharp(bytes).extract({ left: Math.round(width * .75), top: Math.round(height * .75), width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
      sources.push({ filePath, extension, width, height, sha256: sha(bytes), size: bytes.length, color });
    }
    const images = [];
    for (let start = 0; start < sources.length; start += 9) {
      const imported = await request("creation/import-project-images", { filePaths: sources.slice(start, start + 9).map((source) => source.filePath) });
      images.push(...imported.images);
    }
    assert.equal(images.length, sources.length);
    const selected = (index) => ({ ...images[index], id: `delivery-${index}` });
    const post = (id, date, order, imageIndices, extra = {}) => ({ id, datetime: date, manualOrder: order, text: `验收 ${id}：排版次序与原图逐字节一致`, images: imageIndices.map(selected), location: "杭州", visibility: "公开", layoutMode: "standard", likes: [], comments: [], ...extra });
    const project = {
      schemaVersion: 8, projectId: "delivery-e2e-project", projectName: "交付验收客户", createdAt: new Date().toISOString(), theme: "light",
      profile: { nickname: "交付验收客户", avatar: images[0].src, cover: images[1].src, signature: "原图零压缩交付" },
      posts: [post("series-two", "2026-11-20", 0, [4], { layoutMode: "single-series", text: "" }), post("series-one", "2026-11-20", 1, [3], { layoutMode: "single-series", text: "" }), post("nine", "2026-11-10", 2, [11, 10, 9, 8, 7, 6, 5, 4, 3]), post("first", "2026-11-01", 3, [2, 0, 1])],
    };
    const expectedGroups = [{ name: "第一组", folder: "6-第一组", indices: [2, 0, 1], previewCount: 1 }, { name: "第二组", folder: "7-第二组", indices: [11, 10, 9, 8, 7, 6, 5, 4, 3], previewCount: 1 }, { name: "第三组", folder: "8-第三组", indices: [3, 4], previewCount: 2 }];
    const saved = await request("creation/save-project", { project });
    evidence.projectFilePath = saved.filePath;
    await request("creation/save-project", { project: { ...project, projectId: "pin-comparison-project", projectName: "置顶对照项目", posts: [] } });
    await request("creation/project-reorder", { projectId: "pin-comparison-project", beforeProjectId: project.projectId });
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1);
      assert.ok(options.properties.includes("openDirectory") || options.properties.includes("openFile"), `Unexpected picker ${JSON.stringify(options)}`);
      assert.ok(choices.length, "No explicit test directory choice available");
      return choices.shift();
    };
    ipcMain.handle = (channel, handler) => originalHandle(channel, async (...args) => {
      if (channel !== "creation:desktop-invoke") return handler(...args);
      const [, operation, payload] = args;
      const record = { operation, startedAt: Date.now(), ...(payload?.name ? { name: payload.name } : {}) };
      evidence.operations.push(record);
      if (operation === "deliveryBegin") record.projectImages = payload.project?.posts?.map((post) => ({ id: post.id, images: post.images.map(({ id, src, thumbSrc, thumbVersion, hash }) => ({ id, src, thumbSrc, thumbVersion, hash })) }));
      if (operation.startsWith("delivery") || operation === "pickPostImages") process.stdout.write(`START ${operation}\n`);
      if (operation === "capturePreviewPixels") record.capture = await evaluate(window, `const token=${JSON.stringify(payload.captureNodeId)};const node=Array.from(scope.querySelectorAll('[data-morrow-capture-node]')).find(n=>n.dataset.morrowCaptureNode===token);const base=node?.getBoundingClientRect();return {kind:node?.querySelector('.publish-screen')?'publish':'timeline',imageSources:Array.from(node?.querySelectorAll('img')||[],i=>i.currentSrc),samples:Array.from(node?.querySelectorAll('.image-grid-publish img')||[],i=>{const r=i.getBoundingClientRect();return {src:i.currentSrc,x:(r.left+r.width*.75-base.left)/base.width*${payload.targetWidth},y:(r.top+r.height*.75-base.top)/base.height*${payload.targetHeight}}}),text:node?.innerText?.slice(0,150)};`);
      try {
        const result = await handler(...args);
        if (operation.startsWith("delivery")) record.result = result;
        if (operation === 'deliveryBegin' && result?.sessionId && result.groupCount === 1) setTimeout(async () => {
          if (!window || window.isDestroyed()) return;
          record.uiDuringCapture = await evaluate(window, "return {images:Array.from(scope.querySelectorAll('.image-grid-publish img'),i=>({src:i.currentSrc,attribute:i.getAttribute('src'),state:i.closest('.morrow-deferred-image')?.dataset.morrowImageState,complete:i.complete,width:i.naturalWidth,height:i.naturalHeight,rect:i.getBoundingClientRect().toJSON()})),fonts:document.fonts.status,progress:scope.querySelector('[data-testid=delivery-progress]')?.innerText};").catch((error) => ({ message: error.message }));
        }, 1000);
        if (operation === "capturePreviewPixels") {
          record.size = { width: result.width, height: result.height };
          for (const sample of record.capture.samples) {
            const sourceIndex = images.findIndex((image) => sample.src.includes(image.hash));
            assert.ok(sourceIndex >= 0, `Unexpected screenshot photo ${sample.src}`);
            const pixels = [...await sharp(Buffer.from(result.jpegDataUrl.split(",")[1], "base64")).extract({ left: Math.floor(sample.x), top: Math.floor(sample.y), width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
            sample.sourceIndex = sourceIndex; sample.expectedColor = sources[sourceIndex].color; sample.actualColor = pixels;
            assert.ok(pixels.every((color, channel) => Math.abs(color - sources[sourceIndex].color[channel]) < 12), `Preview photo ${sourceIndex + 1} pixels differ: ${pixels} vs ${sources[sourceIndex].color}`);
          }
          evidence.captures.push(record);
        }
        record.completedAt = Date.now();
        if (operation.startsWith("delivery") || operation === "pickPostImages") process.stdout.write(`END ${operation} ${JSON.stringify(operation === "pickPostImages" ? { imageCount: result.length } : result)}\n`);
        return result;
      } catch (error) { record.error = error.message; throw error; }
    });
    window = new BrowserWindow({ width: 1680, height: 1040, show: false, webPreferences: { preload: path.join(sourceRoot, "electron/preload.cjs"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    window.webContents.on("console-message", (event) => { if ((event.level === "error" || event.level >= 3) && !event.message.includes("favicon.ico")) evidence.consoleErrors.push(event.message); });
    require("../electron/creation-desktop.cjs").registerCreationDesktopBridge({ baseUrl, getMainWindow: () => window, creationHost, requireValidLicense: () => host.requireValidMorrowLicense(licenseService) });
    await window.loadURL(`${baseUrl}scripts/fixtures/moments-delivery.html`);
    await waitFor(window, "scope.querySelector('[aria-label=项目管理]')", "Simulator did not initialize");
    await click(window, "[aria-label=项目管理]");
    await waitFor(window, "scope.querySelector('.library-project-actions button')", "Saved project not listed");
    await check("Project context menu pins to top, persists after reopening, and unpins without losing order", async () => {
      const target = '[data-project-id="delivery-e2e-project"]';
      const menuItem = '.project-context-menu[role="menu"] button[role="menuitem"]';
      assert.equal(await evaluate(window, "return scope.querySelector('.library-project')?.dataset.projectId;"), "pin-comparison-project");
      await click(window, target, "right");
      await waitFor(window, "scope.querySelector('.project-context-menu [role=menuitem]')?.textContent.includes('置顶')", "Right-click pin action did not appear");
      await click(window, menuItem);
      await waitFor(window, "scope.querySelector('.project-group-pinned .library-project')?.dataset.projectId==='delivery-e2e-project'", "Pinned project did not move above categories");
      assert.equal(await evaluate(window, "return scope.querySelector('.library-project')?.dataset.projectId;"), "delivery-e2e-project");
      await capture(window, "00-project-pinned.png");
      await click(window, "[aria-label=关闭项目管理]");
      await click(window, "[aria-label=项目管理]");
      await waitFor(window, "scope.querySelector('.project-group-pinned .library-project')?.dataset.projectId==='delivery-e2e-project'", "Pin was lost after reopening project management");
      await click(window, target, "right");
      await waitFor(window, "scope.querySelector('.project-context-menu [role=menuitem]')?.textContent.includes('取消置顶')", "Unpin action did not appear");
      await click(window, menuItem);
      await waitFor(window, "!scope.querySelector('.project-group-pinned') && scope.querySelector('.library-project')?.dataset.projectId==='pin-comparison-project'", "Unpin failed to restore original project order");
      return { realContextMenu: true, topOfAllProjects: true, persistsAfterReopen: true, originalOrderRestored: true };
    });
    await click(window, '[data-project-id="delivery-e2e-project"] .library-project-actions button');
    await waitFor(window, "scope.querySelectorAll('.post-row').length===4", "Managed project did not load all posts");
    await waitFor(window, "scope.querySelector('[data-testid=delivery-export]')", "Delivery output action missing");
    await pause(600);
    const savedBefore = sha(await fsp.readFile(saved.filePath));
    const uiBefore = await projectUiState(window);
    await capture(window, "01-before-delivery.png");
    await check("Directory picker cancellation leaves project and filesystem unchanged", async () => {
      await click(window, "[data-testid=delivery-export]");
      await cancelDeliveryTemplates(window);
      await waitFor(window, "!scope.querySelector('[data-testid=delivery-export]').disabled", "Canceled delivery remains busy");
      assert.equal(choices.length, 0, "Delivery button did not invoke directory picker");
      assert.deepEqual(await fsp.readdir(destination), []);
      assert.deepEqual(await projectUiState(window), uiBefore);
      return { noFiles: true, uiRestored: true };
    });
    await check("Actual UI delivery exports original copies, all publish previews and full homepage", async () => {
      choices.push({ canceled: false, filePaths: [destination] });
      await click(window, "[data-testid=delivery-export]");
      await confirmDeliveryTemplates(window);
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')||document.querySelector('[data-testid=delivery-result]')", "Delivery did not complete", 180000);
      const state = await evaluate(window, "const n=scope.querySelector('[data-testid=delivery-result]')||document.querySelector('[data-testid=delivery-result]');return {status:n.dataset.status,text:n.innerText};");
      assert.equal(state.status, "success", state.text);
      await capture(window, "02-delivery-success.png");
      const finish = evidence.operations.findLast((record) => record.operation === "deliveryFinish" && record.result?.directory);
      assert.ok(finish, JSON.stringify(evidence.operations.slice(-4)));
      const output = finish.result.directory;
      evidence.outputDirectory = output;
      assert.ok(path.resolve(output).startsWith(`${destination}${path.sep}`));
      assert.equal(finish.result.verified, true);
      for (const name of ["2-人像精修汇总", "3-环境图汇总", "5-人物原图"]) assert.deepEqual(await fsp.readdir(path.join(output, name)), []);
      assert.deepEqual(new Set(await fsp.readdir(path.join(output, "4-头像背景图"))), new Set(["背景图.png", "头像.jpg"]));
      assert.equal(sha(await fsp.readFile(path.join(output, "4-头像背景图", "头像.jpg"))), sources[0].sha256);
      assert.equal(sha(await fsp.readFile(path.join(output, "4-头像背景图", "背景图.png"))), sources[1].sha256);
      const copies = [];
      for (const group of expectedGroups) {
        const names = await fsp.readdir(path.join(output, group.folder));
        assert.equal(names.length, group.indices.length + group.previewCount);
        assert.equal(names.filter((name) => /^\d+-第.+\.jpg$/i.test(name)).length, group.previewCount);
        for (const [index, sourceIndex] of group.indices.entries()) {
          const source = sources[sourceIndex];
          const name = `${group.name}${index + 1}${source.extension}`;
          assert.ok(names.includes(name), `Missing ${name}`);
          const bytes = await fsp.readFile(path.join(output, group.folder, name));
          assert.equal(sha(bytes), source.sha256, `${name} differs from source`);
          const metadata = await sharp(bytes).metadata();
          assert.equal(metadata.width, source.width); assert.equal(metadata.height, source.height);
          copies.push({ name, size: bytes.length, sha256: sha(bytes), width: metadata.width, height: metadata.height });
        }
      }
      const previewDirectory = path.join(output, "1-发布排版");
      const previewNames = await fsp.readdir(previewDirectory);
      assert.equal(previewNames.length, 5, "Four actual post previews plus one full homepage required");
      const previews = [];
      for (const name of previewNames) {
        const bytes = await fsp.readFile(path.join(previewDirectory, name));
        const metadata = await sharp(bytes).metadata();
        assert.equal(metadata.width, 1290, `${name} lost original preview export density`);
        assert.ok(metadata.height >= 2700, `${name} was cropped`);
        const stats = await sharp(bytes).stats();
        assert.ok(stats.entropy > .3 && stats.channels.some((channel) => channel.stdev > 20), `${name} is blank`);
        previews.push({ name, width: metadata.width, height: metadata.height, size: bytes.length, entropy: stats.entropy, sha256: sha(bytes) });
      }
      const long = previews.find((item) => /长图/.test(item.name));
      assert.ok(long?.height > 2796, "Homepage full content did not extend beyond one screen");
      assert.equal(evidence.operations.filter((item) => item.operation === "deliveryAppend").length, 5);
      assert.ok(evidence.captures.length >= 5, "Real Electron capture bridge was not used");
      assert.equal(evidence.captures.reduce((count, item) => count + item.capture.samples.length, 0), 14, "Every publish-photo tile must pass a real exported pixel check");
      assert.deepEqual(await projectUiState(window), uiBefore, "Delivery altered active draft or preview mode");
      assert.equal(sha(await fsp.readFile(saved.filePath)), savedBefore, "Delivery rewrote the project");
      for (const source of sources) assert.equal(sha(await fsp.readFile(source.filePath)), source.sha256, "Original input file changed");
      evidence.copies = copies; evidence.previews = previews; evidence.outputTree = await tree(output);
      return { output, groups: 3, originalFiles: copies.length, previewFiles: previews.length, captureCalls: evidence.captures.length, originalsUnchanged: true, uiRestored: true };
    });
    await click(window, "[aria-label=关闭交付输出结果]");
    await check("Cancel during a real delivery removes only its temporary output", async () => {
      const beforeDirectories = await fsp.readdir(destination);
      const previousBegins = evidence.operations.filter((item) => item.operation === "deliveryBegin").length;
      const previousAborts = evidence.operations.filter((item) => item.operation === "deliveryAbort").length;
      choices.push({ canceled: false, filePaths: [destination] });
      await click(window, "[data-testid=delivery-export]");
      await confirmDeliveryTemplates(window);
      await waitUntil(() => evidence.operations.filter((item) => item.operation === "deliveryBegin").length > previousBegins && evidence.operations.findLast((item) => item.operation === "deliveryBegin")?.result?.sessionId, "Cancellation test did not begin a real transaction");
      await click(window, "[data-testid=delivery-cancel]");
      await waitFor(window, "!scope.querySelector('[data-testid=delivery-export]').disabled", "Canceled export remained busy", 45000);
      await waitUntil(() => evidence.operations.filter((item) => item.operation === "deliveryAbort" && item.result?.canceled).length > previousAborts, "Canceled transaction did not reach real cleanup");
      assert.deepEqual(await fsp.readdir(destination), beforeDirectories, "Cancellation left an incomplete delivery");
      assert.deepEqual(await projectUiState(window), uiBefore, "Cancellation changed the active editor");
      await capture(window, "03-canceled-delivery.png");
      return { stagingRemoved: true, existingDeliveryPreserved: true, editorRestored: true };
    });
    await check("Repeated output creates a separate delivery without overwriting the first", async () => {
      choices.push({ canceled: false, filePaths: [destination] });
      await click(window, "[data-testid=delivery-export]");
      await confirmDeliveryTemplates(window);
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')", "Repeated delivery failed", 180000);
      const resultStatus = await evaluate(window, "return scope.querySelector('[data-testid=delivery-result]').dataset.status;");
      if (resultStatus !== 'success') {
        await capture(window, "failure-window.png");
        evidence.failureUi = await evaluate(window, "return {message:scope.querySelector('[data-testid=delivery-result]').innerText,images:Array.from(scope.querySelectorAll('.image-grid-publish img'),i=>({src:i.currentSrc,complete:i.complete,width:i.naturalWidth,height:i.naturalHeight,rect:i.getBoundingClientRect().toJSON()})),fonts:document.fonts.status};");
      }
      assert.equal(resultStatus, 'success', JSON.stringify(evidence.failureUi));
      const second = evidence.operations.findLast((item) => item.operation === "deliveryFinish")?.result?.directory;
      assert.ok(second && second !== evidence.outputDirectory);
      assert.ok(second.endsWith(" (2)"), second);
      for (const preview of evidence.previews) assert.equal(sha(await fsp.readFile(path.join(evidence.outputDirectory, "1-发布排版", preview.name))), preview.sha256, "Existing preview overwritten");
      assert.deepEqual(await tree(evidence.outputDirectory), evidence.outputTree, "Existing delivery changed");
      assert.deepEqual(await projectUiState(window), uiBefore);
      evidence.secondOutputDirectory = second;
      return { original: evidence.outputDirectory, second, firstUnchanged: true };
    });
    await click(window, "[aria-label=关闭交付输出结果]");
    await check("Legacy missing original is blocked, then native relink preserves order and enables delivery", async () => {
      const oldImages = [2, 0, 1].map(selected);
      delete oldImages[1].original;
      const legacy = { ...project, projectId: "delivery-legacy-project", projectName: "历史原图缺失验收", posts: [{ ...project.posts[3], id: "legacy-first", manualOrder: 0, images: oldImages }] };
      await request("creation/save-project", { project: legacy });
      await click(window, "[aria-label=项目管理]");
      await waitFor(window, "Array.from(scope.querySelectorAll('.library-project')).some(n=>n.querySelector('.library-project-main strong')?.textContent==='历史原图缺失验收')", "Legacy project missing");
      await evaluate(window, "Array.from(scope.querySelectorAll('.library-project')).find(n=>n.querySelector('.library-project-main strong')?.textContent==='历史原图缺失验收').querySelector('.library-project-actions button').dataset.openLegacy='true';");
      await click(window, "[data-open-legacy=true]");
      await waitFor(window, "scope.querySelectorAll('.post-row').length===1", "Legacy project failed to open");
      const before = await projectUiState(window);
      const legacyDestination = path.join(sandbox, "legacy-deliveries");
      await fsp.mkdir(legacyDestination);
      const choicesBeforeLegacy = choices.length;
      choices.push({ canceled: false, filePaths: [legacyDestination] });
      await click(window, "[data-testid=delivery-export]");
      await confirmDeliveryTemplates(window);
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')?.dataset.status==='error'", "Missing original was silently accepted");
      const issue = await evaluate(window, "return {count:scope.querySelectorAll('.delivery-issue-list li').length,text:scope.querySelector('.delivery-issue-list')?.innerText};");
      assert.equal(issue.count, 1); assert.match(issue.text, /第一组/); assert.match(issue.text, /第 2 张/);
      assert.equal(choices.length, choicesBeforeLegacy, "Missing-source delivery must consume the selected output directory before preflight");
      assert.deepEqual(await fsp.readdir(legacyDestination), [], "Missing source wrote a partial delivery");
      await capture(window, "04-missing-original.png");
      choices.push({ canceled: false, filePaths: [sources[0].filePath] });
      await click(window, "[data-testid=delivery-relink]");
      await waitFor(window, "scope.querySelector('.delivery-issue-list')?.innerText.includes('已关联原图')", "Native relink did not finish");
      choices.push({ canceled: false, filePaths: [legacyDestination] });
      await click(window, "[data-testid=delivery-retry]");
      await cancelDeliveryTemplates(window);
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')?.dataset.status==='error' && scope.querySelector('.delivery-issue-list')?.innerText.includes('已关联原图')", "Canceling retry templates did not restore resolved source details");
      await click(window, "[data-testid=delivery-retry]");
      await confirmDeliveryTemplates(window);
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')", "Relinked originals did not deliver", 180000);
      const resultStatus = await evaluate(window, "return scope.querySelector('[data-testid=delivery-result]').dataset.status;");
      if (resultStatus !== 'success') {
        await capture(window, "failure-window.png");
        evidence.failureUi = await evaluate(window, "return {message:scope.querySelector('[data-testid=delivery-result]').innerText,images:Array.from(scope.querySelectorAll('.image-grid-publish img'),i=>({src:i.currentSrc,complete:i.complete,width:i.naturalWidth,height:i.naturalHeight,rect:i.getBoundingClientRect().toJSON()})),fonts:document.fonts.status};");
      }
      assert.equal(resultStatus, 'success', JSON.stringify(evidence.failureUi));
      const recovered = evidence.operations.findLast((item) => item.operation === "deliveryFinish")?.result?.directory;
      assert.ok(recovered);
      for (const [index, sourceIndex] of [2, 0, 1].entries()) {
        const source = sources[sourceIndex];
        assert.equal(sha(await fsp.readFile(path.join(recovered, "6-第一组", `第一组${index + 1}${source.extension}`))), source.sha256);
      }
      const after = await projectUiState(window);
      assert.equal(after.text, before.text); assert.deepEqual(after.images, before.images, "Relink changed photo order");
      await capture(window, "05-relinked-delivery-success.png");
      evidence.recoveredOutputDirectory = recovered;
      return { blockedCount: 1, correctPosition: 2, recovered, sourceBytesVerified: true, photoOrderPreserved: true };
    });
    assert.deepEqual(escaped, [], "Test escaped the real isolated Host");
    assert.deepEqual(evidence.consoleErrors, [], "Unexpected renderer errors");
    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: error.message, stack: error.stack };
    console.error(error);
    throw error;
  } finally {
    dialog.showOpenDialog = originalDialog;
    ipcMain.handle = originalHandle;
    if (window && !window.isDestroyed()) window.destroy();
    await server.close();
    await fsp.writeFile(path.join(sandbox, "results.json"), JSON.stringify(evidence, null, 2));
    await fsp.writeFile(path.join(evidenceRoot, "latest-e2e.json"), JSON.stringify({ sandbox, ok: Boolean(evidence.ok), outputDirectory: evidence.outputDirectory, results: evidence.results }, null, 2));
  }
  console.log(JSON.stringify({ ok: true, sandbox, outputDirectory: evidence.outputDirectory, tests: evidence.results.length }, null, 2));
}

app.whenReady().then(run).then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1); });
