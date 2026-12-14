const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { renderMediaAnnotationBuffer } = require("../src/modules/shared/media-annotation/quad-node.cjs");
const root = path.resolve(__dirname, "..");
const temporaryProfile = fs.mkdtempSync(path.join(os.tmpdir(), "morrow-privacy-parity-"));
const evidenceDirectory = path.resolve(root, "../../data/qa/2026-11-19-privacy-render/browser-parity");
fs.mkdirSync(evidenceDirectory, { recursive: true });
app.setPath("userData", temporaryProfile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = (window, body) => window.webContents.executeJavaScript(`(async()=>{${body}})()`);
async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(50);
  }
  throw new Error(message);
}
async function settle(window) {
  await evaluate(window, "await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));");
  await pause(100);
}
async function parity(window) {
  return evaluate(window, `
    const editor = document.querySelector('.media-quad-privacy-canvas');
    if (editor) window.__lastPrivacyCanvas = editor;
    const reference = editor || window.__lastPrivacyCanvas;
    return [...document.querySelectorAll('#parity-previews .morrow-privacy-preview-image')].map(wrapper => {
      const canvas = wrapper.querySelector('canvas');
      const image = wrapper.querySelector('img');
      const expected = document.createElement('canvas'); expected.width = canvas.width; expected.height = canvas.height;
      const fit = getComputedStyle(wrapper).getPropertyValue('--morrow-image-fit').trim();
      const scale = Math[fit === 'contain' ? 'min' : 'max'](canvas.width/image.naturalWidth, canvas.height/image.naturalHeight);
      const width = image.naturalWidth*scale, height = image.naturalHeight*scale;
      expected.getContext('2d').imageSmoothingEnabled=window.__privacyRecipe.privacy.effect!=='pixelate';
      expected.getContext('2d').drawImage(reference, (canvas.width-width)/2, (canvas.height-height)/2, width, height);
      const actual = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const wanted = expected.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let mismatches=0, maximum=0;
      for(let i=0;i<actual.length;i++) {const diff=Math.abs(actual[i]-wanted[i]);if(diff) mismatches++; maximum=Math.max(maximum,diff);}
      return {name:wrapper.className, mismatches, maximum, naturalWidth:image.naturalWidth, naturalHeight:image.naturalHeight, width:canvas.width,height:canvas.height};
    });
  `);
}
async function drag(window, from, to) {
  window.webContents.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y });
  window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: from.x, y: from.y });
  for (let step = 1; step <= 12; step++) {
    window.webContents.sendInputEvent({ type: 'mouseMove', button: 'left', buttons: ['left'], x: Math.round(from.x+(to.x-from.x)*step/12), y: Math.round(from.y+(to.y-from.y)*step/12) });
    await pause(15);
  }
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: to.x, y: to.y });
  await settle(window);
}
async function exportParity(window, label) {
  const fixture = await evaluate(window, "return { source: document.querySelector('.media-annotation-image-stage img').src, recipe: window.__privacyRecipe };");
  const original = Buffer.from(fixture.source.split(',')[1], 'base64');
  const rendered = await renderMediaAnnotationBuffer(original, fixture.recipe);
  fs.writeFileSync(path.join(evidenceDirectory, `${label}-export.png`), rendered.buffer);
  const stats = await evaluate(window, `
    const image=new Image();image.src=${JSON.stringify(`data:image/png;base64,` + rendered.buffer.toString('base64'))};await image.decode();
    const width=image.naturalWidth,height=image.naturalHeight;
    const actual=document.createElement('canvas');actual.width=width;actual.height=height;
    actual.getContext('2d').drawImage(image,0,0);
    const expected=document.createElement('canvas');expected.width=width;expected.height=height;
    expected.getContext('2d').imageSmoothingEnabled=window.__privacyRecipe.privacy.effect!=='pixelate';
    expected.getContext('2d').drawImage(document.querySelector('.media-quad-privacy-canvas'),0,0,width,height);
    const a=actual.getContext('2d').getImageData(0,0,width,height).data;
    const b=expected.getContext('2d').getImageData(0,0,width,height).data;
    let total=0,count=0,maximum=0;
    for(let y=4;y<height-4;y+=4)for(let x=4;x<width-4;x+=4){
      const i=(y*width+x)*4;
      if(b[i+3]!==255 || [[-3,0],[3,0],[0,-3],[0,3]].some(([dx,dy])=>b[((y+dy)*width+x+dx)*4+3]!==255))continue;
      for(let channel=0;channel<3;channel++){const d=Math.abs(a[i+channel]-b[i+channel]);total+=d;maximum=Math.max(maximum,d);count++;}
    }
    return {width,height,samples:count,mean:total/count,maximum};
  `);
  assert.ok(stats.samples > 10000, '导出比对必须覆盖足够多的真实选区像素');
  assert.ok(stats.mean < 2, `${label} 导出必须保持与编辑器同一强度、网格和像素源: ${JSON.stringify(stats)}`);
  return stats;
}
async function run() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const server = await createServer({ root, configFile: false, plugins: [react()], logLevel: "error", server: { host: "127.0.0.1", port: Number(process.env.MORROW_PRIVACY_TEST_PORT) || 0, strictPort: true } });
  await server.listen();
  const window = new BrowserWindow({ width: 1600, height: 1000, show: true, webPreferences: { partition: `privacy-parity-${Date.now()}`, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors = [];
  window.webContents.on("console-message", (event) => { if ((event.level === "error" || event.level >= 3) && !event.message.includes("404")) errors.push(event.message); });
  const results=[];
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/media-privacy-parity.html`);
    await waitFor(window, "document.querySelector('.media-quad-privacy-canvas')?.width > 100 && document.querySelector('.parity-thumbnail img')?.naturalWidth === 2400", "原图或编辑器未载入");
    await settle(window);
    const checkParity=async(label)=>{ const result=await parity(window); result.forEach(item=>{assert.equal(item.maximum,0,`${label}: ${item.name} 与编辑器像素不一致`);assert.equal(item.naturalWidth,2400,'缩略预览必须读取原图');}); results.push({name:label,views:result}); };
    await checkParity("强模糊在大图、含留白预览和裁切缩略图一致");
    results.push({name:'强模糊发布导出像素对比',stats:await exportParity(window,'blur')});
    fs.writeFileSync(path.join(evidenceDirectory,'blur-editor.png'),(await window.webContents.capturePage()).toPNG());
    const opacity = await evaluate(window, `
      const canvas=document.querySelector('.media-quad-privacy-canvas'), c=canvas.getContext('2d');
      const sample=(x,y)=>[...c.getImageData(Math.floor(x*canvas.width),Math.floor(y*canvas.height),1,1).data];
      return {thin:sample(.5,.065),edge:sample(.001,.5),center:sample(.5,.5),outside:sample(.9,.1),fill:getComputedStyle(document.querySelector('.media-quad-privacy-svg polygon')).fill};
    `);
    assert.equal(opacity.thin[3],255,'窄条强模糊必须完全不透明');
    assert.equal(opacity.edge[3],255,'贴原图边缘的模糊不能漏出原图');
    assert.equal(opacity.center[3],255,'选区内部必须完全不透明');
    assert.equal(opacity.outside[3],0,'选区外必须保留底图');
    assert.match(opacity.fill,/rgba\(0, 0, 0, 0\)|transparent/,'编辑选区填色不能改变效果颜色');
    results.push({name:'强模糊不透底且无编辑器蓝色蒙版',opacity});
    await evaluate(window, "[...document.querySelectorAll('.media-annotation-effect-tabs button')].find(b=>b.textContent==='马赛克').click();");
    await settle(window);
    await checkParity("马赛克所有视图一致");
    await evaluate(window, `const slider=document.querySelector('.media-annotation-intensity input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,'18');slider.dispatchEvent(new Event('input',{bubbles:true}));`);
    await settle(window);
    assert.equal(await evaluate(window,"return window.__privacyRecipe.privacy.intensity;"),18,'强度应立即保存到全图配方');
    await checkParity("修改全图强度后所有选区和视图同步");
    results.push({name:'马赛克发布导出像素对比',stats:await exportParity(window,'pixelate')});
    fs.writeFileSync(path.join(evidenceDirectory,'pixelate-editor.png'),(await window.webContents.capturePage()).toPNG());
    const stage=await evaluate(window,"const r=document.querySelector('.media-annotation-image-stage').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};");
    const point=(x,y)=>({x:Math.round(stage.left+stage.width*x),y:Math.round(stage.top+stage.height*y)});
    await drag(window,point(.88,.1),point(.98,.24));
    const added=await evaluate(window,"return window.__privacyRecipe.privacy.regions.at(-1);");
    assert.equal(await evaluate(window,"return window.__privacyRecipe.privacy.regions.length;"),4,'真实鼠标必须创建新选区');
    await checkParity("真实鼠标新增不同尺寸区域后像素同步");
    await drag(window,point(.93,.17),point(.88,.2));
    const moved=await evaluate(window,"return window.__privacyRecipe.privacy.regions.at(-1);");
    assert.ok(moved.points[0].x < added.points[0].x-.035,'整体拖动必须移动选区');
    assert.ok(Math.abs((moved.points[1].x-moved.points[0].x)-(added.points[1].x-added.points[0].x))<.005,'整体拖动不能改变选区大小');
    await checkParity("真实鼠标整体拖动后像素同步");
    await drag(window,point(moved.points[2].x,moved.points[2].y),point(.98,.32));
    const deformed=await evaluate(window,"return window.__privacyRecipe.privacy.regions.at(-1);");
    assert.ok(deformed.points[2].x > moved.points[2].x+.035,'角点必须独立移动');
    assert.deepEqual(deformed.points[0],moved.points[0],'拖动单个角不能移动其他角');
    await checkParity("真实鼠标四角变形后像素同步");
    results.push({name:'真实鼠标新增、移动、角点编辑',added:added.points,moved:moved.points,deformed:deformed.points});
    const before=await evaluate(window,"return JSON.stringify(window.__privacyRecipe);");
    await evaluate(window,"document.querySelector('[aria-label=\"关闭图片打码\"]').click();");
    await settle(window);
    await checkParity("关闭编辑器后效果不变");
    await evaluate(window,"window.__privacyFixture.open();");
    await waitFor(window,"document.querySelector('.media-quad-privacy-canvas')?.width > 100","编辑器重开失败");
    await settle(window);
    assert.equal(await evaluate(window,"return JSON.stringify(window.__privacyRecipe);"),before,'重开不能改变已保存配方');
    await checkParity("重开编辑器效果不变");
    await evaluate(window,"window.__privacyFixture.togglePrivacy();");
    await settle(window);
    assert.equal(await evaluate(window,"return document.querySelector('.parity-thumbnail canvas').getContext('2d').getImageData(0,0,240,240).data.some((v,i)=>i%4===3&&v);"),false,'隐藏开关必须清空预览打码');
    await evaluate(window,"window.__privacyFixture.togglePrivacy();");
    await settle(window);
    await checkParity("隐藏再显示恢复相同像素");
    const screenshot=await window.webContents.capturePage();
    fs.writeFileSync(path.join(evidenceDirectory,'parity-editor.png'),screenshot.toPNG());
    assert.deepEqual(errors,[],"浏览器出现渲染错误");
    const report={isolated:true,evidenceDirectory,results,errors};
    fs.writeFileSync(path.join(evidenceDirectory,'report.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
  } finally {window.destroy();await server.close();}
}
app.whenReady().then(run).then(()=>app.quit()).catch(error=>{console.error(error);app.exit(1);});
