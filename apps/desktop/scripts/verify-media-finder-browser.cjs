const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const sourceRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(sourceRoot, "../..");
const evidenceDirectory = process.env.MORROW_MEDIA_FINDER_QA_DIR || path.join(projectRoot, "data/qa/20261119-media-finder");
fs.mkdirSync(evidenceDirectory, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(evidenceDirectory, "electron-profile-")));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async () => { ${code} })()`);

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(50);
  }
  throw new Error(message);
}

async function clickPreview(window, button, imageIndex = 0) {
  const point = await evaluate(window, `
    const image = document.querySelectorAll('.planner-preview-column .morrow-privacy-preview-image')[${imageIndex}];
    if (!image) throw new Error('没有实际预览图片');
    const rect = image.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width * .45), y: Math.round(rect.top + rect.height * .35), width: rect.width, height: rect.height };
  `);
  assert.ok(point.width > 20 && point.height > 20);
  window.webContents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
  window.webContents.sendInputEvent({ type: "mouseDown", button, clickCount: 1, x: point.x, y: point.y });
  await pause(30);
  window.webContents.sendInputEvent({ type: "mouseUp", button, clickCount: 1, x: point.x, y: point.y });
  await pause(120);
  return point;
}

async function snapshot(window) {
  return evaluate(window, `
    await window.__plannerFlush();
    return { data: JSON.stringify(window.__plannerLatest), durable: JSON.stringify(window.__plannerDurable), attempts: window.__plannerCommitAttempts.length };
  `);
}

async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const escapedApiRequests = [];
  const mediaRequests = [];
  const fixturePath = path.join(sourceRoot, "scripts/fixtures/planner-editor-persistence.jsx");
  const server = await createServer({
    root: sourceRoot,
    configFile: false,
    logLevel: "error",
    plugins: [{
      name: "media-finder-isolated-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id.split("?")[0] !== fixturePath) return null;
        // Keep the existing fixture's production PlannerDemo and persistence controller.
        // Only its test-media references change, making original and thumbnail URLs distinguishable.
        const mediaFixture = code
          .replace(/^const image = .*;$/m, 'const image = (index) => `/api/morrow/media/finder-source-${index}.jpg`;')
          .replace(/^const patternedImage = .*;$/m, 'const patternedImage = "/api/morrow/media/finder-pattern.jpg";')
          .replace("function Fixture() {", `
            initialData.assets[1].mediaAnnotations = normalizeMediaAnnotationMap({ byMediaId: {
              [stableMediaIdentity(nineImages[0])]: {
                width: 240, height: 240,
                privacy: { enabled: true, effect: 'pixelate', intensity: 24, regions: [{ id: 'editable-mask', x: .1, y: .1, width: .7, height: .45 }] },
              },
            } }, nineImages, 'timeline-nine-asset');
            function Fixture() {
          `);
        assert.notEqual(mediaFixture, code, "Existing fixture media adaptation did not match");
        return { code: mediaFixture, map: null };
      },
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          const url = request.url || "";
          if (/^\/api\/morrow\/(media|thumbnail)\/finder-(pattern|source-\d+)\.jpg(?:\?|$)/.test(url)) {
            mediaRequests.push(url);
            const size = url.includes("/thumbnail/") ? 120 : 240;
            response.setHeader("Content-Type", "image/svg+xml");
            response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><defs><pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><rect width="12" height="12" fill="#e52948"/><rect width="6" height="6" fill="#1acddd"/><rect x="6" y="6" width="6" height="6" fill="#f7ee15"/></pattern></defs><rect width="${size}" height="${size}" fill="url(#p)"/></svg>`);
            return;
          }
          if (url === "/api/watermark-preview-layout") {
            const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="16"><rect width="80" height="16" fill="#ffffff"/><text x="2" y="12" font-size="10" fill="#000000">WATERMARK</text></svg>')}`;
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ width: 240, height: 240, placements: [{ asset: "fixture", left: 150, top: 220 }], assets: { fixture: { dataUrl, width: 80, height: 16 } } }));
            return;
          }
          if (url === "/api/system-status" || url === "/api/morrow/fonts") {
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify(url.endsWith("fonts") ? { fonts: [] } : { battery: 80, wifiConnected: true, signalBars: 4 }));
            return;
          }
          if (url.startsWith("/api/")) {
            escapedApiRequests.push(url);
            response.statusCode = 500;
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ error: "Request escaped the isolated test Host" }));
            return;
          }
          next();
        });
      },
    }, react()],
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  const window = new BrowserWindow({ width: 1680, height: 1040, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const pageErrors = [];
  window.webContents.on("console-message", (event) => {
    if ((event.level === "error" || event.level >= 3) && !event.message.includes("favicon.ico")) pageErrors.push(event.message);
  });
  const results = [];
  const capture = async (name) => {
    await evaluate(window, "await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); ");
    fs.writeFileSync(path.join(evidenceDirectory, name), (await window.webContents.capturePage()).toPNG());
  };
  const check = async (name, action) => {
    const detail = await action();
    results.push({ name, ok: true, detail });
    process.stdout.write(`PASS ${name}\n`);
  };
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/planner-editor-persistence.html`);
    await waitFor(window, "window.__setPlannerFixturePage && window.__plannerLatest", "Existing persistence fixture did not initialize");
    await evaluate(window, `
      window.__mediaFinderBridgeCalls = [];
      window.__mediaFinderContextEvents = [];
      window.__mediaFinderBubbledContexts = 0;
      window.__mediaFinderAlerts = [];
      window.alert = (message) => window.__mediaFinderAlerts.push(String(message));
      document.addEventListener('contextmenu', (event) => {
        const record = { target: event.target.tagName, defaultPrevented: false };
        window.__mediaFinderContextEvents.push(record);
        window.setTimeout(() => { record.defaultPrevented = event.defaultPrevented; }, 0);
      }, true);
      document.addEventListener('contextmenu', () => { window.__mediaFinderBubbledContexts += 1; });
      window.morrowDesktop = { showMediaContextMenu: async (source) => { window.__mediaFinderBridgeCalls.push(source); return { shown: true }; } };
      window.__setPlannerFixturePage('workbench');
    `);
    await waitFor(window, "document.querySelector('.planner-preview-column .publish-image-open')", "Published workbench preview did not open");
    for (const scenario of [
      { name: "已发布有打码", postId: "published-edit-post", source: "/api/morrow/media/finder-pattern.jpg", editable: false, imageIndex: 0, hasPrivacy: true },
      { name: "已发布无打码", postId: "published-edit-post", source: "/api/morrow/media/finder-source-1.jpg", editable: false, imageIndex: 1, hasPrivacy: false },
      { name: "可编辑有打码", postId: "timeline-nine-post", source: "/api/morrow/media/finder-source-10.jpg", editable: true, imageIndex: 0, hasPrivacy: true },
      { name: "可编辑无打码", postId: "timeline-nine-post", source: "/api/morrow/media/finder-source-11.jpg", editable: true, imageIndex: 1, hasPrivacy: false },
    ]) {
      await check(`${scenario.name}照片右键保留原图引用且没有业务副作用`, async () => {
        await evaluate(window, `document.querySelector('[data-post-id="${scenario.postId}"]').click();`);
        await waitFor(window, `document.querySelector('.manager-post.selected')?.dataset.postId === '${scenario.postId}'`, "Target post was not selected");
        await waitFor(window, `(() => {
          const tile = document.querySelectorAll('.planner-preview-column .morrow-privacy-preview-image')[${scenario.imageIndex}];
          const watermark = tile?.querySelector('.morrow-shared-watermark-layer img');
          const canvas = tile?.querySelector('.morrow-privacy-preview-overlay');
          const base = tile?.querySelector('.morrow-watermarked-image > img');
          if (!watermark?.complete || !watermark.naturalWidth || !base?.complete || !base.naturalWidth || !canvas?.width || !canvas?.height) return false;
          const hasPixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((value,index)=>index%4===3&&value>0);
          return hasPixels === ${scenario.hasPrivacy};
        })()`, "Expected photo, watermark and privacy canvas state did not actually render");
        await pause(500);
        const before = await snapshot(window);
        const callCount = await evaluate(window, "return window.__mediaFinderBridgeCalls.length;");
        const bubblesBefore = await evaluate(window, "return window.__mediaFinderBubbledContexts;");
        const point = await clickPreview(window, "right", scenario.imageIndex);
        await waitFor(window, `window.__mediaFinderBridgeCalls.length === ${callCount + 1}`, "Actual right-click did not call the desktop bridge");
        await pause(500);
        const after = await snapshot(window);
        const observation = await evaluate(window, `
          const tile=document.querySelectorAll('.planner-preview-column .morrow-privacy-preview-image')[${scenario.imageIndex}];
          const base=tile.querySelector('.morrow-watermarked-image > img');
          const measure=tile.querySelector('.privacy-preview-image-measure');
          const canvas=tile.querySelector('.morrow-privacy-preview-overlay');
          return { source:window.__mediaFinderBridgeCalls.at(-1), displayedSource:base.currentSrc||base.src, displayedNaturalWidth:base.naturalWidth, samplingSource:measure.currentSrc||measure.src, samplingNaturalWidth:measure.naturalWidth, privacyPixels:canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((value,index)=>index%4===3&&value>0), lightboxOpen:Boolean(document.querySelector('.image-preview-overlay')), context:window.__mediaFinderContextEvents.at(-1), bubbles:window.__mediaFinderBubbledContexts, watermarkCount:tile.querySelectorAll('.morrow-shared-watermark-layer img').length, canvasSize:{width:canvas.width,height:canvas.height} };
        `);
        assert.equal(observation.source, scenario.source);
        // Privacy samples original pixels to match the editor/export; ordinary
        // photos retain lightweight thumbnails. Finder always receives source.
        const expectedDisplayed = scenario.hasPrivacy ? scenario.source : scenario.source.replace('/media/','/thumbnail/');
        assert.equal(new URL(observation.displayedSource).pathname, expectedDisplayed);
        assert.equal(new URL(observation.samplingSource).pathname, expectedDisplayed);
        assert.equal(observation.displayedNaturalWidth, scenario.hasPrivacy ? 240 : 120);
        assert.equal(observation.samplingNaturalWidth, scenario.hasPrivacy ? 240 : 120);
        assert.equal(observation.privacyPixels, scenario.hasPrivacy);
        assert.ok(!observation.source.includes("/thumbnail/") && !observation.source.startsWith("data:") && !observation.source.startsWith("blob:"));
        assert.equal(observation.lightboxOpen, false);
        assert.equal(observation.context.defaultPrevented, true);
        assert.equal(observation.bubbles, bubblesBefore);
        assert.deepEqual(after, before, "Right-click changed business state or initiated persistence");
        await capture(`preview-right-click-${scenario.editable ? "editable" : "published"}-${scenario.hasPrivacy ? "privacy" : "thumbnail"}.png`);
        return { ...observation, point, persistenceAttempts: after.attempts };
      });
      await check(`${scenario.name}照片左键仍可查看完整大图`, async () => {
        const before = await snapshot(window);
        const callsBefore = await evaluate(window, "return window.__mediaFinderBridgeCalls.length;");
        await clickPreview(window, "left", scenario.imageIndex);
        await waitFor(window, "document.querySelector('.image-preview-overlay')", "Left-click no longer opens the lightbox");
        const source = await evaluate(window, "return document.querySelector('.image-preview-overlay .privacy-preview-image-measure, .image-preview-overlay .privacy-preview-image-base, .image-preview-overlay .image-preview-lightbox-image')?.getAttribute('src') || document.querySelector('.image-preview-overlay img')?.getAttribute('src');");
        assert.equal(source, scenario.source);
        assert.equal(await evaluate(window, "return window.__mediaFinderBridgeCalls.length;"), callsBefore);
        await capture(`lightbox-left-click-${scenario.editable ? "editable" : "published"}-${scenario.hasPrivacy ? "privacy" : "thumbnail"}.png`);
        await evaluate(window, "document.querySelector('.image-preview-close').click();");
        await waitFor(window, "!document.querySelector('.image-preview-overlay')", "Lightbox did not close");
        assert.deepEqual(await snapshot(window), before, "Viewing the lightbox changed persistent state");
        return { source, persistenceAttempts: before.attempts };
      });
    }
    await check("缺少桌面桥时保留标准右键行为", async () => {
      const before = await snapshot(window);
      const callsBefore = await evaluate(window, "window.morrowDesktop = {}; return window.__mediaFinderBridgeCalls.length;");
      const bubblesBefore = await evaluate(window, "return window.__mediaFinderBubbledContexts;");
      await clickPreview(window, "right");
      const observation = await evaluate(window, "return {context:window.__mediaFinderContextEvents.at(-1),bubbles:window.__mediaFinderBubbledContexts,calls:window.__mediaFinderBridgeCalls.length,lightboxOpen:Boolean(document.querySelector('.image-preview-overlay'))};");
      assert.equal(observation.context.defaultPrevented, false);
      assert.equal(observation.bubbles, bubblesBefore + 1);
      assert.equal(observation.calls, callsBefore);
      assert.equal(observation.lightboxOpen, false);
      assert.deepEqual(await snapshot(window), before);
      return observation;
    });
    assert.deepEqual(await evaluate(window, "return window.__mediaFinderAlerts;"), []);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(escapedApiRequests, []);
    fs.writeFileSync(path.join(evidenceDirectory, "results.json"), JSON.stringify({ ok: true, results, pageErrors, escapedApiRequests, mediaRequests, limitations: ["Native Menu and real Finder selection require installed-app acceptance. This regression uses a recorded renderer bridge."] }, null, 2));
    process.stdout.write(`Evidence ${evidenceDirectory}\n`);
  } catch (error) {
    await capture("failure.png").catch(() => {});
    fs.writeFileSync(path.join(evidenceDirectory, "results.json"), JSON.stringify({ ok: false, error: error.stack, results, pageErrors, escapedApiRequests, mediaRequests }, null, 2));
    throw error;
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1); });
