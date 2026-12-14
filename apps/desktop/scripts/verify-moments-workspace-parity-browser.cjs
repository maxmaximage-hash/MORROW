const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { createHash } = require("node:crypto");

const sourceRoot = path.resolve(__dirname, "..");
const evidence = process.env.MORROW_WORKSPACE_PARITY_QA_DIR || path.resolve(sourceRoot, "../../data/qa/20261119-workspace-parity");
fs.mkdirSync(evidence, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(evidence, "electron-profile-")));
app.on("window-all-closed", () => {});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = (window, code) => window.webContents.executeJavaScript(`(async()=>{const host=document.querySelector('.morrow-creation-runtime')?.shadowRoot||document;const scope={querySelector:(s)=>host.querySelector(s)||document.querySelector(s),querySelectorAll:(s)=>host.querySelectorAll(s).length?host.querySelectorAll(s):document.querySelectorAll(s)};${code}})()`);
const editor = '.moments-content-editor';
const tile = `${editor} .moments-content-image-tile`;
const text = `${editor} [data-moments-content-field="text"] textarea`;
const location = `${editor} [data-moments-content-field="location"] input`;
const previewTile = '.publish-screen .publish-sortable-image';
// Optional one-off CSS extraction gate: the baseline is the saved pre-refactor
// simulator stylesheet, not a hand-authored approximation of the phone.
const baselineCssPath = process.env.MORROW_PREVIEW_BASELINE_CSS;
async function comparePhonePixels(window, state) {
  const beforeCss=fs.readFileSync(baselineCssPath,'utf8');
  const phoneTop=fs.readFileSync(path.join(sourceRoot,'src/modules/shared/moments-preview/phone-top.css'),'utf8');
  const afterCss=fs.readFileSync(path.join(sourceRoot,'src/modules/creation-studio/runtime/styles.css'),'utf8')+'\n'+phoneTop+'\n'+fs.readFileSync(path.join(sourceRoot,'src/modules/shared/moments-preview/styles.css'),'utf8');
  await evaluate(window,`const original=scope.querySelector(${JSON.stringify(state==='publish'?'.publish-screen':state==='detail'?'.detail-screen':'.timeline-screen')});const pixelHost=document.createElement('div');pixelHost.id='phone-pixel-comparison';pixelHost.style.cssText='position:fixed;left:40px;top:20px;width:430px;height:932px;z-index:2147483647;background:white';document.body.append(pixelHost);const shadow=pixelHost.attachShadow({mode:'open'});const style=document.createElement('style');style.textContent=${JSON.stringify((beforeCss+'\n'+phoneTop).replaceAll(':root',':host'))};const frame=document.createElement('div');frame.className='phone-device-frame';frame.append(original.cloneNode(true));shadow.append(style,frame);await Promise.all(Array.from(frame.querySelectorAll('img'),i=>i.decode().catch(()=>{})));`);
  await pause(180);
  const before=await window.webContents.capturePage({x:40,y:20,width:430,height:932});
  await evaluate(window,`document.querySelector('#phone-pixel-comparison').shadowRoot.querySelector('style').textContent=${JSON.stringify(afterCss.replaceAll(':root',':host'))};`);
  await pause(180);
  const after=await window.webContents.capturePage({x:40,y:20,width:430,height:932});
  await evaluate(window,"document.querySelector('#phone-pixel-comparison').remove();");
  fs.writeFileSync(path.join(evidence,`phone-${state}-before.png`),before.toPNG());
  fs.writeFileSync(path.join(evidence,`phone-${state}-after.png`),after.toPNG());
  const a=before.toBitmap(),b=after.toBitmap();assert.equal(a.length,b.length);
  let differentPixels=0;for(let i=0;i<a.length;i+=4)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])differentPixels++;
  assert.equal(differentPixels,0,`${state} phone pixels differ from preserved simulator baseline`);
  return {state,differentPixels,bitmapSha256:createHash('sha256').update(a).digest('hex'),size:before.getSize()};
}
async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(50);
  }
  throw new Error(message);
}
async function point(window, selector, index = 0) {
  await evaluate(window, `const n=scope.querySelectorAll(${JSON.stringify(selector)})[${index}];if(!n)throw new Error('Missing '+${JSON.stringify(selector)});n.scrollIntoView({block:'center',inline:'nearest'});`);
  await pause(60);
  return evaluate(window, `const n=scope.querySelectorAll(${JSON.stringify(selector)})[${index}];const r=n.getBoundingClientRect();return {x:Math.round(r.left+r.width*.42),y:Math.round(r.top+r.height*.52),width:r.width,height:r.height};`);
}
async function click(window, selector, index = 0, jitter = 0) {
  const p = await point(window, selector, index);
  assert.ok(p.width > 0 && p.height > 0, `Invisible ${selector}`);
  window.webContents.sendInputEvent({ type: "mouseMove", x: p.x, y: p.y });
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: p.x, y: p.y });
  if (jitter) window.webContents.sendInputEvent({ type: "mouseMove", x: p.x + jitter, y: p.y });
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: p.x + jitter, y: p.y });
  await pause(130);
}
async function type(window, selector, value) {
  await click(window, selector);
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "A", modifiers: ["meta"] });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "A", modifiers: ["meta"] });
  await window.webContents.insertText(value);
  await pause(150);
}
async function imageSources(window) {
  return evaluate(window, `return Array.from(scope.querySelectorAll(${JSON.stringify(tile)}),n=>n.querySelector('img')?.getAttribute('src'));`);
}
async function drag(window, selector, from, to) {
  await evaluate(window, `scope.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'});`);
  await pause(60);
  const points = await evaluate(window, `return [${from},${to}].map(i=>{const r=scope.querySelectorAll(${JSON.stringify(selector)})[i].getBoundingClientRect();return {x:Math.round(r.left+r.width*.45),y:Math.round(r.top+r.height*.55)}});`);
  const [a,b] = points;
  window.webContents.sendInputEvent({ type: "mouseMove", ...a });
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...a });
  for (let i = 1; i <= 20; i++) {
    window.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(a.x+(b.x-a.x)*i/20), y: Math.round(a.y+(b.y-a.y)*i/20) });
    await pause(18);
  }
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...b });
  await pause(400);
}
async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const escaped = [];
  const server = await createServer({ root: sourceRoot, configFile: false, plugins: [react(), {
    name: "isolated-workspace-parity",
    configureServer(vite) { vite.middlewares.use((request,response,next)=>{
      if (!String(request.url).startsWith('/api/')) return next();
      escaped.push(request.url); response.statusCode=500; response.setHeader('Content-Type','application/json'); response.end(JSON.stringify({error:'Escaped isolated Host'}));
    }); },
  }], logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/moments-workspace-parity.html`;
  const results = [], errors = [], windows = [], styles = {};
  const check = async (name, fn) => { const detail=await fn();results.push({name,ok:true,detail});process.stdout.write(`PASS ${name}\n`); };
  const createWindow = async (entry, locked = false) => {
    const w=new BrowserWindow({width:1680,height:1040,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});windows.push(w);
    w.webContents.on('console-message', event=>{if((event.level==='error'||event.level>=3)&&!event.message.includes('favicon.ico'))errors.push({entry,message:event.message});});
    await w.loadURL(`${base}?entry=${entry}${locked?'&locked=1':''}`);
    await waitFor(w, `scope.querySelector(${JSON.stringify(editor)})`, `${entry} did not render shared editor`);
    await pause(350);
    return w;
  };
  const capture = async (w,name) => { fs.writeFileSync(path.join(evidence,name),(await w.webContents.capturePage()).toPNG()); };
  try {
    for (const entry of ['planner','simulator']) {
      const w=await createWindow(entry);
      if(entry==='simulator'){
        await evaluate(w,"window.__parity.pickerQueue.push(window.__parity.media.slice(0,2));");
        await click(w,`${editor} .moments-content-image-add`);
      }
      await waitFor(w,`scope.querySelectorAll(${JSON.stringify(tile)}).length===2`,`${entry} did not load two images`);
      await check(`${entry}: phone preview preserves full device skin and image grid`,async()=>{
        const geometry=await evaluate(w,`const phone=scope.querySelector('.publish-screen');const first=scope.querySelectorAll(${JSON.stringify(previewTile)})[0];const second=scope.querySelectorAll(${JSON.stringify(previewTile)})[1];const s=getComputedStyle(phone);const a=first.getBoundingClientRect();const b=second.getBoundingClientRect();return {width:parseFloat(s.width),height:parseFloat(s.minHeight),background:s.backgroundColor,gridDisplay:getComputedStyle(first.parentElement).display,tileWidth:a.width,tileHeight:a.height,firstTop:a.top,secondTop:b.top,firstLeft:a.left,secondLeft:b.left};`);
        assert.equal(geometry.width,390,'Phone native layout width changed');
        assert.ok(geometry.height>840&&geometry.height<850,'Phone native layout height changed');
        assert.equal(geometry.background,'rgb(255, 255, 255)','Phone preview lost white skin');
        assert.equal(geometry.gridDisplay,'grid','Photo grid lost layout');
        assert.ok(geometry.tileWidth>40&&Math.abs(geometry.tileWidth-geometry.tileHeight)<1,'Photo tiles lost square proportions');
        assert.ok(Math.abs(geometry.firstTop-geometry.secondTop)<1&&geometry.secondLeft>geometry.firstLeft,'First two photos are not in the same row');
        return geometry;
      });
      await check(`${entry}: editor text, emoji and location update preview and saved data`,async()=>{
        await type(w,text,'共同编辑流程');
        await waitFor(w,"scope.querySelector('.publish-copy')?.value==='共同编辑流程'",'Preview text did not update');
        await type(w,location,'杭州回归测试');
        await click(w,`${editor} .moments-emoji-trigger`);
        await waitFor(w,"scope.querySelector('.moments-emoji-grid button')",'Emoji panel did not open');
        const emoji=await evaluate(w,"return scope.querySelector('.moments-emoji-grid button').textContent.trim();");
        await click(w,'.moments-emoji-grid button');
        await waitFor(w,`scope.querySelector(${JSON.stringify(text)})?.value===${JSON.stringify('共同编辑流程')}+${JSON.stringify(emoji)}`,'Emoji not inserted');
        await click(w,'[aria-label="关闭 emoji 表情"]');
        await waitFor(w,`window.__parity.current()?.text===${JSON.stringify('共同编辑流程')}+${JSON.stringify(emoji)}&&window.__parity.current()?.location==='杭州回归测试'`,'Actual host save did not reflect fields');
        return evaluate(w,"const current=window.__parity.current();return {text:current.text,location:current.location,saveCount:window.__parity.saves.length};");
      });
      await check(`${entry}: editor and preview clicks share full image navigation and 2px click tolerance`,async()=>{
        const before=await imageSources(w);
        for(const selector of [tile,previewTile]){
          await click(w,selector,0,2);
          await waitFor(w,"scope.querySelector('.image-preview-overlay')",'Click with 2px movement did not open image');
          assert.equal(await evaluate(w,"return scope.querySelector('.image-preview-count')?.textContent.trim();"),'1 / 2');
          await click(w,'[aria-label="下一张"]');
          await waitFor(w,"scope.querySelector('.image-preview-count')?.textContent.trim()==='2 / 2'",'Next image navigation failed');
          const box=await evaluate(w,"const n=scope.querySelector('.image-preview-lightbox-image')||scope.querySelector('.image-preview-annotated-frame');const r=n.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight};");
          assert.ok(box.left>=0&&box.top>=0&&box.right<=box.width&&box.bottom<=box.height,'Full image escapes viewport');
          await click(w,'[aria-label="关闭大图预览"]');
        }
        assert.deepEqual(await imageSources(w),before,'Simple click reordered photos');
        return {sourcesUnchanged:true,entryPoints:2};
      });
      await check(`${entry}: actual pointer image reorder synchronizes both views`,async()=>{
        const before=await imageSources(w);
        await drag(w,tile,0,1);
        await waitFor(w,`scope.querySelectorAll(${JSON.stringify(tile)})[0]?.querySelector('img')?.getAttribute('src')===${JSON.stringify(before[1])}`,'Pointer drag did not reorder');
        const after=await imageSources(w);
        assert.deepEqual(after,[before[1],before[0]]);
        return {reordered:true};
      });
      await check(`${entry}: preview add, external replacement and deletion synchronize editor and storage`,async()=>{
        await evaluate(w,"window.__parity.pickerQueue.push([window.__parity.media[2]]);");
        const picks=await evaluate(w,"return window.__parity.pickerCalls.length;");
        await click(w,'.publish-screen .publish-add-tile');
        await waitFor(w,`scope.querySelectorAll(${JSON.stringify(tile)}).length===3`,'Preview add did not populate editor');
        assert.equal(await evaluate(w,"return window.__parity.pickerCalls.length;"),picks+1,'Preview did not use picker adapter');
        const replaced=await evaluate(w,`
          const src=window.__parity.media[3].src;const blob=await(await fetch(src)).blob();const file=new File([blob],'replacement.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(file);
          const target=scope.querySelector(${JSON.stringify(tile)});for(const type of ['dragenter','dragover','drop'])target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt}));return src;
        `);
        await waitFor(w,`scope.querySelectorAll(${JSON.stringify(tile)})[0]?.querySelector('img')?.getAttribute('src')===${JSON.stringify(replaced)}`,'External replacement did not update first image');
        await click(w,`${tile} .moments-content-image-remove`,2);
        await waitFor(w,`scope.querySelectorAll(${JSON.stringify(tile)}).length===2&&window.__parity.current()?.images?.length===2`,'Delete did not persist');
        return {pickerCalls:await evaluate(w,"return window.__parity.pickerCalls.length;"),imageCount:2,replacementSaved:true};
      });
      styles[entry]=await evaluate(w,`const n=scope.querySelector(${JSON.stringify(text)});const s=getComputedStyle(n);return {font:s.fontSize,lineHeight:s.lineHeight,padding:s.padding,borderRadius:s.borderRadius,minHeight:s.minHeight};`);
      await capture(w,`${entry}-shared-editor.png`);
      if(entry==='simulator'&&baselineCssPath)await check('publish phone matches pre-extraction simulator pixels',()=>comparePhonePixels(w,'publish'));
      await check(`${entry}: home to detail opens the same full image viewer`,async()=>{
        if(entry==='planner')await click(w,'.planner-preview-actions button',2);
        await waitFor(w,"scope.querySelector('.timeline-item-clickable')",'Home did not show the saved post');
        await click(w,'.timeline-item-clickable');
        await waitFor(w,"scope.querySelector('.detail-screen .detail-grid')",'Home post did not open detail');
        assert.equal(await evaluate(w,"return scope.querySelector('.detail-copy').textContent.startsWith('共同编辑流程');"),true);
        await click(w,'.detail-grid > *');
        await waitFor(w,"scope.querySelector('.image-preview-overlay')",'Detail image did not open full viewer');
        assert.equal(await evaluate(w,"return scope.querySelector('.image-preview-count').textContent.trim();"),'1 / 2');
        await click(w,'[aria-label="下一张"]');
        await waitFor(w,"scope.querySelector('.image-preview-count')?.textContent.trim()==='2 / 2'",'Detail next image failed');
        await click(w,'[aria-label="关闭大图预览"]');
        await capture(w,`${entry}-shared-detail.png`);
        if(entry==='simulator'&&baselineCssPath)await check('detail phone matches pre-extraction simulator pixels',()=>comparePhonePixels(w,'detail'));
        await click(w,'[aria-label="返回主页"]');
        await waitFor(w,"scope.querySelector('.timeline-item-clickable')",'Detail back did not restore home');
        if(entry==='simulator'&&baselineCssPath)await check('home phone matches pre-extraction simulator pixels',()=>comparePhonePixels(w,'home'));
        return {homeToDetail:true,detailImageNavigation:true,backToHome:true};
      });
      assert.deepEqual(await evaluate(w,"return window.__parity.unexpected;"),[],`${entry} unmocked API`);
      w.destroy();
    }
    await check('both hosts use the same base editor field appearance',async()=>{assert.deepEqual(styles.planner,styles.simulator);return styles;});
    const locked=await createWindow('planner',true);
    await check('published workbench keeps business lock while shared image viewer stays usable',async()=>{
      const before=await evaluate(locked,"return JSON.stringify(window.__parity.current());");
      assert.equal(await evaluate(locked,`return scope.querySelector(${JSON.stringify(text)}).matches(':disabled');`),true);
      assert.equal(await evaluate(locked,`return scope.querySelectorAll(${JSON.stringify(`${editor} .moments-content-image-add, ${editor} .moments-content-image-remove`)}).length;`),0);
      await click(locked,tile);
      await waitFor(locked,"scope.querySelector('.image-preview-overlay')",'Read-only photo did not open');
      await click(locked,'[aria-label="关闭大图预览"]');
      assert.equal(await evaluate(locked,"return JSON.stringify(window.__parity.current());"),before);
      await capture(locked,'published-shared-editor.png');
      return {textDisabled:true,imageViewable:true,businessContentUnchanged:true};
    });
    assert.deepEqual(escaped,[],'API request escaped memory Host');
    assert.deepEqual(errors,[],'Browser console errors');
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({ok:true,results,styles,escapedApiRequests:escaped,pageErrors:errors},null,2));
    process.stdout.write(`PASS ${results.length} workspace parity checks; evidence ${evidence}\n`);
  } catch(error){
    const states=[];for(const w of windows.filter(w=>!w.isDestroyed()))states.push(await evaluate(w,"return {entry:window.__parity.entry,pickerCalls:window.__parity.pickerCalls,requests:window.__parity.requests.map(r=>r.url),unexpected:window.__parity.unexpected,currentImages:window.__parity.current()?.images?.length};"));
    fs.writeFileSync(path.join(evidence,'failure.json'),JSON.stringify({error:error.stack,results,pageErrors:errors,escapedApiRequests:escaped,states},null,2));
    for(const w of windows.filter(w=>!w.isDestroyed()))await capture(w,`failure-${w.id}.png`);
    throw error;
  } finally {
    for(const w of windows)if(!w.isDestroyed())w.destroy();await server.close();
  }
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{process.stderr.write(`${error.stack}\n`);app.exit(1);});
