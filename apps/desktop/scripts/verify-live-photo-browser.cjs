const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const sharp = require('sharp');
const { createLivePhotoFixtures } = require('./lib/live-photo-fixtures.cjs');

const sourceRoot = path.resolve(__dirname, '..');
const testPort = Number(process.env.MORROW_LIVE_PHOTO_QA_PORT || 4187);
assert.ok([4177, 4187].includes(testPort), 'Use only the isolated development or QA Host');
const evidenceRoot = process.env.MORROW_LIVE_PHOTO_QA_DIR || path.resolve(sourceRoot, '../../data/qa/live-photo');
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, 'browser-'));
const dataRoot = path.join(sandbox, 'data');
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
app.setPath('userData', path.join(sandbox, 'electron-profile'));
fs.mkdirSync(path.join(sandbox, 'downloads'));
app.setPath('downloads', path.join(sandbox, 'downloads'));
app.on('window-all-closed', () => {});
const evidence = { sandbox, results: [], consoleErrors: [], operations: [] };
if (process.env.MORROW_LIVE_PHOTO_QA_FOCUS) evidence.focus = process.env.MORROW_LIVE_PHOTO_QA_FOCUS;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async()=>{const scope=document.querySelector('.morrow-creation-runtime')?.shadowRoot||document;const q=s=>document.querySelector(s)||scope.querySelector(s);const qa=s=>[...document.querySelectorAll(s),...(scope===document?[]:scope.querySelectorAll(s))];${code}})()`);
async function capture(window, name) { await fsp.writeFile(path.join(sandbox, name), (await window.webContents.capturePage()).toPNG()); }
async function waitFor(window, expression, message, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(100);
  }
  await capture(window, 'failure.png');
  evidence.failureUi = await evaluate(window, "return {document:document.body.innerText.slice(-12000),shadow:scope===document?'':scope.textContent.slice(-12000),events:window.__liveQaEvents||[]};");
  throw new Error(message);
}
async function waitUntil(predicate, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await pause(100); }
  throw new Error(message);
}
async function click(window, selector, button = 'left') {
  const point = await evaluate(window, `const selector=${JSON.stringify(selector)};for(let attempt=0;attempt<10;attempt++){const n=q(selector);if(!n)throw new Error('Missing '+selector);n.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const target=q(selector);if(!target?.isConnected)continue;const r=target.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);const hit=target.getRootNode().elementFromPoint(x,y);if(hit!==target&&!target.contains(hit))continue;return {x,y,disabled:target.matches(':disabled')};}throw new Error('No stable visible click target '+selector);`);
  assert.equal(point.disabled, false, `${selector} is disabled`);
  window.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
  window.webContents.sendInputEvent({ type: 'mouseDown', button, clickCount: 1, x: point.x, y: point.y });
  await pause(30);
  window.webContents.sendInputEvent({ type: 'mouseUp', button, clickCount: 1, x: point.x, y: point.y });
  await pause(100);
}
async function clickText(window, selector, text) {
  await evaluate(window, `const n=qa(${JSON.stringify(selector)}).find(n=>n.textContent.trim()===${JSON.stringify(text)});if(!n)throw new Error('Missing button '+${JSON.stringify(text)});n.dataset.liveQaTarget='true';`);
  await click(window, '[data-live-qa-target=true]');
  await evaluate(window, "qa('[data-live-qa-target]').forEach(n=>delete n.dataset.liveQaTarget);");
}
async function fill(window, selector, value) {
  await evaluate(window, `const n=q(${JSON.stringify(selector)});if(!n)throw new Error('Missing input '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(n.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(n,${JSON.stringify(value)});n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));n.dispatchEvent(new Event('change',{bubbles:true,composed:true}));`);
  await pause(100);
}
async function nativeDrop(window, selector, files) {
  const point = await evaluate(window, `const selector=${JSON.stringify(selector)};for(let attempt=0;attempt<10;attempt++){const n=q(selector);if(!n)throw Error('Missing drop target');n.scrollIntoView({block:'center',behavior:'instant'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const t=q(selector),b=t.getBoundingClientRect(),x=Math.round(b.left+b.width/2),y=Math.round(b.top+b.height/2),hit=t.getRootNode().elementFromPoint(x,y);if(hit===t||t.contains(hit))return {x,y};}throw Error('No stable drop target '+selector);`);
  window.webContents.debugger.attach('1.3');
  try { for (const type of ['dragEnter', 'dragOver', 'drop']) await window.webContents.debugger.sendCommand('Input.dispatchDragEvent', { type, ...point, data: { items: [], files, dragOperationsMask: 1 } }); }
  finally { window.webContents.debugger.detach(); }
}
async function hoverLive(window, name) {
  await waitFor(window, "q('.image-preview-live-photo video[data-live-photo-motion]')", 'Live Photo viewer missing');
  window.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
  await pause(150);
  const point = await evaluate(window, "const n=q('.image-preview-live-photo');const b=n.getBoundingClientRect();return {x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)};");
  window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
  await waitFor(window, "(()=>{const v=q('video[data-live-photo-motion]');return v&&!v.paused&&v.currentTime>.15&&v.videoWidth===320})()", 'Hover did not really decode and play the Live Photo', 30000);
  const playing = await evaluate(window, "const v=q('video[data-live-photo-motion]');return {currentTime:v.currentTime,width:v.videoWidth,height:v.videoHeight,readyState:v.readyState,src:v.currentSrc};");
  if (name) await capture(window, name);
  window.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
  await waitFor(window, "(()=>{const v=q('video[data-live-photo-motion]');return v?.paused&&v.currentTime===0})()", 'Leaving the image did not stop and reset motion');
  await click(window, '[aria-label="关闭大图预览"]');
  return playing;
}

async function run() {
  const nativePickerResults = [];
  const originalExecFile = childProcess.execFile;
  const realExecFileAsync = promisify(originalExecFile);
  {
    // Only the operating-system selection result is supplied. UI, images-pick,
    // extension validation, package import and Library saving remain production.
    // macOS's out-of-process NSOpenPanel is not exposed by AX in this QA session.
    const pickerBoundary = (...args) => originalExecFile(...args);
    pickerBoundary[promisify.custom] = async (file, args, options) => {
      if (path.basename(String(file)) === 'morrow-image-picker' && nativePickerResults.length) {
        assert.ok(String(file).startsWith(sourceRoot + path.sep) || String(file).startsWith(dataRoot + path.sep));
        const paths = nativePickerResults.shift(); evidence.plannerNativePickerMode = 'supplied OS selection result; real UI + Host picker/import/persistence';
        return { stdout: paths.join('\n') + '\n', stderr: '' };
      }
      return realExecFileAsync(file, args, options);
    };
    childProcess.execFile = pickerBoundary; syncBuiltinESMExports();
  }
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { createIsolatedLicenseService } = await import('./lib/isolated-license.mjs');
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, 'license'));
  const host = await import('../src/host/morrow-host.mjs');
  const creationHost = await import('../src/modules/creation-studio/host/creation-host.mjs');
  const main = host.createMorrowApiMiddleware({ licenseService }), creation = creationHost.createCreationApiMiddleware();
  const escaped = [], choices = [];
  let window;
  const server = await createServer({ root: sourceRoot, configFile: false, logLevel: 'error', plugins: [react(), { name: 'live-photo-isolated-host', configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      if (!String(req.url).startsWith('/api/')) return next();
      if (/\/(images-pick|moments-media-import|import-project-images|library-save)(?:\?|$)/.test(String(req.url))) {
        const end = res.end.bind(res);
        res.end = (chunk, ...args) => { try { const result = JSON.parse(String(chunk)); if (String(req.url).includes('/images-pick')) (evidence.pickerResponses ||= []).push(result); (evidence.apiResponses ||= []).push({ url: req.url, status: res.statusCode, error: result.error, images: result.images?.map(i => ({ src: typeof i === 'string' ? i : i.src, live: Boolean(i.livePhoto), extension: i.original?.extension })), media: result.media?.map(i => ({ src: i.src, live: Boolean(i.livePhoto), extension: i.original?.extension })), assets: result.state?.planner?.assets?.map(a => ({ id: a.id, text: a.text, images: a.images?.map(i => ({ src: typeof i === 'string' ? i : i.src, live: Boolean(i.livePhoto), extension: i.original?.extension })) })) }); } catch {} return end(chunk, ...args); };
      }
      Promise.resolve(main(req, res, () => creation(req, res, () => { escaped.push(req.url); res.statusCode = 404; res.end('{}'); }))).catch(error => { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); });
    });
  } }], server: { host: '127.0.0.1', port: testPort, strictPort: true } });
  await server.listen();
  const baseUrl = `http://127.0.0.1:${testPort}/`;
  const request = async (endpoint, body) => {
    const response = await fetch(baseUrl + 'api/morrow/' + endpoint, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json(); assert.ok(response.ok, `${endpoint}: ${JSON.stringify(result)}`); return result;
  };
  const check = async (name, fn) => {
    if (process.env.MORROW_LIVE_PHOTO_QA_FOCUS && !new RegExp(process.env.MORROW_LIVE_PHOTO_QA_FOCUS).test(name)) return;
    try { const detail = await fn(); evidence.results.push({ name, ok: true, detail }); console.log('PASS ' + name); }
    catch (error) { if (window && !window.isDestroyed()) { await capture(window, 'failure.png'); evidence.failureUi = await evaluate(window, "return {document:document.body.innerText.slice(-14000),shadow:scope===document?'':scope.textContent.slice(-9000),events:window.__liveQaEvents||[]};"); } throw error; }
  };
  const originalDialog = dialog.showOpenDialog, originalHandle = ipcMain.handle.bind(ipcMain);
  try {
    const fixtures = await createLivePhotoFixtures(path.join(sandbox, 'originals'));
    // Purely synthetic source identity inside MORROW's isolated QA directory;
    // no real source library, external application, or user media is accessed.
    for (const [index, key] of ['livp', 'libp', 'jpeg'].entries()) {
      const next = path.join(sandbox, 'SourceFixture.library', 'images', `SYNTHETICLIVE${index + 1}.info`, path.basename(fixtures[key].path));
      await fsp.mkdir(path.dirname(next), { recursive: true }); await fsp.rename(fixtures[key].path, next); fixtures[key].path = next;
    }
    const library = await request('library-create', { name: 'Live Photo隔离验收' });
    assert.ok(library.directory.startsWith(dataRoot + path.sep)); evidence.library = library.directory;
    const post = (id, text) => ({ id, text, images: [], datetime: '2026-12-12', manualOrder: 0, location: '', visibility: '公开', layoutMode: 'standard', likes: [], comments: [] });
    const project = (id, name, posts) => ({ schemaVersion: 8, projectId: id, projectName: name, createdAt: new Date().toISOString(), theme: 'light', profile: { nickname: name, avatar: '', cover: '', signature: '' }, posts });
    const projectA = project('live-photo-a', 'Live Photo 客户甲', [post('live-photo-post', 'Live Photo 混合原图验收')]);
    const projectB = project('live-photo-b', 'Live Photo 客户乙', [post('live-photo-b-post', '乙的既有内容')]);
    if (process.env.MORROW_LIVE_PHOTO_QA_FOCUS) projectA.posts[0].images = (await request('creation/import-project-images', { filePaths: [fixtures.livp.path, fixtures.libp.path, fixtures.jpeg.path] })).images;
    const savedA = await request('creation/save-project', { project: projectA });
    const savedB = await request('creation/save-project', { project: projectB });
    const readProject = async saved => JSON.parse(await fsp.readFile(saved.filePath, 'utf8'));
    dialog.showOpenDialog = async (...args) => { assert.ok(choices.length, 'Unexpected native picker'); (evidence.nativePickers ||= []).push(args.at(-1)); return choices.shift(); };
    ipcMain.handle = (channel, handler) => originalHandle(channel, async (...args) => {
      if (channel !== 'creation:desktop-invoke') return handler(...args);
      const [, operation, payload] = args;
      if (operation === 'capturePreviewPixels') {
        const sample = await evaluate(window, `const n=qa('[data-morrow-capture-node]').find(n=>n.dataset.morrowCaptureNode===${JSON.stringify(payload.captureNodeId)});return {videos:n?.querySelectorAll('video[data-live-photo-motion]').length||0,images:n?.querySelectorAll('img').length||0,visibleLiveBadges:[...n?.querySelectorAll('.moments-live-photo-badge')||[]].filter(b=>getComputedStyle(b).display!=='none').length};`);
        assert.equal(sample.videos, 0, 'Live motion leaked into static preview capture');
        assert.equal(sample.visibleLiveBadges, 0, 'Live UI badge leaked into exported preview');
        (evidence.captures ||= []).push(sample);
      }
      try { const result = await handler(...args); evidence.operations.push({ operation, result: operation === 'deliveryFinish' ? result : { ok: true } }); return result; }
      catch (error) { evidence.operations.push({ operation, error: error.message }); throw error; }
    });
    window = new BrowserWindow({ width: 1680, height: 1080, show: false, webPreferences: { preload: path.join(sourceRoot, 'electron/preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    window.webContents.on('console-message', e => { if ((e.level === 'error' || e.level >= 3) && !e.message.includes('favicon.ico')) evidence.consoleErrors.push(e.message); });
    require('../electron/creation-desktop.cjs').registerCreationDesktopBridge({ baseUrl, getMainWindow: () => window, creationHost, requireValidLicense: () => host.requireValidMorrowLicense(licenseService) });
    const launchSimulator = async () => {
      await window.loadURL(baseUrl);
      await waitFor(window, "q('.morrow-launch-screen')||q('[aria-label=项目管理]')||q('.morrow-global-navigation')", 'App did not initialize');
      if (await evaluate(window, "return !!q('.morrow-launch-screen');")) await clickText(window, '.morrow-launch-screen button', '朋友圈模拟器独立编辑朋友圈、发布页与个人主页预览');
      else if (!await evaluate(window, "return !!q('[aria-label=项目管理]');")) await clickText(window, '.morrow-global-navigation button', '朋友圈模拟器');
      await waitFor(window, "q('[aria-label=项目管理]')", 'Simulator did not initialize');
      await evaluate(window, "window.__liveQaEvents=[];for(const root of [document,scope])for(const kind of ['dragenter','dragover','drop'])root.addEventListener(kind,e=>window.__liveQaEvents.push({kind,target:String(e.target.className),editor:Boolean(document.querySelector('.library-content-editor')),types:[...e.dataTransfer.types],items:[...e.dataTransfer.items].map(i=>({kind:i.kind,type:i.type})),files:[...e.dataTransfer.files].map(f=>({name:f.name,type:f.type}))}),true);document.addEventListener('click',e=>{if(e.target.closest?.('.editor-head-actions'))window.__liveQaEvents.push({kind:'editor-head-click',text:e.target.textContent})},true);new MutationObserver(()=>{const t=q('.toast');if(t&&!window.__liveQaEvents.some(e=>e.kind==='toast'&&e.text===t.textContent))window.__liveQaEvents.push({kind:'toast',text:t.textContent})}).observe(scope,{childList:true,subtree:true,characterData:true});");
    };
    const openProject = async (name, count) => {
      await click(window, '[aria-label=项目管理]');
      await waitFor(window, `qa('.library-project').some(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)})`, 'Project missing ' + name);
      await evaluate(window, `qa('.library-project').find(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)}).querySelector('.library-project-actions button').dataset.qaOpen='true';`);
      await click(window, '[data-qa-open=true]');
      await waitFor(window, `!q('.library-overlay')&&qa('.post-row').length===${count}`, 'Project did not open ' + name); await pause(700);
    };
    const save = async () => { await click(window, '.publish-action'); await waitFor(window, "!q('[aria-label=保存项目]')?.disabled", 'Save busy'); await click(window, '[aria-label=保存项目]'); await pause(700); };
    const dismissNotice = async () => { if (await evaluate(window, "return !!q('[data-testid=moments-duplicate-dismiss]');")) await click(window, '[data-testid=moments-duplicate-dismiss]'); };
    await launchSimulator(); await openProject(projectA.projectName, 1);

    if (process.env.MORROW_LIVE_PHOTO_REFRESH_ONLY === '1') {
      await check('Isolated 4177 Vite development page loads and refreshes the real application', async () => {
        await window.webContents.reload(); await waitFor(window, "q('[aria-label=项目管理]')||q('.morrow-launch-screen')", 'Application did not recover after refresh');
        if (await evaluate(window, "return !!q('.morrow-launch-screen');")) await clickText(window, '.morrow-launch-screen button', '朋友圈模拟器独立编辑朋友圈、发布页与个人主页预览');
        await openProject(projectA.projectName, 1); await capture(window, 'dev-4177-refreshed.png');
        assert.deepEqual(evidence.consoleErrors, []); return { port: testPort, realApplicationRefreshed: true, library: library.directory, consoleErrors: [] };
      });
      evidence.completedAt = new Date().toISOString(); evidence.ok = true; return;
    }

    await check('Native picker and native drops accept LIVP, LIBP and JPEG as static image tiles', async () => {
      choices.push({ canceled: false, filePaths: [fixtures.livp.path] }); await click(window, '.moments-content-image-add');
      await waitFor(window, "qa('.moments-content-image-tile').length===1", 'Native picker did not import LIVP', 45000);
      await nativeDrop(window, '.moments-content-image-add', [fixtures.libp.path, fixtures.jpeg.path]);
      await waitFor(window, "qa('.moments-content-image-tile').length===3", 'Native drag did not import LIBP and JPEG', 45000); await dismissNotice();
      await waitFor(window, "qa('.moments-content-image-tile img').every(n=>n.complete&&n.naturalWidth>0)", 'Static posters failed');
      const tiles = await evaluate(window, "return {count:qa('.moments-content-image-tile').length,posters:qa('.moments-content-image-tile img').length,videos:qa('.moments-content-editor video').length};");
      const badges = await evaluate(window, "return qa('.moments-content-editor .moments-live-photo-badge').map(b=>{const r=b.getBoundingClientRect(),t=b.closest('.moments-content-image-tile').getBoundingClientRect();return {width:r.width,height:r.height,tileWidth:t.width,tileHeight:t.height}});");
      for (const badge of badges) { assert.ok(badge.width < badge.tileWidth / 2); assert.ok(badge.height < badge.tileHeight / 2); }
      assert.equal(tiles.posters, 3); assert.equal(tiles.videos, 0); await save();
      const images = (await readProject(savedA)).posts.find(p => p.id === 'live-photo-post').images;
      assert.equal(images.length, 3);
      for (let i = 0; i < 2; i++) { assert.equal(images[i].mediaType, 'live-photo'); assert.ok(images[i].livePhoto?.video?.hash); assert.equal(images[i].original.sha256, sha(fixtures[i ? 'libp' : 'livp'].bytes)); assert.equal(images[i].original.storage, 'external'); assert.ok(!images[i].original.ref); }
      assert.ok(!images[2].livePhoto); await capture(window, '01-mixed-static-layout.png');
      return { ...tiles, badges, originalExtensions: images.map(image => image.original.extension) };
    });
    await check('Full image hover really plays H.264 and pointer leave returns to the poster', async () => {
      await click(window, '.moments-content-image-tile'); const playback = await hoverLive(window, '02-live-hover-playing.png');
      const range = await fetch(playback.src, { headers: { Range: 'bytes=0-15' } });
      assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 16); assert.match(range.headers.get('content-type'), /video\/mp4/);
      await click(window, '.moments-content-image-tile:nth-child(3)');
      await waitFor(window, "q('.image-preview-lightbox-image')?.naturalWidth>0", 'Ordinary JPEG did not open as a static image');
      assert.equal(await evaluate(window, "return !!q('video[data-live-photo-motion]');"), false); await click(window, '[aria-label="关闭大图预览"]');
      return { ...playback, rangeStatus: range.status, ordinaryJpegStaysStatic: true };
    });
    await check('Saving and reopening the real app retains live metadata and playback', async () => {
      await launchSimulator(); await openProject(projectA.projectName, 1);
      assert.equal(await evaluate(window, "return qa('.moments-content-image-tile').length;"), 3);
      await click(window, '.moments-content-image-tile'); return hoverLive(window, '03-reopened-live-photo.png');
    });
    await check('Copying the post to another project preserves the original package and motion', async () => {
      if (await evaluate(window, "return !!q('[aria-label=返回主页]');")) await click(window, '[aria-label=返回主页]');
      await waitFor(window, "q('.timeline-screen [data-post-id=live-photo-post]')", 'Homepage post missing');
      await click(window, '[data-post-id=live-photo-post]', 'right');
      await waitFor(window, "q('.post-copy-context-menu [role=menuitem]')", 'Post context menu missing');
      await click(window, '.post-copy-context-menu [role=menuitem]:first-child');
      await waitFor(window, "q('.post-copy-target input[value=live-photo-b]')", 'Copy target missing');
      await click(window, '.post-copy-target input[value=live-photo-b]'); await click(window, '.post-copy-dialog button[type=submit]');
      await waitFor(window, "!q('.post-copy-dialog')", 'Post copy did not finish');
      await waitUntil(async () => (await readProject(savedB)).posts.length === 2, 'Copy was not persisted');
      const copied = (await readProject(savedB)).posts.find(p => p.text === projectA.posts[0].text);
      assert.equal(copied.images[0].original.sha256, sha(fixtures.livp.bytes)); assert.ok(copied.images[0].livePhoto.video.hash);
      await openProject(projectB.projectName, 2);
      await evaluate(window, `const n=qa('.post-main').find(n=>n.querySelector('strong')?.textContent===${JSON.stringify(projectA.posts[0].text)});n.dataset.qaCopied='true';`);
      await click(window, '[data-qa-copied=true]');
      await waitFor(window, "qa('.moments-content-image-tile').length===3", 'Copied images did not load');
      await click(window, '.moments-content-image-tile'); const playback = await hoverLive(window);
      await openProject(projectA.projectName, 1); return { copiedImages: copied.images.length, playback };
    });
    await check('Simulator avatar and background accept Live packages and retain their sources after crop and reopen', async () => {
      await click(window, '.editor-tabs button:nth-child(2)');
      for (const [selector, key] of [['.avatar-uploader', 'livp'], ['.cover-uploader', 'libp']]) {
        await nativeDrop(window, selector, [fixtures[key].path]);
        await waitFor(window, "q('.crop-modal .crop-stage img')?.naturalWidth>0", 'Live profile poster did not open crop editor', 20000);
        await click(window, '.crop-confirm'); await waitFor(window, "!q('.crop-modal')", 'Profile crop did not finish');
      }
      await waitFor(window, "!q('[aria-label=保存项目]')?.disabled", 'Profile save busy'); await click(window, '[aria-label=保存项目]');
      await waitUntil(async () => (await readProject(savedA)).profile.avatarOriginalAsset?.original?.sha256, 'Profile live source was not persisted');
      const profile = (await readProject(savedA)).profile;
      for (const key of ['avatar', 'cover']) { assert.equal(profile[key + 'OriginalAsset'].original.sha256, sha(fixtures.livp.bytes)); assert.ok(profile[key + 'OriginalAsset'].livePhoto.video.hash); assert.equal(profile[key + 'OriginalAsset'].original.storage, 'external'); }
      await launchSimulator(); await openProject(projectA.projectName, 1); await click(window, '.editor-tabs button:nth-child(2)');
      await waitFor(window, "q('.avatar-uploader img')?.naturalWidth>0&&q('.cover-uploader img')?.naturalWidth>0", 'Saved profile posters did not reopen');
      await capture(window, '03b-profile-live-sources.png'); await click(window, '.editor-tabs button:first-child');
      return { avatarExtension: profile.avatarOriginalAsset.original.extension, coverExtension: profile.coverOriginalAsset.original.extension, bothWholePackageHashesRetained: true };
    });
    await check('Real UI delivery copies whole LIVP/LIBP bytes, keeps JPEG and produces static previews', async () => {
      const destination = path.join(sandbox, 'delivery'); await fsp.mkdir(destination);
      choices.push({ canceled: false, filePaths: [destination] });
      await click(window, '[data-testid=delivery-export]'); await waitFor(window, "q('[data-testid=delivery-options]')", 'Delivery template chooser missing');
      await click(window, '[data-testid=delivery-options-confirm]');
      await waitFor(window, "q('[data-testid=delivery-result]')", 'Delivery did not complete', 180000);
      const state = await evaluate(window, "const n=q('[data-testid=delivery-result]');return {status:n.dataset.status,text:n.innerText};");
      assert.equal(state.status, 'success', state.text);
      const output = evidence.operations.findLast(record => record.operation === 'deliveryFinish' && record.result?.directory)?.result.directory;
      assert.ok(output && output.startsWith(destination + path.sep)); evidence.outputDirectory = output;
      assert.equal(sha(await fsp.readFile(path.join(output, '4-头像背景图', '头像.livp'))), sha(fixtures.livp.bytes));
      assert.equal(sha(await fsp.readFile(path.join(output, '4-头像背景图', '背景图.libp'))), sha(fixtures.libp.bytes));
      const copies = [];
      for (const [index, key] of ['livp', 'libp', 'jpeg'].entries()) {
        const filename = `第一组${index + 1}${path.extname(fixtures[key].path)}`;
        const bytes = await fsp.readFile(path.join(output, '6-第一组', filename)); assert.equal(sha(bytes), sha(fixtures[key].bytes), filename + ' was transformed'); copies.push({ filename, bytes: bytes.length, sha256: sha(bytes) });
      }
      const previewNames = await fsp.readdir(path.join(output, '1-发布排版')); assert.equal(previewNames.length, 2);
      assert.ok(previewNames.some(name => name.startsWith('0-') && name.includes('长图')));
      const groupPreview = previewNames.find(name => name.startsWith('1-')); assert.ok(groupPreview.includes(projectA.posts[0].text));
      assert.equal(sha(await fsp.readFile(path.join(output, '1-发布排版', groupPreview))), sha(await fsp.readFile(path.join(output, '6-第一组', groupPreview))));
      for (const filename of previewNames) { const metadata = await sharp(path.join(output, '1-发布排版', filename)).metadata(); assert.equal(metadata.width, 1290); assert.ok(metadata.height > 2000); }
      assert.ok(evidence.captures.length >= 2); await capture(window, '04-live-delivery-success.png');
      await click(window, '[aria-label="关闭交付输出结果"]'); return { output, copies, previewNames, capturedStaticPreviews: evidence.captures.length };
    });
    await check('Broken Live Photo package gives a visible error without changing project images', async () => {
      const previous = sha(await fsp.readFile(savedA.filePath));
      await nativeDrop(window, '.moments-content-image-add', [fixtures.broken.path]);
      await waitFor(window, "qa('.toast,[role=alert],.error,.save-error,.editor-status').some(n=>/无法|损坏|无效|失败|不是|缺少|不支持/.test(n.textContent))", 'Invalid package did not show an understandable error');
      assert.equal(await evaluate(window, "return qa('.moments-content-image-tile').length;"), 3);
      assert.equal(sha(await fsp.readFile(savedA.filePath)), previous); await capture(window, '05-broken-live-package-error.png'); return { previousImagesIntact: true };
    });
    await check('Missing original Live packages produce a diagnostic and no completed delivery folder', async () => {
      const destination = path.join(sandbox, 'missing-source-delivery'); await fsp.mkdir(destination);
      for (const key of ['livp', 'libp']) await fsp.rename(fixtures[key].path, fixtures[key].path + '.held');
      try {
        choices.push({ canceled: false, filePaths: [destination] });
        await click(window, '[data-testid=delivery-export]'); await waitFor(window, "q('[data-testid=delivery-options]')", 'Missing-source template chooser missing');
        await click(window, '[data-testid=delivery-options-confirm]'); await waitFor(window, "q('[data-testid=delivery-result]')", 'Missing source did not finish with a diagnostic', 45000);
        const state = await evaluate(window, "const n=q('[data-testid=delivery-result]');return {status:n.dataset.status,text:n.innerText};");
        assert.equal(state.status, 'error', state.text); assert.match(state.text, /原图|来源|源文件/);
        assert.deepEqual(await fsp.readdir(destination), []); await capture(window, '05b-missing-live-source.png'); await click(window, '[aria-label="关闭交付输出结果"]');
        return { message: state.text, noFalseDeliverySuccess: true };
      } finally { for (const key of ['livp', 'libp']) await fsp.rename(fixtures[key].path + '.held', fixtures[key].path); }
    });
    await check('Annotated Live Photos never expose unmasked motion during hover', async () => {
      const protectedProject = await readProject(savedA); protectedProject.projectId = 'live-photo-protected'; protectedProject.projectName = 'Live Photo 隐私验收';
      protectedProject.posts[0].images[0].annotation = { schemaVersion: 1, privacy: { enabled: true, effect: 'pixelate', intensity: 18, regions: [{ id: 'privacy-test', x: .1, y: .1, width: .5, height: .5 }] }, text: [], highlights: [] };
      await request('creation/save-project', { project: protectedProject }); await openProject(protectedProject.projectName, 1);
      await click(window, '.moments-content-image-tile'); await waitFor(window, "q('.image-preview-live-hint')?.textContent.includes('已添加标注')", 'Live annotation warning missing');
      assert.equal(await evaluate(window, "return !!q('video[data-live-photo-motion]');"), false);
      assert.ok(await evaluate(window, "return !!q('.image-preview-live-photo .morrow-privacy-preview-image');"));
      await capture(window, '05c-live-annotation-stays-protected.png'); await click(window, '[aria-label="关闭大图预览"]'); await openProject(projectA.projectName, 1);
      return { unmaskedVideoElementAbsent: true, protectedStillVisible: true };
    });
    await check('Publishing workbench imports, saves and reopens Live Photos through the shared editor', async () => {
      await clickText(window, '.morrow-global-navigation button', '发布工作台');
      await waitFor(window, "document.querySelector('.planner-editor .moments-content-image-add')", 'Planner editor missing');
      await fill(window, '.planner-editor textarea', '发布工作台 Live Photo 验收');
      await waitUntil(async () => (await request('library')).state.planner.assets.some(asset => asset.text === '发布工作台 Live Photo 验收'), 'Planner caption did not persist before media import');
      await pause(300); nativePickerResults.push([fixtures.livp.path]);
      await click(window, '.planner-editor .moments-content-image-add');
      await waitFor(window, "document.querySelectorAll('.planner-editor .moments-content-image-tile').length===1", 'Planner native picker did not accept LIVP', 45000);
      await nativeDrop(window, '.planner-editor .moments-content-image-add', [fixtures.jpeg.path]);
      await waitFor(window, "document.querySelectorAll('.planner-editor .moments-content-image-tile').length===2", 'Planner dropped package not accepted', 45000);
      await waitUntil(async () => (await request('library')).state.planner.assets.some(asset => asset.text === '发布工作台 Live Photo 验收' && asset.images?.[0]?.livePhoto?.video?.hash), 'Planner did not persist live metadata');
      await click(window, '.planner-editor .moments-content-image-tile'); const playback = await hoverLive(window, '06-planner-live-hover.png');
      const asset = (await request('library')).state.planner.assets.find(asset => asset.text === '发布工作台 Live Photo 验收');
      assert.equal(asset.images[0].original.sha256, sha(fixtures.livp.bytes));
      await clickText(window, '.morrow-global-navigation button', '朋友圈内容库');
      await waitFor(window, "document.querySelector('.library-sidebar-nav > button')", 'Content Library missing'); await click(window, '.library-sidebar-nav > button:first-child');
      await waitFor(window, "document.querySelector('.library-item footer button')", 'Saved Planner asset missing'); await click(window, '.library-item footer button');
      await waitFor(window, "document.querySelectorAll('.library-content-editor .moments-content-image-tile').length===2", 'Content editor dropped live metadata');
      await click(window, '.library-content-editor .moments-content-image-tile'); const libraryPlayback = await hoverLive(window, '07-library-live-hover.png');
      await pause(250); await capture(window, '07b-content-before-LIBP.png');
      await nativeDrop(window, '.library-content-editor .moments-content-image-add', [fixtures.libp.path]);
      await pause(400); await capture(window, '07c-content-after-LIBP.png');
      await waitFor(window, "document.querySelectorAll('.library-content-editor .moments-content-image-tile').length===3", 'Content editor did not accept LIBP');
      await clickText(window, '.library-content-editor .editor-head-actions button', '关闭');
      await waitFor(window, "!document.querySelector('.library-content-editor')", 'Content editor did not flush and close');
      await waitUntil(async () => (await request('library')).state.planner.assets.find(item => item.id === asset.id)?.images?.[2]?.livePhoto?.video?.hash, 'Content editor did not save LIBP motion');
      return { playback, libraryPlayback, threeMixedImagesPersisted: true };
    });
    await check('Simulator Add to Content Library retains Live package identity and a working motion URL', async () => {
      await clickText(window, '.morrow-global-navigation button', '朋友圈模拟器');
      await waitFor(window, "q('[aria-label=加入到内容库]')", 'Simulator handoff button missing');
      await click(window, '[aria-label=加入到内容库]');
      await waitFor(window, "document.querySelectorAll('.library-content-editor .moments-content-image-tile').length===3", 'Simulator handoff did not open the complete content editor', 45000);
      await waitUntil(async () => (await request('library')).state.planner.assets.some(asset => asset.text === projectA.posts[0].text && asset.images?.[0]?.livePhoto?.video?.hash), 'Simulator handoff lost persisted Live metadata');
      const transferred = (await request('library')).state.planner.assets.find(asset => asset.text === projectA.posts[0].text);
      assert.equal(transferred.images[0].original.sha256, sha(fixtures.livp.bytes));
      await click(window, '.library-content-editor .moments-content-image-tile');
      const playback = await hoverLive(window, '08-simulator-content-handoff-live.png');
      await clickText(window, '.library-content-editor .editor-head-actions button', '关闭');
      return { originalPackagePreserved: true, playback };
    });
    await check('Browser file without a native path accepts custom Live MIME and preserves the whole archive', async () => {
      const result = await request('moments-media-import', { media: [{ src: `data:application/x-max-live-photo;base64,${fixtures.livp.bytes.toString('base64')}`, name: 'browser-only.livp', mediaType: 'live-photo' }] });
      assert.equal(result.media?.[0]?.mediaType, 'live-photo'); assert.equal(result.media[0].original.sha256, sha(fixtures.livp.bytes));
      const motion = await fetch(new URL(result.media[0].livePhoto.video.src, baseUrl)); assert.ok(motion.ok); assert.match(motion.headers.get('content-type'), /video\/mp4/);
      return { customMimeAccepted: true, wholeArchiveSha256: result.media[0].original.sha256, motionReadable: true };
    });
    assert.deepEqual(escaped, [], 'Some API calls escaped the isolated Host'); assert.equal(choices.length, 0, 'Native picker choices were not consumed');
    evidence.completedAt = new Date().toISOString(); evidence.ok = true;
  } finally {
    dialog.showOpenDialog = originalDialog; ipcMain.handle = originalHandle;
    childProcess.execFile = originalExecFile; syncBuiltinESMExports();
    const processes = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=,comm=']).catch(() => ({ stdout: '' }));
    for (const line of processes.stdout.split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (match && Number(match[2]) === process.pid && path.basename(match[3]) === 'morrow-image-picker') {
        try { process.kill(Number(match[1]), 'SIGTERM'); } catch { /* It may have closed naturally. */ }
      }
    }
    if (window && !window.isDestroyed()) window.destroy();
    if (!evidence.ok) server.httpServer?.closeAllConnections?.();
    await server.close();
    await fsp.writeFile(path.join(sandbox, 'results.json'), JSON.stringify(evidence, null, 2));
    await fsp.writeFile(path.join(evidenceRoot, 'latest-browser.json'), JSON.stringify({ sandbox, result: path.join(sandbox, 'results.json'), ok: Boolean(evidence.ok) }, null, 2));
  }
}
app.whenReady().then(run).then(() => { console.log(JSON.stringify({ ok: true, sandbox, tests: evidence.results.length })); app.exit(0); }).catch(async error => { evidence.error = error.stack; await fsp.writeFile(path.join(sandbox, 'results.json'), JSON.stringify(evidence, null, 2)); console.error(error); app.exit(1); });
