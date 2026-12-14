const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");
const evidence = path.resolve(root, "../../data/qa/20261119-shared-workspace/timeline-annotation");
fs.mkdirSync(evidence, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(evidence, "profile-")));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readState(window) {
  return window.webContents.executeJavaScript(`(() => {
    const scopes = [document.querySelector('#document-preview'), document.querySelector('#shadow-preview')?.shadowRoot];
    if (scopes.some(scope => !scope)) return null;
    return scopes.map((scope, scopeIndex) => {
      const overlays = [...scope.querySelectorAll('.morrow-privacy-preview-overlay')].map(canvas => {
        const image = canvas.parentElement.querySelector('img');
        if (!image?.complete || !image.naturalWidth || !canvas.width || !canvas.height) return null;
        const base = document.createElement('canvas');base.width=canvas.width;base.height=canvas.height;
        const scale=Math.max(base.width/image.naturalWidth,base.height/image.naturalHeight);
        const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
        base.getContext('2d').drawImage(image,(base.width-w)/2,(base.height-h)/2,w,h);
        const actual=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        const original=base.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        let opaque=0, changed=0;
        for(let i=0;i<actual.length;i+=4) if(actual[i+3]>240) {
          opaque++;
          if(Math.max(...[0,1,2].map(c=>Math.abs(actual[i+c]-original[i+c])))>10) changed++;
        }
        return {series:!!canvas.closest('.image-grid-series'),width:canvas.width,height:canvas.height,opaque,changed,naturalWidth:image.naturalWidth};
      });
      const thumbnails=[...scope.querySelectorAll('.morrow-deferred-image img')].map(image=>({width:image.naturalWidth,height:image.naturalHeight,complete:image.complete,series:!!image.closest('.image-grid-series')}));
      return {scope:scopeIndex?'shadow':'document',overlays,thumbnails};
    });
  })()`);
}

async function waitState(window, predicate, message) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const value = await readState(window);
    if (value && predicate(value)) return value;
    await pause(50);
  }
  throw new Error(`${message}: ${JSON.stringify(await readState(window))}`);
}

async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const server = await createServer({ root, configFile: false, plugins: [react()], logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const window = new BrowserWindow({ width: 1150, height: 1100, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) errors.push(message); });
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/moments-timeline-annotation.html`);
    const enabled = await waitState(window, scopes => scopes.every(scope => scope.overlays.length === 2 && scope.overlays.every(item => item?.opaque > 100 && item.changed > 100) && scope.thumbnails.length === 2 && scope.thumbnails.every(image => image.complete && image.width === 64 && image.height === 48)), "主页与连续单图必须真实绘制打码并使用缩略图");
    for (const scope of enabled) {
      assert.deepEqual(scope.overlays.map(item => item.series), [false, true]);
      assert.deepEqual(scope.thumbnails.map(item => item.series), [false, true]);
      assert(scope.overlays.every(item => item.naturalWidth === 800), "打码必须仍从原图采样");
    }
    fs.writeFileSync(path.join(evidence, "enabled.png"), (await window.webContents.capturePage()).toPNG());
    const point = await window.webContents.executeJavaScript("(()=>{const r=document.querySelector('#toggle-privacy').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    window.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
    window.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
    const disabled = await waitState(window, scopes => scopes.every(scope => scope.overlays.length === 2 && scope.overlays.every(item => item && item.opaque === 0)), "真实点击隐藏后所有主页打码画布必须清空");
    fs.writeFileSync(path.join(evidence, "disabled.png"), (await window.webContents.capturePage()).toPNG());
    assert.deepEqual(errors, [], "隔离fixture不得有控制台错误");
    const report = { enabled, disabled, errors };
    fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    console.log("PASS: document + ShadowRoot 标准主页/连续单图均真实显示打码，隐藏清空；无配方保持64×48缩略图，含配方从800×600原图采样。");
  } finally {
    window.destroy();
    await server.close();
  }
}
app.whenReady().then(run).then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
