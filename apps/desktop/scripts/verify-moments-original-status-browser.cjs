const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const sharp = require("sharp");
const { isolatedDelivery } = require("./lib/isolated-delivery.cjs");

const sourceRoot = path.resolve(__dirname, "..");
const evidenceRoot = process.env.MORROW_ORIGINAL_STATUS_QA_DIR || path.resolve(sourceRoot, "../../data/qa/20261122-original-markers");
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, "e2e-"));
const dataRoot = path.join(sandbox, "data");
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
// Keep font antialiasing and rasterization deterministic when comparing the
// same view across captures. Do not ignore or mask any differing channels.
app.disableHardwareAcceleration();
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
async function click(window, selector) {
  const point = await evaluate(window, `const n=scope.querySelector(${JSON.stringify(selector)})||document.querySelector(${JSON.stringify(selector)});if(!n)throw new Error('Missing '+${JSON.stringify(selector)});n.scrollIntoView({block:'center',inline:'nearest'});const r=n.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),disabled:n.disabled};`);
  assert.equal(point.disabled, false, `${selector} is disabled`);
  window.webContents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: point.x, y: point.y });
  await pause(30);
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: point.x, y: point.y });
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
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { createIsolatedLicenseService } = await import('./lib/isolated-license.mjs');
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, 'license'));
  const host = await import('../src/host/morrow-host.mjs');
  const creationHost = await import('../src/modules/creation-studio/host/creation-host.mjs');
  const mainMiddleware = host.createMorrowApiMiddleware({ licenseService });
  const creationMiddleware = creationHost.createCreationApiMiddleware();
  const escaped = [];
  // Freeze only no-argument Date construction so the phone status clock is
  // identical across real capture comparisons; timers/Date.now remain real.
  const fixedClock = `<script>const RealDate=Date;window.Date=class extends RealDate{constructor(...args){super(...(args.length?args:['2026-11-22T12:34:00+08:00']))}};</script>`;
  const server = await createServer({root:sourceRoot,configFile:false,logLevel:'error',plugins:[react(),{
    name:'original-status-isolated-host',transformIndexHtml(html){return html.replace('<head>','<head>'+fixedClock);},
    configureServer(vite){vite.middlewares.use((req,res,next)=>{if(!String(req.url).startsWith('/api/'))return next();Promise.resolve(mainMiddleware(req,res,()=>creationMiddleware(req,res,()=>{escaped.push(req.url);res.statusCode=404;res.end('{}');}))).catch(error=>{res.statusCode=500;res.end(JSON.stringify({error:error.message}));});});}
  }],server:{host:'127.0.0.1',port:4187,strictPort:true}});
  await server.listen();
  const baseUrl='http://127.0.0.1:4187/';
  const request=async(endpoint,body)=>{const r=await fetch(baseUrl+'api/morrow/'+endpoint,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const value=await r.json();assert.ok(r.ok,JSON.stringify(value));return value;};
  const check=async(name,fn)=>{const detail=await fn();evidence.results.push({name,ok:true,detail});console.log('PASS '+name);};
  let window;
  const choices=[];
  const originalDialog=dialog.showOpenDialog;
  const originalHandle=ipcMain.handle.bind(ipcMain);
  try {
    const library=await request('library-create',{name:'缺失原图标记隔离验收'});
    assert.ok(path.resolve(library.directory).startsWith(dataRoot+path.sep));
    evidence.library=library.directory;
    const sourceDirectory=path.join(sandbox,'source-originals');await fsp.mkdir(sourceDirectory);
    const delivery=await isolatedDelivery(sandbox,request);
    const sources=[];
    for(let i=0;i<6;i++){
      const color=['#319fbc','#8eb163','#bdab52','#8758ae','#537bd1','#cf783d'][i];
      const width=i===1?4284:1000+i*60,height=i===1?5712:1200+i*70;
      const extension=i%2?'.png':'.jpg';
      const svg=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/><text x="8%" y="40%" font-size="140" fill="white">PHOTO ${i+1}</text><path d="M0 20H${width}" stroke="black" stroke-width="20"/></svg>`);
      const bytes=await (extension==='.png'?sharp(svg).png():sharp(svg).jpeg({quality:96})).toBuffer();
      const filePath=path.join(sourceDirectory,`original-${i+1}${extension}`);await fsp.writeFile(filePath,bytes);
      sources.push({filePath,extension,width,height,sha256:sha(bytes)});
    }
    const {images}=await request('creation/import-project-images',{filePaths:sources.map(s=>s.filePath)});
    const selected=i=>({...images[i],id:`status-image-${i}`});
    const imageList=[0,1,2,3,4].map(selected);delete imageList[1].original;
    // Both the archived copy and its original path must be missing. Keep
    // the same synthetic bytes under a new name for the native relink test.
    await fsp.unlink(path.join(library.directory,imageList[3].original.ref));
    const relocated=path.join(sourceDirectory,'relocated'+sources[3].extension);
    await fsp.rename(sources[3].filePath,relocated);
    sources[3].filePath=relocated;
    const project={schemaVersion:8,projectId:'original-marker-project-a',projectName:'测试甲',createdAt:new Date().toISOString(),theme:'light',profile:{nickname:'测试甲',avatar:images[0].src,cover:images[4].src,avatarOriginalAsset:images[0],coverOriginalAsset:images[4],signature:'红框只辅助检查'},posts:[
      {id:'post-new',datetime:'2026-11-20T10:00:00',manualOrder:0,text:'第二组：中间图没有来源记录',images:imageList.slice(0,3),location:'杭州',visibility:'公开',layoutMode:'standard',likes:[],comments:[]},
      {id:'post-old',datetime:'2026-11-10T10:00:00',manualOrder:1,text:'第一组：左图归档文件缺失',images:imageList.slice(3),location:'杭州',visibility:'公开',layoutMode:'standard',likes:[],comments:[]}
    ]};
    const saved=await request('creation/save-project',{project});
    const other={...project,projectId:'original-marker-project-b',projectName:'测试乙',posts:[{...project.posts[0],id:'post-other',text:'所有原图完整',images:[selected(0),selected(2)]}]};
    const savedOther=await request('creation/save-project',{project:other});
    await delivery.prepare(project);
    let beforeFiles=[saved.filePath,savedOther.filePath].map(p=>({path:p,sha256:sha(fs.readFileSync(p))}));
    dialog.showOpenDialog=async(...args)=>{assert.ok(choices.length,'Unexpected native picker');return choices.shift();};
    ipcMain.handle=(channel,handler)=>originalHandle(channel,async(...args)=>{
      if(channel!=='creation:desktop-invoke')return handler(...args);
      const [,operation,payload]=args;const record={operation,startedAt:Date.now()};evidence.operations.push(record);
      if(operation==='inspectOriginals')record.imageCount=payload?.images?.length;
      if(operation==='capturePreviewPixels'){
        record.capture=await evaluate(window,`return {markers:Array.from(scope.querySelectorAll('[data-testid="original-missing-marker"]'),n=>({display:getComputedStyle(n).display,visibility:getComputedStyle(n).visibility})),type:scope.querySelector('.detail-screen')?'detail':'timeline'};`);
      }
      const result=await handler(...args);
      if(operation==='saveSimulatorExport'){record.filePath=result.filePath;record.name=payload.name;}
      if(operation==='deliveryFinish'||operation==='deliveryBegin')record.result=result;
      if(operation==='inspectOriginals')record.results=result.results;
      if(operation==='capturePreviewPixels')evidence.captures.push({width:result.width,height:result.height,...record.capture});
      record.completedAt=Date.now();return result;
    });
    window=new BrowserWindow({width:1680,height:1040,show:false,webPreferences:{preload:path.join(sourceRoot,'electron/preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    window.webContents.on('console-message',event=>{if((event.level==='error'||event.level>=3)&&!event.message.includes('favicon.ico'))evidence.consoleErrors.push(event.message);});
    require('../electron/creation-desktop.cjs').registerCreationDesktopBridge({baseUrl,deliveryServices:delivery.services,getMainWindow:()=>window,creationHost,requireValidLicense:()=>host.requireValidMorrowLicense(licenseService)});
    await window.loadURL(baseUrl+'scripts/fixtures/moments-delivery.html');
    await waitFor(window,"scope.querySelector('[aria-label=项目管理]')",'Simulator missing');
    const openProject=async(name,count)=>{
      await click(window,'[aria-label=项目管理]');
      await waitFor(window,`Array.from(scope.querySelectorAll('.library-project')).some(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)})`,'Project missing '+name);
      await evaluate(window,`Array.from(scope.querySelectorAll('.library-project')).find(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)}).querySelector('.library-project-actions button').dataset.testOpen='true';`);
      await click(window,'[data-test-open=true]');
      await waitFor(window,`!scope.querySelector('.library-overlay')&&scope.querySelectorAll('.post-row').length===${count}`,'Open failed '+name);
    };
    const toggle='[data-testid=original-status-toggle]';
    const marker='[data-testid=original-missing-marker]';
    const ready=async(count)=>waitFor(window,`scope.querySelector('[data-testid=original-status-summary]')?.dataset.state==='ready'&&Number(scope.querySelector('[data-testid=original-status-summary]')?.dataset.missingCount)===${count}`,'Original check count did not settle '+count,45000);
    const setToggle=async(enabled)=>{if(await evaluate(window,`return scope.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-pressed')===${JSON.stringify(String(enabled))};`))return;await click(window,toggle);};
    const closeExport=async()=>{if(await evaluate(window,"return Boolean(scope.querySelector('[aria-label=关闭导出提醒]'));"))await click(window,'[aria-label=关闭导出提醒]');};
    const exportsSince=i=>evidence.operations.slice(i).filter(n=>n.operation==='saveSimulatorExport'&&n.filePath);
    const exportAction=async(selector,expected)=>{
      await closeExport();const index=evidence.operations.length;await click(window,selector);
      await waitUntil(()=>exportsSince(index).length===expected,'Real export did not finish',120000);
      await waitFor(window,"!scope.querySelector('.publish-column .preview-actions button')?.disabled",'Export stays busy');
      await closeExport();return exportsSince(index).map(n=>({filePath:n.filePath,name:n.name}));
    };
    const compareExports=async(before,after,label)=>{
      assert.equal(after.length,before.length);const result=[];
      for(let i=0;i<before.length;i++){
        const a=await sharp(before[i].filePath).ensureAlpha().raw().toBuffer({resolveWithObject:true});
        const b=await sharp(after[i].filePath).ensureAlpha().raw().toBuffer({resolveWithObject:true});
        assert.deepEqual(a.info,b.info,label+' dimensions');
        let different=0;for(let j=0;j<a.data.length;j++)if(a.data[j]!==b.data[j])different++;
        result.push({before:before[i].filePath,after:after[i].filePath,width:a.info.width,height:a.info.height,differentChannels:different});
        assert.equal(different,0,label+' marker changed exported pixels');
      }return result;
    };
    await openProject(other.projectName,1);await pause(900);
    await openProject(project.projectName,2);await pause(900);
    beforeFiles=[saved.filePath,savedOther.filePath].map(p=>({path:p,sha256:sha(fs.readFileSync(p))}));
    await waitFor(window,`scope.querySelector(${JSON.stringify(toggle)})`,'Missing original check toggle');
    await check('Mixed sources show exact thin red markers; toggling is read-only',async()=>{
      assert.equal(await evaluate(window,`return scope.querySelectorAll(${JSON.stringify(marker)}).length;`),0);
      await setToggle(true);await ready(2);
      const counts=await evaluate(window,`return {editor:scope.querySelectorAll('.moments-content-image-tile ${marker}').length,publish:scope.querySelectorAll('.image-grid-publish ${marker}').length,rows:Array.from(scope.querySelectorAll('.post-row'),n=>n.querySelectorAll('${marker}').length),styles:Array.from(scope.querySelectorAll('${marker}'),n=>({border:getComputedStyle(n).borderWidth,color:getComputedStyle(n).borderColor,exclude:n.hasAttribute('data-morrow-export-exclude')}))};`);
      assert.equal(counts.editor,1);assert.equal(counts.publish,1);assert.deepEqual(counts.rows,[1,1]);assert.ok(counts.styles.every(s=>s.exclude));
      const markerBounds=await evaluate(window,`return Array.from(scope.querySelectorAll('${marker}'),n=>{const image=n.parentElement.querySelector('img');if(!image)return null;const r=n.getBoundingClientRect(),i=image.getBoundingClientRect();return {parent:n.parentElement.className,marker:[r.x,r.y,r.width,r.height],image:[i.x,i.y,i.width,i.height]};}).filter(Boolean);`);
      assert.ok(markerBounds.length>=3);for(const bound of markerBounds)assert.ok(bound.marker.every((n,i)=>Math.abs(n-bound.image[i])<2),'Red marker escaped photo bounds: '+JSON.stringify(bound));counts.markerBounds=markerBounds;
      window.setSize(1180,1040);await pause(150);
      const toolbar=await evaluate(window,`return {width:innerWidth,buttons:Array.from(scope.querySelectorAll('.header-actions button'),n=>{const r=n.getBoundingClientRect();return {label:n.textContent,x:r.left,right:r.right,top:r.top,bottom:r.bottom};})};`);
      assert.ok(toolbar.buttons.every(b=>b.x>=0&&b.right<=toolbar.width+1),'Toolbar clipped at 1180px '+JSON.stringify(toolbar));
      await capture(window,'00-narrow-toolbar.png');window.setSize(1680,1040);await pause(150);counts.narrowToolbar=toolbar;
      await capture(window,'01-missing-markers.png');
      await setToggle(false);assert.equal(await evaluate(window,`return scope.querySelectorAll('${marker}').length;`),0);
      for(const f of beforeFiles)assert.equal(sha(await fsp.readFile(f.path)),f.sha256,'Checking modified project');
      return counts;
    });
    await check('Project and group changes refresh findings and retain the toggle',async()=>{
      await setToggle(true);await ready(2);await openProject(other.projectName,1);await ready(0);
      assert.equal(await evaluate(window,`return scope.querySelector('${toggle}').getAttribute('aria-pressed');`),'true');assert.equal(await evaluate(window,`return scope.querySelectorAll('${marker}').length;`),0);
      await openProject(project.projectName,2);await ready(2);await click(window,'.post-row:last-child .post-main');
      await waitFor(window,"scope.querySelector('.moments-content-editor textarea')?.value.includes('第一组')",'Group failed to change');
      assert.equal(await evaluate(window,`return scope.querySelectorAll('.moments-content-image-tile ${marker}').length;`),1);
      await capture(window,'02-group-one-markers.png');await click(window,'.post-row:first-child .post-main');
      await waitFor(window,"scope.querySelector('.moments-content-editor textarea')?.value.includes('第二组')",'Second group failed to open');
      for(const f of beforeFiles)assert.equal(sha(await fsp.readFile(f.path)),f.sha256,'Project switching modified data');
      return {projects:2,groups:2,missingInA:2,missingInB:0,filesUnchanged:true};
    });
    await check('Current, batch and full homepage exports exclude markers pixel-for-pixel',async()=>{
      const results={};
      await setToggle(false);const currentOff=await exportAction('.publish-column .preview-actions button:first-child',1);
      await setToggle(true);await ready(2);const currentOn=await exportAction('.publish-column .preview-actions button:first-child',1);
      results.current=await compareExports(currentOff,currentOn,'Current');
      await setToggle(false);const batchOff=await exportAction('.publish-column .preview-actions button:last-child',2);
      await setToggle(true);await ready(2);const batchOn=await exportAction('.publish-column .preview-actions button:last-child',2);
      results.batch=await compareExports(batchOff,batchOn,'Batch');
      if(await evaluate(window,"return Boolean(scope.querySelector('[aria-label=返回主页]'));"))await click(window,'[aria-label=返回主页]');
      await waitFor(window,"scope.querySelector('.timeline-screen')",'Homepage missing');
      await setToggle(false);const homeOff=await exportAction('.timeline-column .preview-actions button:last-child',1);
      await setToggle(true);await ready(2);const homeOn=await exportAction('.timeline-column .preview-actions button:last-child',1);
      results.homepage=await compareExports(homeOff,homeOn,'Homepage');
      return results;
    });
    await check('Real native file drag replaces only the target and clears its missing-source marker',async()=>{
      await click(window,'.post-row:first-child .post-main');await ready(2);
      const before=await projectUiState(window);
      const target=await evaluate(window,"const n=scope.querySelectorAll('.moments-content-image-tile')[1];n.scrollIntoView({block:'center'});const r=n.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};");
      window.webContents.debugger.attach('1.3');
      const data={items:[],files:[sources[1].filePath],dragOperationsMask:1};
      for(const type of ['dragEnter','dragOver','drop'])await window.webContents.debugger.sendCommand('Input.dispatchDragEvent',{type,...target,data});
      window.webContents.debugger.detach();
      await ready(1);
      await waitFor(window,`!scope.querySelectorAll('.moments-content-image-tile')[1]?.querySelector('${marker}')`,'Drop did not clear marker');
      await click(window,'.publish-action');
      await waitFor(window,"scope.querySelector('.header-actions [aria-label=保存项目]')&&!scope.querySelector('.header-actions [aria-label=保存项目]').disabled",'Save not ready');
      await click(window,'.header-actions [aria-label=保存项目]');
      await waitUntil(async()=>JSON.parse(await fsp.readFile(saved.filePath,'utf8')).posts.find(p=>p.id==='post-new').images[1]?.original?.sha256===sources[1].sha256,'Replacement original not persisted');
      const after=await projectUiState(window);assert.equal(after.images.length,before.images.length);assert.equal(after.images[0],before.images[0]);assert.equal(after.images[2],before.images[2]);
      const disk=JSON.parse(await fsp.readFile(saved.filePath,'utf8'));const kept=disk.posts.find(p=>p.id==='post-new').images;
      assert.equal(kept[0].id,imageList[0].id);assert.equal(kept[2].id,imageList[2].id);assert.equal(kept[1].original.sha256,sources[1].sha256);
      await openProject(other.projectName,1);await ready(0);await openProject(project.projectName,2);await ready(1);
      await capture(window,'03-drop-relinked.png');return {source:sources[1],position:2,otherPositionsPreserved:true,reopenedMissingCount:1};
    });
    await check('Native original relink removes final marker and enables byte-identical delivery',async()=>{
      await click(window,'[data-testid=delivery-export]');await waitFor(window,"scope.querySelector('[data-testid=delivery-result]')?.dataset.status==='error'",'Expected missing original block');
      assert.equal(await evaluate(window,"return scope.querySelectorAll('.delivery-issue-list li').length;"),1);
      choices.push({canceled:false,filePaths:[sources[3].filePath]});await click(window,'[data-testid=delivery-relink]');
      await waitFor(window,"scope.querySelector('.delivery-issue-list')?.innerText.includes('已关联原图')",'Relink failed');await ready(0);
      await click(window,'[aria-label=关闭交付输出结果]');
      assert.equal(delivery.uploads.length,0,'Missing originals must block sharing');
      assert.deepEqual(await fsp.readdir(delivery.services.downloads),[]);
      const deliver=async()=>{
        const {directory}=await delivery.deliver({window,click,waitFor,evaluate,project});
        assert.equal(directory,evidence.operations.findLast(n=>n.operation==='deliveryFinish').result.directory);
        await click(window,'[aria-label=关闭交付文案]');
        return directory;
      };
      const on=path.join(sandbox,'delivered-with-markers');
      await fsp.rename(await deliver(),on);
      await setToggle(false);
      const off=await deliver();
      const names=(await fsp.readdir(path.join(on,'1-发布排版'))).filter(name=>/\.jpe?g$|\.png$/i.test(name));
      assert.equal(names.length,3);
      const comparisons=await compareExports(names.map(name=>({filePath:path.join(off,'1-发布排版',name)})),names.map(name=>({filePath:path.join(on,'1-发布排版',name)})),'Delivery');
      for(const [folder,indices] of [['6-第一组',[3,4]],['7-第二组',[0,1,2]]])for(const [index,s]of indices.entries()){
        const group=folder.split('-')[1];assert.equal(sha(await fsp.readFile(path.join(on,folder,`${group}${index+1}${sources[s].extension}`))),sources[s].sha256);
      }
      await setToggle(true);await ready(0);await window.loadURL(baseUrl+'scripts/fixtures/moments-delivery.html');await waitFor(window,`scope.querySelector('${toggle}')?.getAttribute('aria-pressed')==='true'`,'Toggle preference not persisted');
      await openProject(project.projectName,2);await ready(0);await capture(window,'04-all-linked-after-reload.png');evidence.outputDirectory=on;
      return {originalCopies:5,allSourceHashesEqual:true,previews:comparisons,outputDirectory:on,toggleSurvivesReload:true};
    });
    // Reloading also requests the status bar. Let that IPC complete before
    // closing the isolated host so its response cannot race server shutdown.
    await waitUntil(()=>evidence.operations.every(operation=>operation.completedAt),'Unfinished desktop operation after reload');
    assert.deepEqual(escaped,[]);assert.deepEqual(evidence.consoleErrors,[]);assert.equal(choices.length,0);evidence.ok=true;
  }catch(error){evidence.error=error.stack;if(window&&!window.isDestroyed()){await capture(window,'failure-window.png');evidence.failureUi=await evaluate(window,"return scope.querySelector('.creation-app')?.innerText||scope.textContent.slice(-15000);").catch(()=>null);}throw error;}
  finally {dialog.showOpenDialog=originalDialog;ipcMain.handle=originalHandle;if(window&&!window.isDestroyed())window.destroy();await server.close();await fsp.writeFile(path.join(sandbox,'results.json'),JSON.stringify(evidence,null,2));await fsp.writeFile(path.join(evidenceRoot,'latest-original-status.json'),JSON.stringify({sandbox,ok:Boolean(evidence.ok),outputDirectory:evidence.outputDirectory,results:evidence.results},null,2));}
  console.log(JSON.stringify({ok:true,sandbox,tests:evidence.results.length,outputDirectory:evidence.outputDirectory},null,2));
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
