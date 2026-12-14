const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, BrowserWindow, ipcMain, dialog, clipboard } = require("electron");

const sharp = require("sharp");
const sourceRoot = path.resolve(__dirname, "..");
const evidenceRoot = process.env.MORROW_DUPLICATE_QA_DIR || path.resolve(sourceRoot, "../../data/qa/moments-duplicates");
fs.mkdirSync(evidenceRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(evidenceRoot, "browser-"));
const dataRoot = path.join(sandbox, "data");
fs.mkdirSync(dataRoot, { recursive: true });
process.env.MORROW_DATA_ROOT = dataRoot;
app.setPath("userData", path.join(sandbox, "electron-profile"));
fs.mkdirSync(path.join(sandbox, "downloads"));
app.setPath("downloads", path.join(sandbox, "downloads"));
app.on("window-all-closed", () => {});
const evidence = { sandbox, results: [], consoleErrors: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const testid = (id) => `[data-testid="caption-library-${id}"]`;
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
const noticeSelector = '[data-testid="moments-duplicate-notice"]';
async function nativeDrop(window, selector, files) {
  const point=await evaluate(window, `const n=q(${JSON.stringify(selector)});n.scrollIntoView({block:'center'});await new Promise(r=>requestAnimationFrame(r));const b=n.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};`);
  window.webContents.debugger.attach('1.3');
  try { for(const type of ['dragEnter','dragOver','drop']) await window.webContents.debugger.sendCommand('Input.dispatchDragEvent',{type,...point,data:{items:[],files,dragOperationsMask:1}}); }
  finally { window.webContents.debugger.detach(); }
}
async function run() {
  const { createServer }=await import('vite');const {default:react}=await import('@vitejs/plugin-react');
  const {createIsolatedLicenseService}=await import('./lib/isolated-license.mjs');
  const licenseService=await createIsolatedLicenseService(path.join(sandbox,'license'));
  const host=await import('../src/host/morrow-host.mjs'),creationHost=await import('../src/modules/creation-studio/host/creation-host.mjs');
  const main=host.createMorrowApiMiddleware({licenseService}),creation=creationHost.createCreationApiMiddleware();
  const escaped=[],choices=[],exports=[];let window;
  const server=await createServer({root:sourceRoot,configFile:false,logLevel:'error',plugins:[react(),{name:'duplicate-isolated-host',configureServer(vite){vite.middlewares.use((req,res,next)=>{if(!String(req.url).startsWith('/api/'))return next();Promise.resolve(main(req,res,()=>creation(req,res,()=>{escaped.push(req.url);res.statusCode=404;res.end('{}');}))).catch(e=>{res.statusCode=500;res.end(JSON.stringify({error:e.message}));});});}}],server:{host:'127.0.0.1',port:4187,strictPort:true}});
  await server.listen();const baseUrl='http://127.0.0.1:4187/';
  const request=async(endpoint,body)=>{const r=await fetch(baseUrl+'api/morrow/'+endpoint,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const result=await r.json();assert.ok(r.ok,JSON.stringify(result));return result;};
  const check=async(name,fn)=>{const detail=await fn();evidence.results.push({name,ok:true,detail});console.log('PASS '+name);};
  const originalDialog=dialog.showOpenDialog,originalHandle=ipcMain.handle.bind(ipcMain),originalClipboard=clipboard.readText();
  try {
    const library=await request('library-create',{name:'项目内重复提醒隔离验收'});assert.ok(library.directory.startsWith(dataRoot+path.sep));evidence.library=library.directory;
    const sources=[];
    for(let i=0;i<4;i++){
      const dir=path.join(sandbox,'originals',String(i));await fsp.mkdir(dir,{recursive:true});
      const filePath=path.join(dir,i<3?'同名照片.png':'另一项目照片.png');
      const bytes=await sharp({create:{width:420,height:560,channels:3,background:['#d24b39','#3095bb','#56a344','#a963bb'][i]}}).png().toBuffer();
      await fsp.writeFile(filePath,bytes);sources.push({filePath,hash:sha(bytes)});
    }
    const {images}=await request('creation/import-project-images',{filePaths:sources.map(s=>s.filePath)});
    const common='𝑀𝑎𝑐𝑎𝑜 𝑃𝑙𝑜𝑔 🇲🇴\n走走停停，收藏快乐。';
    const otherText='仅另一个客户使用过的配文 🧩';
    const post=(id,text,imageIndex,order)=>({id,text,images:[{...images[imageIndex],id:id+'-image'}],datetime:`2026-12-${String(10-order).padStart(2,'0')}`,manualOrder:order,location:'',visibility:'公开',layoutMode:'standard',likes:[],comments:[]});
    const project=(id,name,posts)=>({schemaVersion:8,projectId:id,projectName:name,createdAt:new Date().toISOString(),theme:'light',profile:{nickname:name,avatar:'',cover:'',signature:''},posts});
    const projectA=project('duplicate-a','重复提醒项目甲',[post('a-target','正在编辑的第三组',1,0),post('a-source',common,0,1),post('a-bottom','第一组独有文字',2,2)]);
    const projectB=project('duplicate-b','重复提醒项目乙',[post('b-source',otherText,3,0)]);
    const savedA=await request('creation/save-project',{project:projectA}),savedB=await request('creation/save-project',{project:projectB});
    const readA=async()=>JSON.parse(await fsp.readFile(savedA.filePath,'utf8'));
    const diskPost=async(id)=> (await readA()).posts.find(p=>p.id===id);
    const beforeB=sha(await fsp.readFile(savedB.filePath));
    dialog.showOpenDialog=async()=>{assert.ok(choices.length,'Unexpected native picker');return choices.shift();};
    ipcMain.handle=(channel,handler)=>originalHandle(channel,async(...args)=>{
      if(channel!=='creation:desktop-invoke')return handler(...args);
      const [,operation,payload]=args;
      if(operation==='capturePreviewPixels'){
        const result=await evaluate(window,`const n=qa('[data-morrow-capture-node]').find(n=>n.dataset.morrowCaptureNode===${JSON.stringify(payload.captureNodeId)});return {containsNotice:!!n?.querySelector(${JSON.stringify(noticeSelector)}),noticeText:q(${JSON.stringify(noticeSelector)})?.textContent||'',exclude:q(${JSON.stringify(noticeSelector)})?.hasAttribute('data-morrow-export-exclude')};`);
        (evidence.captures||=[]).push(result);assert.equal(result.containsNotice,false,'Duplicate warning leaked into captured phone');
      }
      const result=await handler(...args);if(operation==='saveSimulatorExport')exports.push(result.filePath);return result;
    });
    window=new BrowserWindow({width:1680,height:1100,show:false,webPreferences:{preload:path.join(sourceRoot,'electron/preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    window.webContents.on('console-message',e=>{if((e.level==='error'||e.level>=3)&&!e.message.includes('favicon.ico'))evidence.consoleErrors.push(e.message);});
    require('../electron/creation-desktop.cjs').registerCreationDesktopBridge({baseUrl,getMainWindow:()=>window,creationHost,requireValidLicense:()=>host.requireValidMorrowLicense(licenseService)});
    await window.loadURL(baseUrl+'scripts/fixtures/moments-delivery.html');
    await waitFor(window,"q('[aria-label=项目管理]')",'Simulator missing');
    const openProject=async(name,count)=>{
      await click(window,'[aria-label=项目管理]');
      await waitFor(window,`qa('.library-project').some(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)})`,'Project missing '+name);
      await evaluate(window,`qa('.library-project').find(n=>n.querySelector('.library-project-main strong')?.textContent===${JSON.stringify(name)}).querySelector('.library-project-actions button').dataset.qaOpen='true';`);
      await click(window,'[data-qa-open=true]');
      await waitFor(window,`!q('.library-overlay')&&qa('.post-row').length===${count}`,'Project did not open '+name);await pause(850);
    };
    const selectPost=async(text)=>{
      await evaluate(window,`const n=qa('.post-main').find(n=>n.querySelector('strong')?.textContent===${JSON.stringify(text)});if(!n)throw Error('Post missing '+${JSON.stringify(text)});n.dataset.qaSelect='true';`);
      await click(window,'[data-qa-select=true]');await evaluate(window,"qa('[data-qa-select]').forEach(n=>delete n.dataset.qaSelect);");
      await waitFor(window,`q('.moments-content-editor textarea')?.value===${JSON.stringify(text)}`,'Selected wrong post');
    };
    const dismiss=async()=>{if(await evaluate(window,`return !!q(${JSON.stringify(noticeSelector)});`))await click(window,'[data-testid="moments-duplicate-dismiss"]');};
    const warning=async(words)=>{
      await waitFor(window,`q(${JSON.stringify(noticeSelector)})`,'Expected duplicate warning');
      const text=await evaluate(window,`return q(${JSON.stringify(noticeSelector)}).textContent;`);
      for(const word of words.map(w=>w.replace('第一组','第1组').replace('第二组','第2组').replace('第三组','第3组')))assert.ok(text.includes(word),`Warning missing ${word}: ${text}`);
      return text;
    };
    const noWarning=async()=>{await pause(900);assert.equal(await evaluate(window,`return !!q(${JSON.stringify(noticeSelector)});`),false,'Unexpected duplicate notice');};
    const save=async()=>{await click(window,'.publish-action');await waitFor(window,"!q('[aria-label=保存项目]')?.disabled",'Save busy');await click(window,'[aria-label=保存项目]');await pause(500);};
    await openProject(projectA.projectName,3);
    await check('Loading, editing existing content and replacing its own image do not warn',async()=>{
      await noWarning();await selectPost(common);await noWarning();
      await nativeDrop(window,'.moments-content-image-tile', [sources[0].filePath]);await pause(500);await noWarning();
      await fill(window,'.moments-content-editor textarea',common);await noWarning();
      await save();assert.equal((await diskPost('a-source')).text,common);
      return {existingContentExcluded:true,replaceSelfExcluded:true};
    });
    await check('Different photos sharing a filename are not duplicates',async()=>{
      await selectPost('正在编辑的第三组');
      choices.push({canceled:false,filePaths:[sources[2].filePath]});await click(window,'.moments-content-image-add');
      await waitFor(window,"qa('.moments-content-image-tile').length===2",'Native picker did not add image');
      // This photo exists in group one and must warn despite sharing another image name.
      const text=await warning(['第一组']);await dismiss();
      // A fourth source with the same basename but different bytes is not in this project.
      const uniquePath=path.join(sandbox,'unique','同名照片.png');await fsp.mkdir(path.dirname(uniquePath));await fsp.copyFile(sources[3].filePath,uniquePath);
      choices.push({canceled:false,filePaths:[uniquePath]});await click(window,'.moments-content-image-add');
      await waitFor(window,"qa('.moments-content-image-tile').length===3",'Same-name unique photo not added');await noWarning();
      return {sameNameDifferentBytesNotDuplicate:true,knownSourceStillWarns:text};
    });
    await check('Native same-source addition and same-group repetition report exact groups and save intact',async()=>{
      await nativeDrop(window,'.moments-content-image-add',[sources[0].filePath]);
      await waitFor(window,"qa('.moments-content-image-tile').length===4",'Drag addition failed');const first=await warning(['第二组']);await capture(window,'01-added-duplicate-photo.png');await dismiss();
      choices.push({canceled:false,filePaths:[sources[0].filePath]});await click(window,'.moments-content-image-add');
      await waitFor(window,"qa('.moments-content-image-tile').length===5",'Second duplicate addition failed');const same=await warning(['第二组','第三组']);
      await save();const stored=await diskPost('a-target');assert.equal(stored.images.length,5);assert.equal(stored.images[3].original.sha256,sources[0].hash);assert.equal(stored.images[4].original.sha256,sources[0].hash);assert.notEqual(stored.images[3].id,stored.images[4].id);
      await dismiss();return {first,sameGroup:same,persistedPhotos:5,distinctInternalIds:true};
    });
    await check('Replacing a photo warns but retains all positions and original content',async()=>{
      await nativeDrop(window,'.moments-content-image-tile:first-child',[sources[0].filePath]);const text=await warning(['第二组','第三组']);
      assert.equal(await evaluate(window,"return qa('.moments-content-image-tile').length;"),5);await save();const stored=await diskPost('a-target');assert.equal(stored.images[0].original.sha256,sources[0].hash);assert.equal(stored.images[1].original.sha256,sources[2].hash);await dismiss();
      return {text,replacementSaved:true,remainingPhotosPreserved:true};
    });
    await check('Typing and pasting duplicate captions warn without blocking exact text persistence',async()=>{
      await fill(window,'.moments-content-editor textarea',common);const typed=await warning(['配文','第二组']);await save();assert.equal((await diskPost('a-target')).text,common);await dismiss();
      await fill(window,'.moments-content-editor textarea','暂时的独有文字');await noWarning();
      await click(window,'.moments-content-editor textarea');window.webContents.selectAll();clipboard.writeText(common);window.webContents.paste();
      const pasted=await warning(['配文','第二组']);assert.equal(await evaluate(window,"return q('.moments-content-editor textarea').value;"),common);await save();await dismiss();
      return {typed,pasted,exactMultilineEmojiSaved:true};
    });
    await check('Selecting a library caption warns and completes its real project save',async()=>{
      await fill(window,'.moments-content-editor textarea','文案库选用前的独有文案');await save();await dismiss();
      await click(window,testid('open'));await waitFor(window,`qa('${testid('entry')}').length>0`,'Caption picker did not load');await fill(window,testid('search'),'收藏快乐');
      await click(window,testid('select'));await waitFor(window,`!q('${testid('dialog')}')`,'Caption selection did not complete');const text=await warning(['配文','第二组']);
      assert.equal((await diskPost('a-target')).text,common);await capture(window,'02-selected-duplicate-caption.png');await dismiss();return {text,selectionSaved:true};
    });
    await check('Warnings stay outside the phone export and cannot block export',async()=>{
      await fill(window,'.moments-content-editor textarea','导出提示前过渡');await pause(600);await fill(window,'.moments-content-editor textarea',common);await warning(['配文']);
      assert.equal(await evaluate(window,`return q(${JSON.stringify(noticeSelector)}).hasAttribute('data-morrow-export-exclude');`),true);
      await click(window,'.publish-column .preview-actions button:first-child');await waitUntil(()=>exports.length===1,'Real export did not finish',60000);
      assert.ok((await fsp.stat(exports[0])).size>1000);assert.ok(evidence.captures.length>0);assert.ok(evidence.captures.every(c=>!c.containsNotice));
      if(await evaluate(window,"return !!q('[aria-label=关闭导出提醒]');"))await click(window,'[aria-label=关闭导出提醒]');await dismiss();
      return {file:exports[0],captureExcluded:true};
    });
    await check('Project switches clear old notices and comparisons never span projects',async()=>{
      await openProject(projectB.projectName,1);await noWarning();await selectPost(otherText);
      await fill(window,'.moments-content-editor textarea',common);await noWarning();await save();
      await openProject(projectA.projectName,3);await noWarning();await selectPost(common);
      await fill(window,'.moments-content-editor textarea',otherText);await noWarning();await save();
      return {projectsIsolated:true,openedExistingDuplicatesDoNotWarn:true};
    });
    await check('Reordering groups updates reported group numbers',async()=>{
      // Use native pointer input against the actual handle and destination row.
      const drag=await evaluate(window,`const rows=qa('.post-row');rows.at(-1).scrollIntoView({block:'end'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const n=rows.find(n=>n.querySelector('.post-main strong')?.textContent===${JSON.stringify(common)})?.querySelector('.post-drag');const a=n.getBoundingClientRect(),b=rows.at(-1).getBoundingClientRect();return {from:{x:Math.round(a.left+a.width/2),y:Math.round(a.top+a.height/2)},to:{x:Math.round(a.left+a.width/2),y:Math.round(b.top+b.height/2)}};`);
      window.webContents.sendInputEvent({type:'mouseMove',...drag.from});window.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...drag.from});
      for(let step=1;step<=16;step++){window.webContents.sendInputEvent({type:'mouseMove',button:'left',buttons:['left'],x:drag.from.x,y:Math.round(drag.from.y+(drag.to.y-drag.from.y)*step/16)});await pause(35);}
      window.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...drag.to});
      await waitFor(window,`qa('.post-row').at(-1)?.querySelector('.post-main strong')?.textContent===${JSON.stringify(common)}`,'Native group reorder did not finish');
      await selectPost(otherText);await fill(window,'.moments-content-editor textarea',common);const text=await warning(['配文','第一组']);assert.ok(!text.includes('第2组'),'Warning used stale group number');await save();await dismiss();
      return {text,updatedGroupNumber:true};
    });
    await check('Copying into another project reports its duplicate group and still completes',async()=>{
      if(await evaluate(window,"return !!q('[aria-label=返回主页]');"))await click(window,'[aria-label=返回主页]');
      await waitFor(window,"q('.timeline-screen')",'Timeline missing');await click(window,'[data-post-id="a-source"]','right');
      await click(window,'.post-copy-context-menu [role=menuitem]:first-child');
      await waitFor(window,"q('.post-copy-target input[value=duplicate-b]')",'Copy target missing');await click(window,'.post-copy-target input[value=duplicate-b]');await click(window,'.post-copy-dialog button[type=submit]');
      await waitFor(window,"!q('.post-copy-dialog')",'Copy did not finish');const text=await warning(['重复提醒项目乙','第二组']);
      const b=JSON.parse(await fsp.readFile(savedB.filePath,'utf8'));assert.equal(b.posts.length,2);assert.ok(b.posts.every(p=>p.text===common));await capture(window,'03-copy-target-duplicate.png');return {text,targetPosts:2};
    });
    for(const source of sources)assert.equal(sha(await fsp.readFile(source.filePath)),source.hash,'An original input changed');
    assert.deepEqual(escaped,[]);assert.deepEqual(evidence.consoleErrors,[]);assert.equal(choices.length,0);evidence.ok=true;
  }catch(error){evidence.error=error.stack;if(window&&!window.isDestroyed()){await capture(window,'failure.png');evidence.failureUi=await evaluate(window,"return {document:document.body.innerText,shadow:scope.textContent.slice(-14000)};").catch(()=>null);}throw error;}
  finally {clipboard.writeText(originalClipboard);dialog.showOpenDialog=originalDialog;ipcMain.handle=originalHandle;if(window&&!window.isDestroyed())window.destroy();await server.close();await fsp.writeFile(path.join(sandbox,'results.json'),JSON.stringify(evidence,null,2));await fsp.writeFile(path.join(evidenceRoot,'latest-browser.json'),JSON.stringify({sandbox,ok:!!evidence.ok,tests:evidence.results.length},null,2));}
  console.log(JSON.stringify({ok:true,sandbox,tests:evidence.results.length},null,2));
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1);});
