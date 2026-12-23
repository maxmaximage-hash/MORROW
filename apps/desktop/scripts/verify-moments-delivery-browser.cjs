const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const sharp = require("sharp");

const sourceRoot = path.resolve(__dirname, "..");
const evidenceRoot = process.env.MORROW_DELIVERY_QA_DIR || path.resolve(sourceRoot, "../../data/qa/20261223-oneclick-5.55");
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, "e2e-"));
const dataRoot = path.join(sandbox, "data");
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.setPath("userData", path.join(sandbox, "electron-profile"));
fs.mkdirSync(path.join(sandbox, "downloads"));
app.setPath("downloads", path.join(sandbox, "downloads"));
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
    const firstCaption = "𝑺𝒖𝒏𝒏𝒚 𝑫𝒂𝒚☀️";
    const secondCaption = "午后🍜\n一起出发🏃‍♀️";
    const post = (id, date, order, imageIndices, extra = {}) => ({ id, datetime: date, manualOrder: order, text: `验收 ${id}：排版次序与原图逐字节一致`, images: imageIndices.map(selected), location: "杭州", visibility: "公开", layoutMode: "standard", likes: [], comments: [], ...extra });
    const project = {
      schemaVersion: 8, projectId: "delivery-e2e-project", projectName: "验收甲", createdAt: new Date().toISOString(), theme: "light",
      profile: { nickname: "交付验收客户", avatar: images[0].src, cover: images[1].src, avatarOriginalAsset: images[0], coverOriginalAsset: images[1], signature: "原图零压缩交付" },
      posts: [
        post("series-two", "2026-11-20", 0, [4], { layoutMode: "single-series", text: "" }),
        post("series-one", "2026-11-20", 1, [3], { layoutMode: "single-series", text: "" }),
        post("nine", "2026-11-10", 2, [11, 10, 9, 8, 7, 6, 5, 4, 3], { text: secondCaption }),
        post("first", "2026-11-01", 3, [2, 0, 1], { text: firstCaption }),
      ],
    };
    const expectedGroups = [
      { name: "第一组", folder: "6-第一组", indices: [2, 0, 1], previewCount: 1, caption: firstCaption },
      { name: "第二组", folder: "7-第二组", indices: [11, 10, 9, 8, 7, 6, 5, 4, 3], previewCount: 1, caption: secondCaption },
      { name: "第三组", folder: "8-第三组", indices: [3, 4], previewCount: 2, caption: "第1条\n（无配文）\n\n第2条\n（无配文）" },
    ];
    async function verifyCaptions(finish) {
      assert.equal(finish.groupCaptionCount, expectedGroups.length);
      for (const { folder, caption } of expectedGroups) {
        const file = path.join(finish.directory, folder, "文案.txt");
        assert.equal(await fsp.readFile(file, "utf8"), caption, file);
      }
    }
    const saved = await request("creation/save-project", { project });
    evidence.projectFilePath = saved.filePath;
    const copyTarget = await request("creation/save-project", { project: { ...project, projectId: "pin-comparison-project", projectName: "置顶对照项目", posts: [] } });
    await request("creation/project-reorder", { projectId: "pin-comparison-project", beforeProjectId: project.projectId });
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1);
      assert.ok(!options.properties.includes("openDirectory") && options.properties.includes("openFile"), `Unexpected picker ${JSON.stringify(options)}`);
      assert.ok(choices.length, "No explicit test directory choice available");
      return choices.shift();
    };
    ipcMain.handle = (channel, handler) => originalHandle(channel, async (...args) => {
      if (channel !== "creation:desktop-invoke") return handler(...args);
      const [, operation, payload] = args;
      const record = { operation, startedAt: Date.now(), ...(payload?.name ? { name: payload.name } : {}) };
      if (operation === "deliveryCopy") {
        record.action = payload.action;
        assert.ok(["get", "save", "cancel", "retry"].includes(payload.action), "Unexpected delivery operation");
        if (payload.action === "retry") assert.equal(payload.project.projectId, payload.projectId);
      }
      if (operation === "deliveryBegin") {
        assert.deepEqual(Object.keys(payload).sort(), ["currentFilePath", "project", "requestId"]);
      }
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
    // Only the external media source and remote upload are simulated. Real
    // Electron IPC, local copies, paired Live files, screenshots and saved
    // delivery records all use production code against this isolated library.
    const originalsRoot = path.join(sandbox, "原片");
    const prepareOriginals = async (name) => {
      const client = path.join(originalsRoot, "12.23" + name + "人物图");
      await fsp.mkdir(client, { recursive: true });
      await fsp.copyFile(sources[6].filePath, path.join(client, "IMG_001.jpg"));
      await fsp.copyFile(path.join(__dirname, "fixtures/live-photo-synthetic-audio.mov"), path.join(client, "IMG_001.mov"));
    };
    await prepareOriginals(project.projectName);
    let waitForCancel = true;
    let readingSource = false;
    let shareFailure = true;
    const shares = evidence.shares = [];
    const deliveryServices = {
      downloads: destination, originalsRoot,
      async readSource({ customer, packageName, shouldCancel, onProgress }) {
        assert.equal(packageName, "3980");
        if (waitForCancel) {
          readingSource = true;
          onProgress({ current: 0, total: 3, label: "正在归集素材…" });
          await waitUntil(shouldCancel, "Host did not receive cancellation");
          waitForCancel = false;
          throw Error("交付输出已取消");
        }
        return { customer, packageName, portraits: [sources[2].filePath, sources[4].filePath],
          environments: [sources[1].filePath], verify: async () => {} };
      },
      async uploadAndShare({ directory, customer, files, onUploaded, resumeUploaded, taskId }) {
        assert.equal(path.basename(directory), customer);
        assert.ok(directory.startsWith(destination + path.sep));
        for (const file of files) {
          const bytes = await fsp.readFile(path.join(directory, file.relativePath));
          assert.equal(bytes.length, file.bytes);
          assert.equal(sha(bytes), file.sha256);
        }
        shares.push({ customer, directory, taskId, resumeUploaded: Boolean(resumeUploaded), files: files.length });
        if (!resumeUploaded) await onUploaded();
        if (shareFailure) { shareFailure = false; throw new Error("网盘分享暂时不可用"); }
        return { url: "https://pan.baidu.com/s/1_test?pwd=Ab12", code: "Ab12" };
      },
    };
    require("../electron/creation-desktop.cjs").registerCreationDesktopBridge({ baseUrl, getMainWindow: () => window,
      creationHost, deliveryServices, requireValidLicense: () => host.requireValidMorrowLicense(licenseService) });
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
    const category = await request("creation/project-category-create", { name: "3980" });
    const assign = (projectId) => request("creation/project-category-assign", { projectId, categoryId: category.id });
    await assign(project.projectId);
    await click(window, '[data-project-id="delivery-e2e-project"] .library-project-actions button');
    await waitFor(window, "scope.querySelectorAll('.post-row').length===4", "Managed project did not load all posts");
    await waitFor(window, "scope.querySelector('[data-testid=delivery-export]')", "Delivery output action missing");
    await pause(600);
    const savedBefore = sha(await fsp.readFile(saved.filePath));
    const uiBefore = await projectUiState(window);
    await capture(window, "01-before-delivery.png");
    await check("Only copy and one-click delivery appear on the compact toolbar", async () => {
      const [width, height] = window.getContentSize();
      try {
        window.setContentSize(1080, 720);
        await waitFor(window, "window.innerWidth===1080", "Narrow viewport not applied");
        await pause(250);
        const buttons = await evaluate(window, `
          const actions = Array.from(scope.querySelectorAll('.header-actions button'));
          return actions.map(node => {
            const r = node.getBoundingClientRect();
            const hit = scope.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return { label: node.getAttribute('aria-label') || node.innerText, testId: node.dataset.testid,
              checked: node.getAttribute('aria-checked'), rect: r.toJSON(),
              visible: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
                getComputedStyle(node).visibility === 'visible' && (node.disabled || node.contains(hit)),
              overlaps: actions.some(other => {
                const b = other.getBoundingClientRect();
                return other !== node && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
              }) };
          });`);
        await capture(window, "01a-compact.png");
        assert.ok(!buttons.some(button => button.testId === "delivery-baidu"));
        assert.equal(buttons.find(button => button.testId === "delivery-copy")?.label, "交付文案");
        assert.equal(await evaluate(window, "return scope.querySelector('[data-testid=delivery-export]').innerText;"), "交付输出");
        assert.ok(buttons.some(button => button.testId === "delivery-export"));
        assert.ok(buttons.some(button => button.label === "保存项目"));
        assert.ok(buttons.every(button => button.visible && !button.overlaps), JSON.stringify(buttons));
        return buttons;
      } finally {
        window.setContentSize(width, height);
        await waitFor(window, `window.innerWidth===${width}`, "Original viewport not restored");
        await pause(250);
      }
    });
    const step = (name) => click(window, "[data-testid=delivery-" + name + "]");
    const closeCopy = () => click(window, "[aria-label=关闭交付文案]");
    const waitCopy = async () => {
      await waitFor(window, "scope.querySelector('[data-testid=delivery-copy-text],[data-testid=delivery-result],[data-testid=delivery-standard]')", "Timed out waiting for delivery copy", 180000);
      const state = await evaluate(window, `const n=scope.querySelector('.delivery-copy-dialog,[data-testid=delivery-result]');
        return { title:n.querySelector('header strong')?.textContent, text:n.innerText, copy:n.querySelector('textarea')?.value,
          actions:Array.from(n.querySelectorAll('button'),button=>button.getAttribute('aria-label')||button.innerText) };`);
      assert.equal(state.title, "交付文案", state.text);
      assert.deepEqual(state.actions, ["复制", "关闭交付文案"]);
      assert.equal(state.text.replace(/\s/g, ""), "交付文案复制");
      return state.copy;
    };
    const standards = () => evaluate(window, "return Array.from(scope.querySelectorAll('[data-testid=delivery-standard]'), n=>[n.getAttribute('aria-label'),n.value]);");
    const setText = async (selector, value) => {
      await evaluate(window, `const n=scope.querySelector(${JSON.stringify(selector)});n.focus();n.select();`);
      await window.webContents.insertText(value);
    };
    const finished = () => evidence.operations.filter(op => op.operation === "deliveryFinish" && op.result?.verified);
    await check("Toolbar edits only the three standards and saving does not launch delivery", async () => {
      await step("copy");
      await waitFor(window, "scope.querySelectorAll('[data-testid=delivery-standard]').length===3", "Expected three standard fields");
      const fields = await standards();
      assert.deepEqual(fields.map(row => row[0]), ["3980 交付标准", "6600 交付标准", "私人订制 交付标准"]);
      assert.equal(fields[0][1], "");
      assert.match(fields[1][1], /交付标准可发布10组/);
      assert.equal(fields[2][1], "");
      const markup = await evaluate(window, "return scope.querySelector('.delivery-copy-dialog').innerText");
      assert.doesNotMatch(markup + fields.flat().join(""), /\{|交付链接|自动归集|设置|路径|实际交付|网盘|文件夹|上传/);
      await setText("[aria-label='私人订制 交付标准']", "定制专属标准");
      await capture(window, "01b-standards.png");
      await step("copy-save");
      await waitFor(window, "!scope.querySelector('.delivery-copy-dialog')", "Save did not close editor");
      await step("copy");
      await waitFor(window, "scope.querySelectorAll('[data-testid=delivery-standard]').length===3", "Standards did not reopen");
      assert.equal((await standards())[2][1], "定制专属标准");
      await closeCopy();
      assert.equal(evidence.operations.filter(op=>op.operation==="deliveryBegin").length, 0);
      return { packages: fields.map(row=>row[0]), savedWithoutExport: true };
    });
    await check("Missing standard asks for this package only, saving continues and cancel leaves no delivery", async () => {
      await step("export");
      await waitFor(window, "scope.querySelector('[data-testid=delivery-standard]')", "Missing standard was not requested");
      assert.deepEqual(await standards(), [["3980 交付标准", ""]]);
      await setText("[data-testid=delivery-standard]", "📌3980 套餐固定标准");
      await capture(window, "01c-missing-standard.png");
      await step("copy-save");
      await waitFor(window, "scope.querySelector('[data-testid=delivery-progress]') && !scope.querySelector('dialog[open]')", "Saving did not continue delivery");
      await waitUntil(() => readingSource, "Saving did not start source collection");
      assert.equal(evidence.operations.filter(op=>op.operation==="deliveryBegin").length, 2);
      assert.equal(await evaluate(window, "return scope.querySelector('[aria-label=项目管理]').disabled;"), true);
      await capture(window, "01d-progress.png");
      await step("cancel");
      await waitFor(window, "!scope.querySelector('[data-testid=delivery-export]').disabled", "Cancellation left the toolbar disabled", 45000);
      assert.equal(shares.length, 0);
      assert.ok(!waitForCancel);
      assert.deepEqual(await fsp.readdir(destination), []);
      assert.deepEqual(await projectUiState(window), uiBefore);
      return { resumed: true, canceled: true };
    });
    await check("One click creates every folder, Live pair, original and preview then stops on a simulated share failure", async () => {
      await step("export");
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')", "Expected a retryable share failure", 180000);
      const failure = await evaluate(window, "return scope.querySelector('[data-testid=delivery-result]').innerText;");
      assert.match(failure, /网盘分享暂时不可用/);
      assert.doesNotMatch(failure, /交付输出完成|复制|重新归集|设置/);
      await capture(window, "02-delivery-share-error.png");
      assert.equal(finished().length, 1);
      const finish = finished()[0];
      const output = finish.result.directory;
      evidence.outputDirectory = output;
      assert.ok(path.resolve(output).startsWith(`${destination}${path.sep}`));
      await verifyCaptions(finish.result);
      assert.equal(sha(await fsp.readFile(path.join(output, "2-人像精修汇总", "source-03.jpg"))), sources[2].sha256);
      assert.equal(sha(await fsp.readFile(path.join(output, "3-环境图汇总", "source-02.png"))), sources[1].sha256);
      const { readLivePhotoPackage } = await import("../src/modules/shared/media/live-photo-package.mjs");
      const live = await readLivePhotoPackage(await fsp.readFile(path.join(output, "5-人物原图", "IMG_001.livp")));
      assert.equal(sha(live.posterBuffer), sources[6].sha256);
      assert.deepEqual(live.videoBuffer, await fsp.readFile(path.join(__dirname, "fixtures/live-photo-synthetic-audio.mov")));
      assert.deepEqual(new Set(await fsp.readdir(path.join(output, "4-头像背景图"))), new Set(["背景图.png", "头像.jpg"]));
      assert.equal(sha(await fsp.readFile(path.join(output, "4-头像背景图", "头像.jpg"))), sources[0].sha256);
      assert.equal(sha(await fsp.readFile(path.join(output, "4-头像背景图", "背景图.png"))), sources[1].sha256);
      const copies = [];
      for (const group of expectedGroups) {
        const names = await fsp.readdir(path.join(output, group.folder));
        assert.equal(names.length, group.indices.length + group.previewCount + 1);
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
      const previewNames = (await fsp.readdir(previewDirectory)).filter(name => name.endsWith(".jpg"));
      assert.equal(previewNames.length, 5, "Four actual post previews plus one full homepage required");
      assert.ok(previewNames.includes("1-第一组-Sunny Day.jpg"), JSON.stringify(previewNames));
      assert.ok(previewNames.includes("2-第二组-午后 一起出发.jpg"), JSON.stringify(previewNames));
      for (const name of await fsp.readdir(output, { recursive: true })) {
        assert.doesNotMatch(name, /[\p{Extended_Pictographic}\uFE0F\u200D\u{1D400}-\u{1D7FF}]/u);
      }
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
    await check("Retry uses the completed local delivery, shows only copy, and edits reach the clipboard", async () => {
      await step("retry");
      const copy = await waitCopy();
      assert.match(copy, /3980 套餐固定标准/);
      assert.match(copy, /实际交付可发布3组/);
      assert.match(copy, /人物图精修共计 2 张，环境图 1 张/);
      assert.match(copy, /排版最低可发 3 组/);
      assert.ok(copy.includes("https://pan.baidu.com/s/1_test?pwd=Ab12 提取码：Ab12"), copy);
      assert.doesNotMatch(copy, /来自百度网盘|人物原图|定制专属标准|\{.*\}/);
      assert.equal(finished().length, 1);
      assert.deepEqual(shares.map(entry=>entry.resumeUploaded), [false,true]);
      assert.equal(shares[0].taskId, shares[1].taskId);
      assert.deepEqual(await tree(evidence.outputDirectory), evidence.outputTree);
      await capture(window, "02a-delivery-copy.png");
      await evaluate(window, "Object.defineProperty(navigator.clipboard,'writeText',{value:async text=>{window.qaCopy=text;}})");
      const edited = copy + "\n验收尾注";
      await setText("[data-testid=delivery-copy-text]", edited);
      await step("copy-confirm");
      assert.equal(await evaluate(window, "return window.qaCopy;"), edited);
      await closeCopy();
      assert.deepEqual(await projectUiState(window), uiBefore);
      return { directory:evidence.outputDirectory, reusedOriginalUpload:true, editing:true };
    });
    await check("Completed delivery reopens without recreating the directory or sharing twice", async () => {
      await step("export");
      const original = await waitCopy();
      assert.ok(!original.includes("验收尾注"));
      assert.equal(finished().length, 1);
      assert.equal(shares.length, 2);
      assert.equal(evidence.operations.findLast(op=>op.operation==="deliveryBegin").result.resumed, true);
      await closeCopy();
      return { resumed:true };
    });
    await check("Published list right-click copies the indicated post without switching the active editor", async () => {
      const activeRow = () => evaluate(window, "return scope.querySelector('.post-row.active')?.dataset.publishedPostId;");
      const originalSelection = await activeRow();
      assert.ok(originalSelection && originalSelection !== "nine");
      const targetBefore = sha(await fsp.readFile(copyTarget.filePath));
      const copyCalls = () => evidence.operations.filter(item => item.operation === "copyPostToManagedProject").length;
      const menuItem = ".post-copy-context-menu [role=menuitem]";
      const openCopy = async (selector) => {
        await click(window, selector, "right");
        await waitFor(window, "scope.querySelector('.post-copy-context-menu [role=menuitem]')?.textContent.includes('复制到其他项目')", "Missing copy action");
        await click(window, menuItem);
        await waitFor(window, "scope.querySelector('.post-copy-target input:checked')?.value==='pin-comparison-project'", "Copy target did not load");
        assert.equal(await evaluate(window, "return scope.querySelector('.post-copy-source strong').textContent;"), secondCaption);
        assert.equal(await evaluate(window, "return scope.querySelectorAll('.post-copy-target').length;"), 1);
      };
      const closeCopy = async () => {
        await click(window, ".post-copy-dialog [aria-label=取消复制]");
        await waitFor(window, "!scope.querySelector('.post-copy-dialog')", "Cancel did not dismiss copy dialog");
      };
      const row = ".post-row[data-published-post-id=nine]";
      await click(window, row + " .post-sequence-number", "right");
      await waitFor(window, "scope.querySelector('.post-copy-context-menu')", "Row number did not open the menu");
      await capture(window, "03a-published-copy-menu.png");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await waitFor(window, "!scope.querySelector('.post-copy-context-menu')", "Escape did not close the menu");
      await openCopy(row + " .post-main");
      await capture(window, "03a-published-copy-dialog.png");
      await click(window, ".post-copy-search input");
      await window.webContents.insertText("no-such-project");
      await waitFor(window, "!scope.querySelector('.post-copy-target') && scope.querySelector('.post-copy-dialog button[type=submit]')?.disabled", "A filtered-out project must not receive the copy");
      await closeCopy();
      assert.equal(copyCalls(), 0);
      assert.equal(sha(await fsp.readFile(copyTarget.filePath)), targetBefore);
      assert.equal(await activeRow(), originalSelection);
      assert.deepEqual(await projectUiState(window), uiBefore);

      await openCopy(row + " .post-mini-grid");
      await click(window, ".post-copy-target input[value=pin-comparison-project]");
      await click(window, ".post-copy-dialog button[type=submit]");
      await waitFor(window, "!scope.querySelector('.post-copy-dialog')", "Copy failed to complete");
      assert.equal(copyCalls(), 1);
      const source = JSON.parse(await fsp.readFile(saved.filePath, "utf8")).posts.find(item => item.id === "nine");
      const copied = JSON.parse(await fsp.readFile(copyTarget.filePath, "utf8")).posts;
      assert.equal(copied.length, 1);
      assert.notEqual(copied[0].id, source.id);
      assert.equal(copied[0].text, secondCaption);
      assert.equal(copied[0].images.length, 9);
      assert.deepEqual(copied[0].images.map(item => item.hash), source.images.map(item => item.hash));
      assert.equal(await activeRow(), originalSelection);
      assert.deepEqual(await projectUiState(window), uiBefore);
      assert.equal(sha(await fsp.readFile(saved.filePath)), savedBefore);

      await click(window, ".timeline-stage [aria-label=返回主页]");
      await waitFor(window, "scope.querySelector('.timeline-stage [data-post-id=nine]')", "Timeline did not open");
      await openCopy(".timeline-stage [data-post-id=nine]");
      await closeCopy();
      assert.equal(copyCalls(), 1);
      return { originalSelection, copiedPost: source.id, copiedImages: copied[0].images.length, timelineCopyAvailable: true };
    });
    await check("Legacy missing original is blocked, then native relink preserves order and enables delivery", async () => {
      const oldImages = [2, 0, 1].map(selected);
      delete oldImages[1].original;
      const legacy = { ...project, projectId: "delivery-legacy-project", projectName: "历史原图缺失验收", posts: [{ ...project.posts[3], id: "legacy-first", manualOrder: 0, images: oldImages }] };
      await request("creation/save-project", { project: legacy });
      await assign(legacy.projectId);
      await prepareOriginals(legacy.projectName);
      await click(window, "[aria-label=项目管理]");
      await waitFor(window, "Array.from(scope.querySelectorAll('.library-project')).some(n=>n.querySelector('.library-project-main strong')?.textContent==='历史原图缺失验收')", "Legacy project missing");
      await evaluate(window, "Array.from(scope.querySelectorAll('.library-project')).find(n=>n.querySelector('.library-project-main strong')?.textContent==='历史原图缺失验收').querySelector('.library-project-actions button').dataset.openLegacy='true';");
      await click(window, "[data-open-legacy=true]");
      await waitFor(window, "scope.querySelectorAll('.post-row').length===1", "Legacy project failed to open");
      const before = await projectUiState(window);
      await step("export");
      await waitFor(window, "scope.querySelector('[data-testid=delivery-result]')?.dataset.status==='error'", "Missing original was silently accepted");
      const issue = await evaluate(window, "return {count:scope.querySelectorAll('.delivery-issue-list li').length,text:scope.querySelector('.delivery-issue-list')?.innerText};");
      assert.equal(issue.count, 1); assert.match(issue.text, /第一组/); assert.match(issue.text, /第 2 张/);
      assert.equal(choices.length, 0);
      assert.equal(finished().length, 1);
      await capture(window, "04-missing-original.png");
      choices.push({ canceled: false, filePaths: [sources[0].filePath] });
      await click(window, "[data-testid=delivery-relink]");
      await waitFor(window, "scope.querySelector('.delivery-issue-list')?.innerText.includes('已关联原图')", "Native relink did not finish");
      await step("retry");
      await waitCopy();
      const recovered = evidence.operations.findLast((item) => item.operation === "deliveryFinish")?.result?.directory;
      assert.ok(recovered);
      assert.equal(await fsp.readFile(path.join(recovered, "6-第一组", "文案.txt"), "utf8"), firstCaption);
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
    await closeCopy();
    assert.equal(choices.length, 0);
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
