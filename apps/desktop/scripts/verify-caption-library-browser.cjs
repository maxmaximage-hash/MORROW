const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, BrowserWindow, ipcMain } = require("electron");

const sourceRoot = path.resolve(__dirname, "..");
const evidenceRoot = process.env.MORROW_CAPTION_QA_DIR || path.resolve(sourceRoot, "../../data/qa/caption-library");
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, "browser-"));
const dataRoot = path.join(sandbox, "data");
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
app.setPath("userData", path.join(sandbox, "electron-profile"));
app.on("window-all-closed", () => {});
const evidence = { sandbox, results: [], consoleErrors: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const testid = (id) => `[data-testid="caption-library-${id}"]`;
const workspaceOnly = process.env.MORROW_CAPTION_QA_ONLY_WORKSPACE === "1";
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async()=>{const scope=document.querySelector('.morrow-creation-runtime')?.shadowRoot||document;const q=s=>document.querySelector(s)||scope.querySelector(s);const qa=s=>[...document.querySelectorAll(s),...(scope===document?[]:scope.querySelectorAll(s))];${code}})()`);
async function capture(window, name) { await fsp.writeFile(path.join(sandbox, name), (await window.webContents.capturePage()).toPNG()); }
async function waitFor(window, expression, message, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(100);
  }
  await capture(window, "failure.png");
  evidence.failureUi = await evaluate(window, "return {document:document.body.innerText.slice(-12000),shadow:scope===document?'':scope.textContent.slice(-12000)};");
  throw new Error(message);
}
async function waitUntil(predicate, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause(100);
  }
  throw new Error(message);
}
async function click(window, selector, button = "left", allowDisabled = false) {
  const point = await evaluate(window, `const selector=${JSON.stringify(selector)};for(let attempt=0;attempt<10;attempt++){const n=q(selector);if(!n)throw new Error('Missing '+selector);n.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const target=q(selector);if(!target?.isConnected)continue;const r=target.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);const hit=target.getRootNode().elementFromPoint(x,y);if(hit!==target&&!target.contains(hit))continue;return {x,y,disabled:target.matches(':disabled')};}throw new Error('No stable visible click target '+selector);`);
  if (!allowDisabled) assert.equal(point.disabled, false, `${selector} is disabled`);
  window.webContents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
  window.webContents.sendInputEvent({ type: "mouseDown", button, clickCount: 1, x: point.x, y: point.y });
  await pause(30);
  window.webContents.sendInputEvent({ type: "mouseUp", button, clickCount: 1, x: point.x, y: point.y });
  await pause(100);
}
async function clickText(window, selector, text) {
  await evaluate(window, `const n=qa(${JSON.stringify(selector)}).find(n=>n.textContent.trim()===${JSON.stringify(text)});if(!n)throw new Error('Missing button '+${JSON.stringify(text)});n.dataset.captionQaTarget='true';`);
  await click(window, '[data-caption-qa-target="true"]');
  await evaluate(window, "qa('[data-caption-qa-target]').forEach(n=>delete n.dataset.captionQaTarget);");
}
async function fill(window, selector, value) {
  await evaluate(window, `const n=q(${JSON.stringify(selector)});if(!n)throw new Error('Missing input '+${JSON.stringify(selector)});const prototype=n.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(n,${JSON.stringify(value)});n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));n.dispatchEvent(new Event('change',{bubbles:true,composed:true}));`);
  await pause(100);
}
async function entrySelector(window, text) {
  const id = await evaluate(window, `const e=qa(${JSON.stringify(testid("entry"))}).find(n=>n.querySelector(${JSON.stringify(testid("text"))})?.textContent===${JSON.stringify(text)});return e?.dataset.captionId;`);
  assert.ok(id, `Caption not listed: ${text}`);
  return `${testid("entry")}[data-caption-id="${id}"]`;
}
async function categorySelector(window, name) {
  const id = await evaluate(window, `return qa('${testid("category-tab")}').find(n=>n.textContent.trim().startsWith(${JSON.stringify(name)}))?.dataset.categoryId;`);
  assert.ok(id, `Category not listed: ${name}`);
  return `${testid("category-tab")}[data-category-id="${id}"]`;
}
async function assignCategory(window, selector, categoryId) {
  await evaluate(window, `const n=q(${JSON.stringify(selector)});if(!n)throw new Error('Missing category select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(n,${JSON.stringify(categoryId)});n.dispatchEvent(new Event('change',{bubbles:true,composed:true}));`);
  await pause(150);
}
async function openManager(window) {
  await clickText(window, ".morrow-global-tools button", "文案库");
  await waitFor(window, `q('${testid("dialog")}') && !q('${testid("dialog")}')?.textContent.includes('正在读取')`, "Caption manager did not open");
}
async function closeManager(window) {
  await click(window, testid("close"));
  await waitFor(window, `!q('${testid("dialog")}')`, "Caption manager did not close");
}
async function assertCompactRows(window, label) {
  const geometry = await evaluate(window, `const list=q('.caption-library-list');const lr=list.getBoundingClientRect();const rows=qa('${testid("entry")}').map(n=>{const text=n.querySelector('${testid("text")}');const edit=n.querySelector('${testid("edit")}');const del=n.querySelector('${testid("delete")}');const category=n.querySelector('select');const r=n.getBoundingClientRect(),t=text.getBoundingClientRect(),e=edit.getBoundingClientRect(),d=del.getBoundingClientRect(),c=category?.getBoundingClientRect();return {height:r.height,visible:r.top>=lr.top-1&&r.bottom<=lr.bottom+1,textHeight:t.height-parseFloat(getComputedStyle(text).paddingTop)-parseFloat(getComputedStyle(text).paddingBottom),textRight:t.right,editLeft:e.left,categoryLeft:c?.left,categoryRight:c?.right,deleteRight:d.right,right:r.right,centers:[t.top+t.height/2,e.top+e.height/2,d.top+d.height/2,...(c?[c.top+c.height/2]:[])],extraLabels:/\\d+\\s*字|选用此文案/.test(n.querySelector('.caption-library-entry-actions')?.textContent||'')||n.textContent.includes('选用此文案')};});return {fullyVisible:rows.filter(r=>r.visible).length,overflow:list.scrollWidth>list.clientWidth+1,rows};`);
  assert.ok(geometry.fullyVisible >= 9, `${label} should show at least nine complete rows: ${JSON.stringify(geometry)}`);
  assert.equal(geometry.overflow, false, `${label} list overflows horizontally`);
  for (const row of geometry.rows) {
    assert.ok(row.height <= 48 && row.textHeight <= 30, `${label} must keep captions on one compact line: ${JSON.stringify(row)}`);
    assert.ok(Math.max(...row.centers) - Math.min(...row.centers) <= 3, `${label} text/category/edit/delete must share one row: ${JSON.stringify(row)}`);
    assert.ok(row.textRight <= row.categoryLeft + 1 && row.categoryRight <= row.editLeft + 1 && row.deleteRight <= row.right + 1, `${label} actions overlap or exceed row`);
    assert.equal(row.extraLabels, false, `${label} repeats character counts or selection labels`);
  }
  return { fullyVisible: geometry.fullyVisible, maxRowHeight: Math.max(...geometry.rows.map(r=>r.height)), horizontalOverflow: geometry.overflow };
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
  let failUsageRequests = 0;
  let expectedUsageNetworkErrors = 0;
  let failManagedSaves = 0;
  let rejectedManagedSaves = 0;
  const originalIpcHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => originalIpcHandle(channel, async (...args) => {
    if (channel === "creation:desktop-invoke" && args[1] === "saveManagedProject" && failManagedSaves > 0) {
      failManagedSaves -= 1;
      rejectedManagedSaves += 1;
      throw new Error("隔离验收：本次项目保存失败");
    }
    return handler(...args);
  });
  const server = await createServer({ root: sourceRoot, configFile: false, logLevel: "error", plugins: [react(), {
    name: "caption-real-isolated-host",
    configureServer(vite) {
      vite.middlewares.use((request, response, next) => {
        if (!String(request.url).startsWith("/api/")) return next();
        if (request.method === "POST" && /\/caption-library\/[^/]+\/usage(?:\?|$)/.test(request.url) && failUsageRequests > 0) {
          failUsageRequests -= 1;
          expectedUsageNetworkErrors += 1;
          response.statusCode = 503;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ error: "隔离验收：引用统计暂不可用" }));
          return;
        }
        Promise.resolve(mainMiddleware(request, response, () => creationMiddleware(request, response, () => {
          escaped.push(request.url); response.statusCode = 404; response.end(JSON.stringify({ error: `Unhandled isolated request ${request.url}` }));
        }))).catch((error) => { response.statusCode = 500; response.end(JSON.stringify({ error: error.message })); });
      });
    },
  }], server: { host: "127.0.0.1", port: 4187, strictPort: true } });
  await server.listen();
  const baseUrl = "http://127.0.0.1:4187/";
  const request = async (endpoint, body, method = body ? "POST" : "GET") => {
    const response = await fetch(`${baseUrl}api/morrow/${endpoint}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    assert.ok(response.ok, `${endpoint}: ${JSON.stringify(result)}`);
    return result;
  };
  let window;
  const check = async (name, fn) => {
    if (workspaceOnly && !name.startsWith("Real Planner") && !name.startsWith("Per-category sorting")) return;
    const detail = await fn(); evidence.results.push({ name, ok: true, detail }); console.log(`PASS ${name}`);
  };
  try {
    const library = await request("library-create", { name: "文案库隔离验收" });
    assert.ok(path.resolve(library.directory).startsWith(`${path.resolve(dataRoot)}${path.sep}`));
    evidence.library = library.directory;
    const common = "每一天都有新的可能 🌿";
    const fancy = "𝑀𝑎𝑐𝑎𝑜 𝑃𝑙𝑜𝑔 🇲🇴\n走走停停，收藏快乐。";
    const removed = "这条只用于删除验收";
    const external = `𝑁𝑒𝑤 𝐷𝑎𝑦𝑠 🧩\n保持热爱，奔赴山海。\n${"慢慢收集生活中的美好，保存值得回看的瞬间。".repeat(20)}`;
    const captionEntry = async (text) => {
      const store = await request("creation/caption-library");
      const entry = store.entries.find((item) => item.text === text);
      assert.ok(entry, `Missing persisted caption: ${text}`);
      return entry;
    };
    const project = (id, texts) => ({ schemaVersion: 8, projectId: id, projectName: id, createdAt: new Date().toISOString(), theme: "light", profile: { nickname: id, avatar: "", cover: "", signature: "" }, posts: texts.map((text, index) => ({ id: `${id}-${index}`, text, datetime: `2026-11-${String(20 - index).padStart(2, "0")}`, manualOrder: index, images: [], location: "", visibility: "公开", layoutMode: "standard", likes: [], comments: [] })) });
    const a = await request("creation/save-project", { project: project("caption-customer-a", [common, fancy, common, ""]) });
    const b = await request("creation/save-project", { project: project("caption-customer-b", [common, removed]) });
    const originalHashes = [sha(await fsp.readFile(a.filePath)), sha(await fsp.readFile(b.filePath))];
    if (workspaceOnly) {
      evidence.mode = "workspace-debug-only";
      await request("creation/caption-library");
      await request("creation/caption-library", { text: external });
      for (let index = 0; index < 18; index += 1) await request("creation/caption-library", { text: `工作区隔离文案 ${index}` });
      await request("creation/caption-library/categories", { name: "吃饭" });
    }
    window = new BrowserWindow({ width: 1920, height: 1080, show: false, webPreferences: { preload: path.join(sourceRoot, "electron/preload.cjs"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    window.webContents.on("console-message", (event) => {
      if ((event.level === "error" || event.level >= 3) && !event.message.includes("favicon.ico")) {
        if (expectedUsageNetworkErrors > 0 && event.message.includes("503")) {
          expectedUsageNetworkErrors -= 1;
          (evidence.expectedNetworkErrors ||= []).push(event.message);
        } else evidence.consoleErrors.push(event.message);
      }
    });
    require("../electron/creation-desktop.cjs").registerCreationDesktopBridge({ baseUrl, getMainWindow: () => window, creationHost, requireValidLicense: () => host.requireValidMorrowLicense(licenseService) });
    await window.loadURL(baseUrl);
    await waitFor(window, "q('.morrow-launch-actions') || q('.morrow-launch-screen') || qa('button').some(n=>n.textContent.includes('朋友圈模拟器'))", "MORROW launch screen did not load");
    if (workspaceOnly) await click(window, ".morrow-launch-actions button.publish");
    else await clickText(window, ".morrow-launch-actions button, .morrow-launch-workflows button, .morrow-launch-screen button", "朋友圈模拟器独立编辑朋友圈、发布页与个人主页预览");
    await waitFor(window, workspaceOnly ? "q('.morrow-global-tools') && document.querySelector('.planner-editor')" : "q('.morrow-global-tools') && scope.querySelector('[aria-label=项目管理]')", "Requested workspace did not initialize");
    await evaluate(window, "window.__captionQaUsageRequests=[];const fetchBeforeObserver=window.fetch;window.fetch=(input,options)=>{if(String(input).includes('/caption-library/')&&String(input).endsWith('/usage'))window.__captionQaUsageRequests.push({url:String(input),payload:JSON.parse(options?.body||'{}')});return fetchBeforeObserver(input,options);};");
    await evaluate(window, "window.__captionQaLibrarySaves=[];const fetchBeforeSaveObserver=window.fetch;window.fetch=(input,options)=>{const pending=fetchBeforeSaveObserver(input,options);if(String(input).includes('library-save'))pending.then(async response=>{window.__captionQaLibrarySaves.push({expected:JSON.parse(options?.body||'{}').state,persisted:(await response.clone().json()).state});}).catch(()=>{});return pending;};");
    await evaluate(window, "window.__captionQaConsoleStacks=[];const errorBeforeObserver=console.error;console.error=(...args)=>{window.__captionQaConsoleStacks.push({args:args.map(String),stack:new Error().stack,html:document.querySelector('[data-testid=caption-library-dialog]')?'caption dialog':document.querySelector('.library-content-editor')?'library editor':document.querySelector('.planner-editor')?'planner editor':'other'});errorBeforeObserver(...args);};");
    await check("Global caption entry remains visible beside People at 1360 and 1440 pixels", async () => {
      const measurements = [];
      for (const width of [1360, 1440]) {
        window.setSize(width, 900); await pause(200);
        const geometry = await evaluate(window, "const tools=q('.morrow-global-tools');const buttons=[...tools.querySelectorAll('button')];const person=buttons.find(n=>n.textContent.includes('人物库'));const caption=buttons.find(n=>n.textContent.includes('文案库'));const r=caption?.getBoundingClientRect();const hit=r?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2):null;return {width:innerWidth,left:r?.left,right:r?.right,top:r?.top,personIndex:buttons.indexOf(person),captionIndex:buttons.indexOf(caption),hit:hit===caption||caption?.contains(hit)};");
        assert.equal(geometry.captionIndex, geometry.personIndex + 1, "Caption button must sit beside People");
        assert.ok(geometry.left >= 0 && geometry.right <= geometry.width && geometry.hit, JSON.stringify(geometry));
        measurements.push(geometry);
      }
      await capture(window, "00-global-toolbar-1440.png");
      window.setSize(1920, 1080); await pause(200);
      return measurements;
    });
    await check("First manager opening deduplicates captions and counts historical occurrences exactly once", async () => {
      await openManager(window);
      await waitFor(window, `qa('${testid("entry")}').length===3`, "Initial captions were not deduplicated across projects");
      const texts = await evaluate(window, `return qa('${testid("text")}').map(n=>n.textContent);`);
      assert.deepEqual([...texts].sort(), [common, fancy, removed].sort());
      const expectedCounts = new Map([[common, 3], [fancy, 1], [removed, 1]]);
      for (const [text, count] of expectedCounts) {
        assert.equal((await captionEntry(text)).usageCount, count, "History must count every occurrence, including repeats within the same project");
        const row = await entrySelector(window, text);
        assert.match(await evaluate(window, `return q(${JSON.stringify(`${row} ${testid("usage-count")}`)}).textContent;`), new RegExp(`引用\\s*${count}\\s*次`));
      }
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "most-used");
      assert.equal(texts[0], common, "The most frequently used historical caption must appear first");
      await capture(window, "01a-historical-usage-baseline.png");
      const initialized = await request("creation/caption-library");
      const legacyEvent = { entryId: initialized.entries.find((entry) => entry.text === fancy).id, libraryId: initialized.libraryId, eventId: `legacy-ui-history-${Date.now()}` };
      // Model a 5.39 selection already present in the saved-project snapshot,
      // whose counter receipt was still pending during the version upgrade.
      await evaluate(window, `localStorage.setItem('morrow.caption-library.pending-usage.v1',${JSON.stringify(JSON.stringify([legacyEvent]))});`);
      await closeManager(window); await openManager(window);
      await waitFor(window, `qa('${testid("entry")}').length===3`, "Historical captions did not reload");
      for (const [text, count] of expectedCounts) assert.equal((await captionEntry(text)).usageCount, count, "Reopening must not import the historical baseline twice");
      assert.deepEqual(await evaluate(window, "return JSON.parse(localStorage.getItem('morrow.caption-library.pending-usage.v1'))"), [], "The legacy usage queue was not acknowledged and cleared");
      assert.equal(JSON.parse(await fsp.readFile(path.join(library.directory, ".morrow-caption-library.json"), "utf8")).usageEvents[legacyEvent.eventId]?.includedInHistory, true, "A legacy queued receipt must be marked as already included in historical usage");
      await fill(window, testid("search"), "收藏快乐");
      assert.equal(await evaluate(window, `return qa('${testid("entry")}').length;`), 1);
      await capture(window, "01-first-import-search.png");
      await fill(window, testid("search"), "");
      return { projects: 2, sourceCaptions: 5, uniqueCaptions: 3, historicalCounts: [3, 1, 1], defaultHistoricalOrder: true, reopeningDoesNotRecount: true, legacyQueueAcknowledgedWithoutIncrement: true, search: true };
    });
    await check("Manage captions independently without changing saved projects or resurrecting deleted entries", async () => {
      await click(window, `${await entrySelector(window, common)} ${testid("edit")}`);
      await fill(window, testid("form-text"), "文案库中的独立新版 🌿");
      await click(window, testid("save"));
      await waitFor(window, `qa('${testid("text")}').some(n=>n.textContent==='文案库中的独立新版 🌿')`, "Caption edit was not saved");
      await click(window, `${await entrySelector(window, removed)} ${testid("delete")}`);
      await click(window, testid("confirm-delete"));
      await waitFor(window, `qa('${testid("entry")}').length===2`, "Caption deletion did not finish");
      await closeManager(window); await openManager(window);
      await waitFor(window, `qa('${testid("entry")}').length===2`, "Deleted caption was reimported on reopen");
      await click(window, testid("add")); await fill(window, testid("form-text"), external); await click(window, testid("save"));
      await waitFor(window, `qa('${testid("entry")}').length===3`, "External caption was not added");
      assert.equal((await captionEntry("文案库中的独立新版 🌿")).usageCount, 3, "Editing a caption should preserve its historical usage baseline");
      assert.equal((await captionEntry(external)).usageCount, 0, "A new external caption must start at zero references");
      assert.deepEqual([sha(await fsp.readFile(a.filePath)), sha(await fsp.readFile(b.filePath))], originalHashes, "Caption CRUD modified source project bytes");
      await closeManager(window);
      return { edit: true, delete: true, externalAdd: true, noReimport: true, projectBytesUnchanged: true };
    });
    await check("Categories combine with search, persist assignments and preserve captions when deleted", async () => {
      await openManager(window);
      const all = `${testid("category-tab")}[data-category-id="all"]`;
      const unclassified = `${testid("category-tab")}[data-category-id="unclassified"]`;
      await click(window, unclassified);
      await waitFor(window, `qa('${testid("entry")}').length===3`, "Captions without a category should appear in 未分类");
      for (const name of ["吃饭", "运动"]) {
        await click(window, testid("category-add"));
        await fill(window, testid("category-name"), name);
        await click(window, testid("category-save"));
        await waitFor(window, `qa('${testid("category-tab")}').some(n=>n.textContent.includes(${JSON.stringify(name)}))`, `Category ${name} was not created`);
      }
      const eating = await categorySelector(window, "吃饭");
      const sport = await categorySelector(window, "运动");
      const eatingId = await evaluate(window, `return q(${JSON.stringify(eating)}).dataset.categoryId;`);
      const sportId = await evaluate(window, `return q(${JSON.stringify(sport)}).dataset.categoryId;`);
      await click(window, all);
      let entry = await entrySelector(window, external);
      await assignCategory(window, `${entry} ${testid("category-select")}`, eatingId);
      await click(window, eating);
      await waitFor(window, `qa('${testid("entry")}').length===1`, "Assigned caption is missing from 吃饭");
      await fill(window, testid("search"), "没有这句话");
      await waitFor(window, `qa('${testid("entry")}').length===0`, "Search did not combine with category filter");
      await fill(window, testid("search"), "奔赴山海");
      await waitFor(window, `qa('${testid("entry")}').length===1`, "Search did not find caption within selected category");
      await fill(window, testid("search"), "");
      entry = await entrySelector(window, external);
      await assignCategory(window, `${entry} ${testid("category-select")}`, sportId);
      await waitFor(window, `qa('${testid("entry")}').length===0`, "Moving caption left it in old category");
      await click(window, sport);
      await waitFor(window, `qa('${testid("entry")}').length===1`, "Moving caption did not populate new category");
      await click(window, testid("category-rename"));
      await fill(window, testid("category-name"), "网球");
      await click(window, testid("category-save"));
      await waitFor(window, `qa('${testid("category-tab")}').some(n=>n.textContent.includes('网球'))`, "Renamed category was not displayed");
      assert.equal(await evaluate(window, `return q(${JSON.stringify(sport)}).dataset.categoryId;`), sportId, "Renaming should preserve category identity");
      await closeManager(window); await openManager(window);
      await waitFor(window, `qa('${testid("entry")}').length===3`, "All captions did not reload after reopening");
      entry = await entrySelector(window, external);
      assert.deepEqual(await evaluate(window, `const s=q(${JSON.stringify(`${entry} ${testid("category-select")}`)});return {id:s.value,label:s.selectedOptions[0]?.textContent};`), { id: sportId, label: "网球" }, "Category assignment/renamed label did not persist");
      await click(window, await categorySelector(window, "网球"));
      await capture(window, "01b-category-renamed-filter.png");
      await click(window, `${await entrySelector(window, external)} ${testid("edit")}`);
      assert.equal(await evaluate(window, `return q('${testid("category-delete")}').disabled;`), true, "Deleting a category must not discard an open caption edit");
      await clickText(window, ".caption-library-form button", "取消");
      await click(window, testid("category-delete"));
      await click(window, testid("category-confirm-delete"));
      await waitFor(window, `!qa('${testid("category-tab")}').some(n=>n.textContent.includes('网球')) && qa('${testid("entry")}').length===3`, "Deleting category should retain its captions in 未分类");
      entry = await entrySelector(window, external);
      assert.equal(await evaluate(window, `return q(${JSON.stringify(`${entry} ${testid("category-select")}`)}).selectedOptions[0]?.textContent;`), "未分类");
      assert.deepEqual([sha(await fsp.readFile(a.filePath)), sha(await fsp.readFile(b.filePath))], originalHashes, "Category changes modified source projects");
      await closeManager(window);
      return { created: ["吃饭", "运动"], renamed: "网球", combinedSearch: true, reassignment: true, persists: true, deleteKeepsCaptions: true, projectBytesUnchanged: true };
    });
    await check("Light and black-gold manager remains usable at a short viewport", async () => {
      const store = await request("creation/caption-library");
      for (let index = 0; index < 18; index += 1) await request("creation/caption-library", { text: `滚动验收文案 ${index + 1}\n第二行内容`, libraryId: store.libraryId });
      window.setSize(1100, 720); await pause(200);
      const backgrounds = [];
      const compactRows = [];
      for (const theme of ["light", "dark"]) {
        const current = await evaluate(window, "return document.documentElement.dataset.uiTheme;");
        if (current !== theme) await click(window, ".morrow-ui-theme-toggle");
        await openManager(window);
        await waitFor(window, `qa('${testid("entry")}').length===21`, "Scroll fixture captions not listed");
        const geometry = await evaluate(window, `const d=q('${testid("dialog")}');const f=q('${testid("footer")}');const l=d.querySelector('.caption-library-list');const dr=d.getBoundingClientRect(),fr=f.getBoundingClientRect();return {top:dr.top,bottom:dr.bottom,footerBottom:fr.bottom,viewport:innerHeight,scrollHeight:l.scrollHeight,clientHeight:l.clientHeight,background:getComputedStyle(d).backgroundColor,bodyOverflow:document.documentElement.scrollWidth>innerWidth};`);
        assert.ok(geometry.top >= 0 && geometry.bottom <= geometry.viewport + 1, JSON.stringify(geometry));
        assert.ok(geometry.footerBottom <= geometry.viewport + 1, "Modal footer is clipped");
        assert.ok(geometry.scrollHeight > geometry.clientHeight, "Long caption list cannot scroll");
        compactRows.push({ theme, ...await assertCompactRows(window, `${theme} manager`) });
        backgrounds.push(geometry.background);
        await capture(window, `02-manager-${theme}-short.png`); await closeManager(window);
      }
      assert.notEqual(backgrounds[0], backgrounds[1], "Caption manager does not follow light/dark mode");
      window.setSize(1920, 1080); await pause(200);
      return { viewport: "1100x720", modes: ["light", "dark"], scrollable: true, footerVisible: true, compactRows };
    });
    await check("New project autosaves and published posts collect distinct captions without manual actions", async () => {
      const name = "caption-customer-new";
      const text = "一桌春意 🍀\n𝑺𝒑𝒓𝒊𝒏𝒈";
      const editor = ".moments-content-editor textarea";
      const savedRows = (count) => waitFor(window, `scope.querySelector('.project-save-status.is-saved') && scope.querySelectorAll('.post-row').length===${count}`, "New project posts did not finish saving");
      await click(window, ".header-actions [aria-label=新建]");
      await waitFor(window, "scope.querySelector('.editor-scroll .field input')", "New project profile did not open");
      await fill(window, ".editor-scroll .field input", name);
      await clickText(window, ".editor-tabs button", "朋友圈内容");
      await fill(window, editor, text);
      await savedRows(1);
      assert.equal(await evaluate(window, `return !!q('${testid("dialog")}');`), false, "Automatic collection must not interrupt editing");
      await openManager(window);
      await click(window, `${testid("category-tab")}[data-category-id="unclassified"]`);
      await fill(window, testid("search"), "一桌春意");
      const row = await entrySelector(window, text);
      const collected = await captionEntry(text);
      assert.equal(collected.categoryId, "");
      await capture(window, "02a-new-project-auto-caption.png");
      await closeManager(window);

      await clickText(window, ".editor-scroll .section-heading button", "新建");
      await fill(window, editor, `  ${text}  `);
      await click(window, ".publish-action");
      await savedRows(2);
      const saved = (await request("creation/projects")).find((item) => item.projectName === name);
      assert.ok(saved, "New managed project was not persisted");
      const source = await fsp.readFile(saved.filePath);
      assert.deepEqual(JSON.parse(source).posts.map((post) => post.text.trim()), [text, text]);
      await openManager(window);
      await fill(window, testid("search"), "一桌春意");
      assert.equal(await evaluate(window, `return qa('${testid("entry")}').length;`), 1, "Repeated post added a second caption");
      assert.equal(await entrySelector(window, text), row, "Repeated post replaced the existing caption");
      await click(window, `${row} ${testid("delete")}`);
      await click(window, testid("confirm-delete"));
      await waitFor(window, `!q('${testid("entry")}')`, "Auto-collected caption was not deleted");
      await closeManager(window);
      assert.equal(sha(await fsp.readFile(saved.filePath)), sha(source), "Deleting an auto-collected caption rewrote project content");
      await click(window, ".header-actions .theme-switch");
      await savedRows(2);
      await openManager(window);
      await waitFor(window, `qa('${testid("entry")}').length===21`, "Reopening after a metadata save resurrected removed captions");
      assert.equal(await evaluate(window, `return qa('${testid("text")}').some(n=>n.textContent===${JSON.stringify(text)});`), false);
      await closeManager(window);
      return { autosaved: true, unclassified: true, duplicatePosts: 2, uniqueCaptions: 1, deletedStaysDeleted: true };
    });
    await click(window, "[aria-label=项目管理]");
    await waitFor(window, "scope.querySelector('[data-project-id=caption-customer-a]')", "Saved fixture project did not appear");
    await click(window, '[data-project-id="caption-customer-a"] .library-project-actions button');
    await waitFor(window, "scope.querySelectorAll('.post-row').length===4", "Source project did not load");
    await click(window, '[aria-label="返回主页"]');
    await waitFor(window, "scope.querySelector('.timeline-item[data-post-id=caption-customer-a-0]')", "Personal homepage did not open");
    await check("Timeline right-click explicitly restores an edited-away caption and reports duplicates", async () => {
      assert.ok(!(await request("creation/caption-library")).entries.some((entry) => entry.text === common));
      for (const expected of ["已添加到文案库", "已收录"]) {
        await click(window, '.timeline-item[data-post-id="caption-customer-a-0"]', "right");
        await waitFor(window, "scope.querySelector('.post-copy-context-menu')", "Timeline context menu did not open");
        await clickText(window, ".post-copy-context-menu [role=menuitem]", "将配文添加到文案库");
        await waitFor(window, `scope.querySelector('.toast')?.textContent.includes(${JSON.stringify(expected)})`, `Missing feedback: ${expected}`);
      }
      const store = await request("creation/caption-library");
      assert.equal(store.entries.filter((entry) => entry.text === common).length, 1);
      await capture(window, "03-timeline-collected.png");
      return { nativeMouseContextMenu: true, duplicateCount: 1 };
    });
    await check("Editor picker copies exact multiline emoji/fancy text and keeps the library independent", async () => {
      const usageBefore = (await captionEntry(external)).usageCount || 0;
      window.setSize(1100, 720); await pause(200);
      const compactRows = [];
      for (const theme of ["light", "dark"]) {
        if (await evaluate(window, "return document.documentElement.dataset.uiTheme;") !== theme) await click(window, ".morrow-ui-theme-toggle");
        await click(window, testid("open"));
        await waitFor(window, `qa('${testid("entry")}').length===22`, "Editor picker did not load all captions");
        compactRows.push({ theme, ...await assertCompactRows(window, `${theme} picker`) });
        await capture(window, `04-picker-${theme}-short.png`);
        if (theme === "light") await closeManager(window);
      }
      await fill(window, testid("search"), "奔赴山海");
      const selectedEntry = await entrySelector(window, external);
      const longText = await evaluate(window, `const n=q(${JSON.stringify(selectedEntry)});const text=n.querySelector('${testid("text")}');return {title:text.title||text.closest('[title]')?.title||n.title,clipped:text.scrollWidth>text.clientWidth,ellipsis:getComputedStyle(text).textOverflow};`);
      assert.equal(longText.title, external, "Full original text must be available on hover");
      assert.equal(longText.clipped, true, "Long multiline caption must remain visually compact");
      assert.equal(longText.ellipsis, "ellipsis", "Long caption must indicate truncation");
      await click(window, `${selectedEntry} ${testid("edit")}`);
      assert.equal(await evaluate(window, `return q('${testid("form-text")}').value;`), external, "Editing a compact row must preserve the full source text");
      await clickText(window, ".caption-library-form button", "取消");
      await click(window, `${await entrySelector(window, external)} ${testid("select")}`);
      await waitFor(window, `!q('${testid("dialog")}') && scope.querySelector('.moments-content-editor textarea')?.value===${JSON.stringify(external)}`, "Selected caption was changed or not applied");
      await waitUntil(async () => (await captionEntry(external)).usageCount === usageBefore + 1, "Successfully saved caption application did not add exactly one reference");
      assert.equal(JSON.parse(await fsp.readFile(a.filePath, "utf8")).posts.find((post) => post.id === "caption-customer-a-0")?.text, external, "Usage was recorded before the selected caption was saved in the project");
      // Discard the edit before the autosave fires. A saved edit is a new
      // caption, but a transient draft must not be harvested on input.
      await fill(window, ".moments-content-editor textarea", `${external}\n客户独有的新一句`);
      await fill(window, ".moments-content-editor textarea", external);
      await pause(550);
      const store = await request("creation/caption-library");
      assert.ok(store.entries.some((entry) => entry.text === external));
      assert.ok(!store.entries.some((entry) => entry.text.includes("客户独有的新一句")));
      window.setSize(1920, 1080); await pause(200);
      await capture(window, "04-editor-selected.png");
      return { exactText: external, editingAppliedTextDoesNotEditLibrary: true, compactRows, fullTextHover: true, fullTextEdit: true, savedUsageIncrement: 1 };
    });
    await check("Failed saves and cancelled selection do not count; successful retry counts once", async () => {
      await pause(1000);
      const before = (await captionEntry(fancy)).usageCount || 0;
      assert.equal(before, 1, "Later edits/reopens must not recalculate the one-time historical baseline");
      const beforePost = JSON.parse(await fsp.readFile(a.filePath, "utf8")).posts.find((post) => post.id === "caption-customer-a-0")?.text;
      await click(window, testid("open"));
      await waitFor(window, `q('${testid("search")}')`, "Cancellation picker did not open");
      await closeManager(window);
      assert.equal((await captionEntry(fancy)).usageCount || 0, before, "Opening/cancelling the picker counted a reference");
      await click(window, testid("open"));
      await waitFor(window, `qa('${testid("entry")}').length===22`, "Failure picker did not load");
      await fill(window, testid("search"), "收藏快乐");
      failManagedSaves = 1;
      await click(window, `${await entrySelector(window, fancy)} ${testid("select")}`);
      await waitFor(window, `q('${testid("dialog")}')?.textContent.includes('本次项目保存失败')`, "Save failure must remain in picker with actionable feedback");
      assert.equal(rejectedManagedSaves, 1, "Expected isolated save failure was not exercised");
      assert.equal((await captionEntry(fancy)).usageCount || 0, before, "Failed project save counted a reference");
      assert.equal(JSON.parse(await fsp.readFile(a.filePath, "utf8")).posts.find((post) => post.id === "caption-customer-a-0")?.text, beforePost, "Failed save changed persisted project content");
      await capture(window, "05a-caption-save-failure.png");
      await click(window, `${await entrySelector(window, fancy)} ${testid("select")}`);
      await waitFor(window, `!q('${testid("dialog")}')`, "Successful save retry did not close picker");
      await waitUntil(async () => (await captionEntry(fancy)).usageCount === before + 1, "Successful save retry should add one reference");
      assert.equal(JSON.parse(await fsp.readFile(a.filePath, "utf8")).posts.find((post) => post.id === "caption-customer-a-0")?.text, fancy);
      return { historicalBaseline: 1, cancelledIncrement: 0, failedSaveIncrement: 0, successfulRetryIncrement: 1, resultingUsageCount: 2 };
    });
    await check("Usage retries after a statistics failure without resaving or double counting", async () => {
      const before = (await captionEntry(common)).usageCount || 0;
      const beforeEvents = await evaluate(window, "return window.__captionQaUsageRequests.length;");
      await click(window, testid("open"));
      await waitFor(window, `qa('${testid("entry")}').length===22`, "Statistics retry picker did not load");
      await fill(window, testid("search"), common);
      failUsageRequests = 1;
      await click(window, `${await entrySelector(window, common)} ${testid("select")}`);
      await waitFor(window, `q('${testid("dialog")}')?.textContent.includes('文案已保存，引用次数尚未同步')`, "Statistics failure should explain that content is already saved");
      assert.equal(failUsageRequests, 0, "Expected statistics failure was not exercised");
      const pendingUsage = await evaluate(window, "return JSON.parse(localStorage.getItem('morrow.caption-library.pending-usage.v1')||'[]');");
      assert.equal(pendingUsage.length, 1, "A successful new selection should retain exactly one pending usage event");
      assert.equal(pendingUsage[0].historyVersion, 1, "New usage events must be distinguishable from receipts included in the historical snapshot");
      const savedAfterApply = await fsp.readFile(a.filePath);
      assert.equal(JSON.parse(savedAfterApply).posts.find((post) => post.id === "caption-customer-a-0")?.text, common);
      await closeManager(window);
      await openManager(window);
      await waitUntil(async () => (await captionEntry(common)).usageCount === before + 1, "Queued usage did not retry after reopening library");
      const requests = await evaluate(window, `return window.__captionQaUsageRequests.slice(${beforeEvents});`);
      const event = requests.find((item) => item.payload.eventId);
      assert.ok(event, "Usage event identifier was not observed");
      assert.ok(requests.filter((item) => item.payload.eventId === event.payload.eventId).length >= 2, "Retry must reuse the persisted event ID");
      const replay = await request(event.url.replace("/api/morrow/", ""), event.payload);
      assert.equal(replay.duplicate, true, "Replaying a successful usage event must be idempotent");
      assert.equal((await captionEntry(common)).usageCount, before + 1);
      assert.equal(sha(await fsp.readFile(a.filePath)), sha(savedAfterApply), "Statistics retry resaved the project");
      await capture(window, "05b-caption-usage-recovered.png");
      await closeManager(window);
      return { deferredUsageRecovered: true, sameEventRetried: true, duplicateIgnored: true, projectNotResaved: true };
    });
    await check("Real Planner and content-library advertisement editors count only their saved target", async () => {
      window.setSize(1440, 900); await pause(200);
      await clickText(window, ".morrow-global-navigation button", "发布工作台");
      await waitFor(window, "document.querySelector('.planner-editor .moments-content-editor textarea')", "Actual Planner editor did not open");
      await pause(300);
      const beforePlanner = (await captionEntry(external)).usageCount || 0;
      await click(window, `.planner-editor ${testid("open")}`);
      await waitFor(window, `qa('${testid("entry")}').length===22`, "Planner caption picker did not load");
      await fill(window, testid("search"), "奔赴山海");
      const readsDuringSave = (async () => {
        const errors = [];
        for (let attempt = 0; attempt < 20; attempt += 1) {
          try { await request("creation/caption-library"); } catch (error) { errors.push(error.message); }
          await pause(15);
        }
        return errors;
      })();
      await click(window, `${await entrySelector(window, external)} ${testid("select")}`);
      assert.deepEqual(await readsDuringSave, [], "Saving Planner content briefly made the active Library unavailable to caption readers");
      await waitFor(window, `!q('${testid("dialog")}') && document.querySelector('.planner-editor textarea')?.value===${JSON.stringify(external)}`, "Planner did not save the selected caption");
      await waitUntil(async () => (await captionEntry(external)).usageCount === beforePlanner + 1, "Planner's successful save did not count once");
      const plannerState = (await request("library")).state.planner;
      const asset = plannerState.assets.find((item) => item.text === external);
      assert.ok(asset, "Planner reference was counted before content reached the persisted Library");
      await capture(window, "05c-planner-caption-saved.png");
      await clickText(window, ".morrow-global-navigation button", "朋友圈内容库");
      await waitFor(window, "document.querySelector('.library-sidebar-nav > button')", "Content Library navigation did not open");
      await pause(400);
      await evaluate(window, "window.__captionQaAllInitial=document.querySelector('.library-sidebar-nav > button:first-child');window.__captionQaAllEvents=[];for(const kind of ['pointerdown','pointerup','click'])document.addEventListener(kind,e=>window.__captionQaAllEvents.push({kind,text:e.target.textContent?.slice(0,80),initial:e.target===window.__captionQaAllInitial,connected:window.__captionQaAllInitial.isConnected}),true);");
      await click(window, ".library-sidebar-nav > button:first-child");
      await waitFor(window, "document.querySelector('.library-sidebar-nav > button:first-child')?.classList.contains('active')", "Content Library did not keep the explicitly selected All scope", 5000);
      await waitFor(window, "document.querySelector('.library-item footer button')", "Content Library did not display the saved asset");
      await click(window, ".library-item footer button");
      await waitFor(window, "document.querySelector('.library-content-editor .editor-content-type-field select')", "Content Library editor did not open");
      await assignCategory(window, ".library-content-editor .editor-content-type-field select", "ad");
      await waitFor(window, "document.querySelector('.editor-ad-copy-tabs .add')", "Advertisement copy editor did not appear");
      await click(window, ".editor-ad-copy-tabs .add");
      const beforeAd = (await captionEntry(fancy)).usageCount || 0;
      await click(window, `.library-content-editor ${testid("open")}`);
      await waitFor(window, `qa('${testid("entry")}').length===22`, "Advertisement caption picker did not load");
      await fill(window, testid("search"), "收藏快乐");
      await click(window, `${await entrySelector(window, fancy)} ${testid("select")}`);
      await waitFor(window, `!q('${testid("dialog")}') && document.querySelector('.library-content-editor textarea')?.value===${JSON.stringify(fancy)}`, "Advertisement's selected copy variant did not save");
      await waitUntil(async () => (await captionEntry(fancy)).usageCount === beforeAd + 1, "Advertisement successful save did not count once");
      const savedAd = (await request("library")).state.planner.assets.find((item) => item.id === asset.id);
      assert.equal(savedAd.copyVariants[1]?.text, fancy, "The second advertisement copy was not persisted");
      assert.equal(savedAd.copyVariants[0]?.text, external, "Selecting the second variant overwrote the first copy");
      assert.equal(savedAd.text, external, "Selecting a secondary copy overwrote the primary text");
      await capture(window, "05d-ad-variant-caption-saved.png");
      await clickText(window, ".library-content-editor .editor-head-actions button", "关闭");
      return { plannerIncrement: 1, persistedLibraryAsset: true, concurrentLibraryReads: 20, secondaryAdVariantIncrement: 1, primaryVariantUnchanged: true };
    });
    await check("Per-category sorting combines search and remembers independent stable orders", async () => {
      const base = await request("creation/caption-library");
      const eating = base.categories.find((category) => category.name === "吃饭");
      assert.ok(eating);
      const fixtures = [];
      for (const letter of ["甲", "乙", "丙", "丁"]) {
        fixtures.push((await request("creation/caption-library", { text: `排序夹具·${letter}`, categoryId: eating.id, libraryId: base.libraryId })).entry);
        await pause(15);
      }
      for (const index of [0, 1, 1, 1, 2]) {
        await request(`creation/caption-library/${fixtures[index].id}/usage`, { libraryId: base.libraryId, eventId: `sort-fixture-${index}-${Date.now()}-${Math.random().toString(36).slice(2)}` });
        await pause(15);
      }
      const ids = fixtures.map((entry) => entry.id);
      const stored = await request("creation/caption-library");
      const originalOrder = stored.entries.filter((entry) => ids.includes(entry.id)).map((entry) => entry.id);
      const expectedMostUsed = [ids[1], ...originalOrder.filter((id) => id === ids[0] || id === ids[2]), ids[3]];
      await openManager(window);
      await waitFor(window, `q('${testid("sort")}')`, "Caption sort control missing");
      const all = `${testid("category-tab")}[data-category-id="all"]`;
      const unclassified = `${testid("category-tab")}[data-category-id="unclassified"]`;
      const eatingTab = await categorySelector(window, "吃饭");
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "most-used", "Default sort must be most referenced");
      await assignCategory(window, testid("sort"), "newest");
      await click(window, unclassified);
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "most-used", "Unclassified must have an independent default");
      await assignCategory(window, testid("sort"), "recently-used");
      await click(window, eatingTab);
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "most-used");
      const order = () => evaluate(window, `return qa('${testid("entry")}').map(n=>n.dataset.captionId);`);
      assert.deepEqual(await order(), expectedMostUsed);
      for (const [index, count] of [1, 3, 1, 0].entries()) {
        assert.match(await evaluate(window, `return q('${testid("entry")}[data-caption-id="${ids[index]}"] ${testid("usage-count")}').textContent;`), new RegExp(`引用\\s*${count}\\s*次`));
      }
      await assignCategory(window, testid("sort"), "recently-used");
      assert.deepEqual(await order(), [ids[2], ids[1], ids[0], ids[3]]);
      await assignCategory(window, testid("sort"), "newest");
      assert.deepEqual(await order(), [...ids].reverse());
      await assignCategory(window, testid("sort"), "original");
      assert.deepEqual(await order(), originalOrder);
      await assignCategory(window, testid("sort"), "most-used");
      assert.deepEqual(await order(), expectedMostUsed, "Equal usage counts must retain a stable original tie order");
      await fill(window, testid("search"), "排序夹具·乙");
      assert.deepEqual(await order(), [ids[1]], "Search must intersect category and preserve sorting");
      await fill(window, testid("search"), "");
      await assignCategory(window, testid("sort"), "original");
      await click(window, all);
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "newest");
      await closeManager(window); await openManager(window);
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "newest", "All-category preference was not persisted");
      await click(window, unclassified);
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "recently-used");
      await click(window, await categorySelector(window, "吃饭"));
      assert.equal(await evaluate(window, `return q('${testid("sort")}').value;`), "original");
      assert.deepEqual(await order(), originalOrder);
      await capture(window, "05c-caption-sort-and-count.png");
      await closeManager(window);
      return { counts: [1, 3, 1, 0], modes: ["most-used", "recently-used", "newest", "original"], stableTies: true, independentCategoryPreferences: true, reopenedPreferences: true, searchIntersection: true };
    });
    await check("Caption portal closes and yields to the actual license lock", async () => {
      await openManager(window);
      const captionZ = await evaluate(window, "return Number(getComputedStyle(q('.caption-library-backdrop')).zIndex);");
      await evaluate(window, "window.dispatchEvent(new CustomEvent('morrow:license-invalid',{detail:{license:{valid:false,reason:'expired',message:'隔离回归：授权已到期'},requestStartedAt:performance.timeOrigin+performance.now()}}));");
      await waitFor(window, `q('.morrow-license-lock-overlay') && !q('${testid("dialog")}')`, "Caption portal covered the license lock or remained open");
      const licenseZ = await evaluate(window, "return Number(getComputedStyle(q('.morrow-license-lock-overlay')).zIndex);");
      assert.ok(captionZ < licenseZ, `Caption ${captionZ} must remain below license ${licenseZ}`);
      await capture(window, "05-caption-yields-to-license.png");
      return { captionZ, licenseZ, captionClosed: true };
    });
    await check("Read-only published editor cannot apply captions", async () => {
      await window.loadURL(`${baseUrl}scripts/fixtures/caption-readonly.html`);
      await waitFor(window, `q('${testid("open")}')`, "Read-only editor fixture did not mount");
      assert.equal(await evaluate(window, `return q('${testid("open")}').matches(':disabled');`), true);
      await click(window, testid("open"), "left", true);
      assert.equal(await evaluate(window, `return Boolean(q('${testid("dialog")}'));`), false);
      assert.deepEqual(await evaluate(window, "return {changes:window.captionReadOnlyChanges,text:q('textarea').value};"), { changes: 0, text: "已发布的原文 🧩" });
      return { disabled: true, changes: 0 };
    });
    assert.deepEqual(escaped, [], "API request escaped the real isolated host");
    assert.deepEqual(evidence.consoleErrors, [], "Unexpected renderer console errors");
    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: error.message, stack: error.stack };
    if (window && !window.isDestroyed()) {
      evidence.saveDiagnostics = await evaluate(window, "const diff=(a,b,p='',out=[])=>{if(a===b)return out;if(a&&b&&typeof a==='object'&&typeof b==='object'){for(const key of new Set([...Object.keys(a),...Object.keys(b)])){if(key==='savedAt'||key==='purgeMediaFiles'||key==='smartFolders')continue;diff(a[key],b[key],p+'.'+key,out);}return out;}out.push({path:p,expected:a,persisted:b});return out;};return {allEvents:window.__captionQaAllEvents,initialConnected:window.__captionQaAllInitial?.isConnected,saves:window.__captionQaLibrarySaves?.slice(-8).map(x=>diff(x.expected,x.persisted).slice(0,35))};");
      evidence.consoleStacks = await evaluate(window, "return window.__captionQaConsoleStacks;");
      console.log('Save diagnostics', JSON.stringify(evidence.saveDiagnostics));
      await capture(window, "failure.png");
    }
    throw error;
  } finally {
    ipcMain.handle = originalIpcHandle;
    if (window && !window.isDestroyed()) window.destroy();
    await server.close();
    await fsp.writeFile(path.join(sandbox, "results.json"), JSON.stringify(evidence, null, 2));
    await fsp.writeFile(path.join(evidenceRoot, "latest-browser.json"), JSON.stringify({ sandbox, ok: Boolean(evidence.ok), tests: evidence.results.length }, null, 2));
  }
  console.log(JSON.stringify({ ok: true, sandbox, tests: evidence.results.length }, null, 2));
}

app.whenReady().then(run).then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1); });
