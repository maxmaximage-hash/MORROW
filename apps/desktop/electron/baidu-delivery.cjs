"use strict";

const { BrowserWindow, session } = require("electron");
const fs = require("node:fs/promises");
const { createReadStream, constants } = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { visibleAction } = require("./baidu-delivery-page.cjs");

const ROOT = "/新版交付文件夹";
const DISK = "https://pan.baidu.com";
const locationFor = target => DISK + "/disk/main#/index?category=all&path=" + encodeURIComponent(target);
const partition = "persist:morrow-baidu-delivery-v1";
const allowedNavigation = url => {
  try {
    const target = new URL(url);
    return !target.username && !target.password && [DISK, "https://passport.baidu.com", "https://wappass.baidu.com"].includes(target.origin);
  } catch { return false; }
};
let drive;
let busy = false;

function createDrive(parentWindow) {
  if (drive && !drive.isDestroyed()) return drive;
  const isolated = session.fromPartition(partition);
  isolated.setPermissionRequestHandler((_wc, _permission, finish) => finish(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  // Never grant the remote window a local Host, local filesystem API, IPC
  // bridge, browser extension or access to MORROW's own storage partition.
  isolated.webRequest.onBeforeRequest((request,done)=>{
    const dest = new URL(request.url);
    const allowed = /^(?:https|wss):$/.test(dest.protocol) && /(^|\.)(baidu\.com|bdstatic\.com|baidubce\.com|baidupcs\.com|bcebos\.com|baiducontent\.com|baidubce\.net)$/.test(dest.hostname);
    done({cancel: !allowed && !["blob:","data:","about:"].includes(dest.protocol)});
  });
  const window = new BrowserWindow({
    parent: parentWindow, show: false, title: "百度网盘 · MORROW 交付", width: 1160, height: 800, minWidth: 880, minHeight: 640,
    webPreferences: { partition, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false, backgroundThrottling: false },
  });
  const wc = window.webContents;
  const restrict = (event,url) => { if (!allowedNavigation(url)) event.preventDefault(); };
  wc.on("will-navigate",restrict);
  wc.on("will-redirect", (event,url,_inPlace,isMainFrame) => { if (isMainFrame) restrict(event,url); });
  wc.setWindowOpenHandler(({url}) => {
    if (window.isVisible() && allowedNavigation(url)) void window.loadURL(url).catch(()=>{});
    return {action:"deny"};
  });
  window.on("closed",()=>{ if (drive === window) drive = null; });
  drive = window;
  return window;
}
async function openBaiduLogin({parentWindow}) {
  const window = createDrive(parentWindow);
  window.show();
  if (!busy) void window.loadURL(locationFor(ROOT)).catch(()=>{});
  return {opened:true};
}

async function cleanShare(raw) {
  // The result must be the configured share with automatic code filling.
  if (!/https:\/\/pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+\?pwd=[a-zA-Z0-9]{4}(?![a-zA-Z0-9])/.test(raw)) return null;
  const { extractDeliveryLink } = await import("../src/modules/shared/delivery-copy.js");
  try {
    const { link, code } = extractDeliveryLink(raw);
    return { url: link, code };
  } catch { return null; }
}

function component(name) {
  return typeof name === "string" && name.length && !name.startsWith(".") && name.trim() === name &&
    !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) && !name.endsWith(".");
}
const normal = name => name.normalize("NFC");
const nameKey = name => normal(name).toLowerCase();
function planFiles(files,customer) {
  if (!component(customer) || !Array.isArray(files) || !files.length) throw Error("客户名或交付清单无效");
  const groups = new Map(), keys = new Set();
  for (const {relativePath,bytes,sha256} of files) {
    const parts = relativePath.split("/");
    if (parts.length !== 2 || !parts.every(component) || !/^\d+-.+/.test(parts[0]) ||
      !/\.(?:png|jpe?g|avif|gif|webp|heic|heif|tiff?|bmp|dng|cr[23]|arw|nef|raf|orf|rw2|livp|libp|mov|mp4|m4v|txt)$/i.test(parts[1]) ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256) || keys.has(nameKey(relativePath))) throw Error("交付清单有重复或无效文件，已阻止上传");
    keys.add(nameKey(relativePath));
    const [folder,name]=parts.map(normal);
    if (!groups.has(folder)) groups.set(folder,new Map());
    groups.get(folder).set(name,bytes);
  }
  const required = ["1-发布排版","2-人像精修汇总","3-环境图汇总","4-头像背景图","5-人物原图","6-第一组"];
  for (const folder of required) if(!groups.has(folder)) throw Error(folder + " 文件夹缺少素材，无法完整上传");
  return groups;
}
async function prepare(directory,staged,files,tick,guard) {
  const real = await fs.realpath(directory);
  if (real.normalize("NFC") !== path.resolve(directory).normalize("NFC")) throw Error("交付目录已移动，请重新核对");
  if (staged) await fs.mkdir(staged);
  let current=0;
  for (const file of files) {
    guard();
    const source=path.join(real,file.relativePath);
    const target=staged ? path.join(staged,file.relativePath) : source;
    if (normal(await fs.realpath(source)) !== normal(source) || !(await fs.lstat(source)).isFile()) throw Error("素材路径已经变化，请重新交付");
    if (staged) {
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.copyFile(source,target,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    }
    let bytes=0;
    const digest = crypto.createHash("sha256");
    for await(const chunk of createReadStream(target)){ guard();bytes+=chunk.length;digest.update(chunk); }
    if(bytes!==file.bytes || digest.digest("hex")!==file.sha256) throw Error(file.relativePath+" 已变化，已停止上传");
    tick({label:"正在核对本地交付文件",current:++current,total:files.length});
  }
}
function sizeMatches(expected,size) {
  if(!size) return false;
  const [digits,unit]=size;
  const exponent = ["B","KB","MB","GB","TB"].indexOf(unit === "字节" ? "B" : unit.toUpperCase());
  if(exponent < 0 || !Number.isFinite(Number(digits))) return false;
  const decimals=(digits.split(".")[1]||"").length;
  return Number((expected / (1024**exponent)).toFixed(decimals)) === Number(digits);
}

async function uploadAndShare({
  parentWindow, directory, customer, files, taskId, resumeUploaded = false,
  onUploaded = async () => {}, onProgress = () => {}, shouldCancel = () => false,
}) {
  if (busy) throw Error("已有百度网盘交付在进行");
  const plan = planFiles(files,customer);
  const target = ROOT + "/" + normal(customer);
  if (!path.isAbsolute(directory) || normal(path.basename(directory)) !== normal(customer)) {
    throw Error("本地交付文件夹与客户名不一致");
  }
  // An exclusive, anonymous receipt must survive an app restart or a lost
  // response. Never send a second create request for the same delivery.
  const data = process.env.MORROW_DATA_ROOT || path.join(process.env.HOME,"引力环球","软件开发中台","MORROW","data");
  const task = taskId || JSON.stringify([directory, files.map(f=>[f.relativePath,f.sha256]).sort()]);
  const key = crypto.createHash("sha256").update(task).digest("hex");
  const receipt = path.join(data,".delivery","share-submitted",key);
  const checkExisting = "本次交付已提交创建分享，请在百度网盘中核对已有分享。未重复上传或创建链接";
  let temporary, window, started=false, complete=resumeUploaded, submitted=false, userWait=0, prompts=0;
  busy = true;
  const manual = message => Object.assign(Error(message), { requiresUser:true });
  const guard = () => {
    if (shouldCancel() || parentWindow?.isDestroyed() || window?.isDestroyed()) throw Error("已中止网盘交付，云端可能已有部分文件，请先核对");
  };
  const run = async (action,fields) => {
    guard();
    const wc=window.webContents;
    if (!wc.getURL().startsWith(DISK+"/disk/")) return null;
    const code = "(" + visibleAction.toString() + ")(" + JSON.stringify(action) + "," + JSON.stringify(fields) + ")";
    return wc.executeJavaScriptInIsolatedWorld(153,[{code}],true);
  };
  async function navigate(folder) {
    guard();
    const navigation = window.loadURL(locationFor(folder));
    let timeout;
    try {
      await Promise.race([navigation, new Promise((_,reject) => { timeout = setTimeout(reject, 30000); })]);
    } catch (error) {
      guard();
      // The service can redirect a disk URL to its sign-in page.
      if (error.code === "ERR_ABORTED" && allowedNavigation(window.webContents.getURL())) return;
      window.webContents.stop();
      throw Error("无法访问百度网盘，请检查网络后重试");
    } finally { clearTimeout(timeout); }
  }
  const access = async () => {
    guard();
    const wc = window.webContents;
    const url = wc.getURL();
    if (wc.isLoadingMainFrame()) return "loading";
    if (!allowedNavigation(url)) throw Error("无法确认百度网盘页面，操作已停止");
    if (!url.startsWith(DISK+"/disk/")) return "verify";
    try { return await run("access",{}); }
    catch (error) {
      guard();
      if (wc.isLoadingMainFrame() || url!==wc.getURL()) return "loading";
      throw error;
    }
  };
  async function page(action,fields) {
    let state = await access();
    if (state === "loading") return null;
    if (state === "verify") {
      if (++prompts > 3) throw manual("网盘仍需要验证，请在官方窗口核对登录状态后重试");
      const start = Date.now();
      onProgress({label:"请在百度网盘官方窗口完成登录或安全验证",current:0,total:0});
      window.show();
      while (state !== "disk") {
        guard();
        if (Date.now()-start > 300000) throw manual("百度网盘登录或验证超时，请完成后重试");
        await delay(350);
        state = await access();
      }
      userWait += Date.now()-start;
      window.hide();
      onProgress({label:"验证已完成，正在继续网盘交付",current:0,total:0});
      // On macOS a previously shown then hidden Chromium window suspends
      // directory selection. Before starting any upload use a fresh, always
      // background window in the same authenticated browser partition.
      if (action === "ready" && !started && !complete) {
        window.destroy();
        window = createDrive(parentWindow);
        await navigate(fields.path);
        return null;
      }
      // Authentication commonly lands on the user's home directory.
      // Only re-navigate while reading a directory, never during a transfer
      // or after a share request has been submitted.
      if (action === "ready" && !(await run("ready",fields))) {
        await navigate(fields.path);
        return null;
      }
    }
    return run(action,fields);
  }
  const wait = async(test,message,seconds=25,step=350) => {
    const end=Date.now()-userWait+seconds*1000;
    do{
      guard();
      const value=await test();
      if(value) return value;
      await delay(step);
    }while(Date.now()-userWait<end);
    throw manual(message);
  };
  async function listing(folder,login=false,sizes=false) {
    await navigate(folder);
    let restored = false;
    await wait(async()=>{
      const state = await page("ready",{path:folder});
      if (state || !login || restored || window.webContents.isLoadingMainFrame()) return state;
      const url = new URL(window.webContents.getURL());
      const route = new URLSearchParams(url.hash.split("?").pop()).get("path");
      if (url.origin === DISK && url.pathname.startsWith("/disk/") && (!route || route === "/")) {
        restored = true;
        await navigate(folder);
      }
      return null;
    },login ? "未找到「新版交付文件夹」，请在网盘根目录核对文件夹和登录状态" :
      "无法确认百度网盘中的「"+folder+"」，请核对上传状态和网页目录");
    const switchHint = "无法核实网盘文件列表。请点网盘右上角「列表视图」显示文件名和大小，" +
      (complete ? "再重试核对已上传的目录，无需重复上传" : "再重试，尚未提交上传");
    const view = await wait(()=>page("view",{path:folder,sizes,switch:true}),switchHint,8);
    if (view === "unknown") throw manual(switchHint);
    if (view === "changed") {
      await wait(async()=>await page("view",{path:folder,sizes,switch:false}) === "list",switchHint,8);
    }
    const entries = new Map();
    let customerOffset, expectedCount;
    for(let i=0;i<2000;i++){
      const state=await page("list",{path:folder,rewind:i===0});
      if(!state) throw Error("网盘目录已切换，已中止操作");
      if(state.reset){await delay(250);continue;}
      expectedCount ??= state.count;
      if(expectedCount !== state.count) throw manual("网盘目录发生变化，请核对后重试");
      for(const row of state.entries) {
        entries.set(row.name,row.size);
        if (row.name === normal(customer)) customerOffset = state.offset;
      }
      if(entries.size===state.count) {
        if (sizes && [...entries.values()].some(size=>!size)) throw manual(switchHint);
        return {entries, customerOffset};
      }
      if(!state.more) break;
      await delay(250);
    }
    throw manual("未能核实网盘全部文件，请检查网盘列表和上传进度");
  }
  async function upload(clients) {
    // Stay on the same volume so APFS can clone files cheaply. The upload
    // input only receives the verified whitelist, never the source folder.
    temporary=await fs.mkdtemp(path.join(path.dirname(directory),".morrow-baidu-"));
    const staged=path.join(temporary,customer);
    await prepare(directory,staged,files,onProgress,guard);
    onProgress({label:"已核验全部素材，正在提交百度网盘",current:0,total:files.length});
    const {entries:latest} = await listing(ROOT);
    if (latest.size !== clients.size || [...latest.keys()].some(name => !clients.has(name))) {
      throw manual("网盘目录已变化，请检查客户文件夹后重试");
    }
    const marker=crypto.randomUUID();
    await wait(()=>page("upload",{path:ROOT,count:clients.size,customer:normal(customer),marker}),"网盘网页无法选择整个文件夹。请检查登录与上传权限",12);
    const wc=window.webContents;
    const debug=wc.debugger;
    if (debug.isAttached()) throw Error("当前网盘窗口忙，请关闭后重试");
    debug.attach("1.3");
    try {
      const doc=await debug.sendCommand("DOM.getDocument");
      const {nodeId}=await debug.sendCommand("DOM.querySelector",{nodeId:doc.root.nodeId,selector:'input[webkitdirectory][data-morrow-folder="'+marker+'"]'});
      if(!nodeId || !(await page("ready",{path:ROOT}))) throw Error("网盘文件夹选择已失效");
      guard();
      started=true;
      await debug.sendCommand("DOM.setFileInputFiles",{nodeId,files:[staged]});
    }finally{if(debug.isAttached())debug.detach();}
    onProgress({label:"正在上传至新版交付文件夹",current:0,total:0});
    let active=false;
    const start=Date.now()-userWait;
    await wait(async()=>{
      const state=await page("transfer",{path:ROOT});
      const elapsed=Date.now()-userWait-start;
      if(state==="conflict") throw manual("网盘发现同名文件，未覆盖，请在网盘核对");
      if(state==="failed") throw manual("百度网盘提示传输失败，请在网盘核对");
      if(state==="busy") active=true;
      if(state==="done" && (active || elapsed>3000)) return true;
      if(active && state==="unknown" && elapsed>60000) throw manual("网盘上传状态已不可见，请在百度网盘核对上传结果");
      if(!active && elapsed>45000) throw manual("未能确认百度网盘开始上传，请检查浏览器上传权限");
      return false;
    },"等待上传超时，请核对云端目录",6*60*60,1000);
    complete=true;
    await onUploaded();
  }
  try{
    guard();
    window=createDrive(parentWindow);
    if (await fs.stat(receipt).then(()=>true,error=>{if(error.code==="ENOENT") return false; throw error;})) {
      if (!allowedNavigation(window.webContents.getURL())) await navigate(ROOT);
      throw manual(checkExisting);
    }
    if (window.isVisible()) {
      window.destroy();
      window = createDrive(parentWindow);
    }
    onProgress({label:"正在核对百度网盘交付目录",current:0,total:0});
    const {entries:clients}=await listing(ROOT,true);
    const matches = [...clients.keys()].filter(n=>nameKey(n)===nameKey(customer));
    if (resumeUploaded) {
      if (matches.length!==1 || matches[0]!==normal(customer)) throw manual("未找到本次上传的唯一客户目录，请在网盘核对。未重新上传或分享");
      await prepare(directory,null,files,onProgress,guard);
    } else {
      if(matches.length) throw manual("网盘中已有同名客户文件夹，未覆盖或分享。请在网盘中核对已有交付");
      await upload(clients);
    }
    guard();
    const {entries:folders}=await listing(target);
    if(folders.size!==plan.size || [...plan.keys()].some(folder=>!folders.has(folder))) throw manual("客户文件夹的目录结构不完整，未分享");
    let count=0;
    for(const [folder,expected] of plan) {
      onProgress({label:"正在核对云端 "+folder,current:count,total:files.length});
      const {entries:uploaded}=await listing(target+"/"+folder,false,true);
      if(expected.size!==uploaded.size) throw manual(folder+" 上传数量不符，未分享");
      for(const [name,bytes] of expected){
        if(!sizeMatches(bytes,uploaded.get(name))) throw manual(folder+"/"+name+" 在网盘中缺失或显示大小不符，未分享");
        count++;
      }
    }
    onProgress({label:"正在创建永久有效的分享链接",current:count,total:files.length});
    const {entries:final,customerOffset}=await listing(ROOT);
    if(!final.has(normal(customer)) || [...final.keys()].filter(n=>nameKey(n)===nameKey(customer)).length!==1) {
      throw manual("找不到唯一的客户文件夹，未分享");
    }
    await wait(()=>page("share",{path:ROOT,customer:normal(customer),offset:customerOffset,count:final.size}),"未找到对应客户的分享按钮",8);
    const fields = {path:ROOT,customer:normal(customer)};
    await wait(async()=>{
      const state=await page("configure",fields);
      if(state==="unsupported" || state==="wrong") throw manual("请在网盘窗口核对客户名、永久有效、随机提取码、自动填入、不限人数及自动转存，未创建分享");
      return state==="configured";
    },"网盘分享设置未能确认，请在网盘核对后重试",10);
    guard();
    await fs.mkdir(path.dirname(receipt),{recursive:true,mode:0o700});
    try {
      await fs.writeFile(receipt,"",{flag:"wx",mode:0o600});
    } catch(error) {
      if (error.code==="EEXIST") throw manual(checkExisting);
      throw error;
    }
    submitted=true;
    const status = await page("submit",fields);
    if (status!=="created") throw manual(checkExisting);
    const result = await wait(async()=>cleanShare(await page("result",fields)),checkExisting,15);
    guard();
    if (window.isVisible()) window.hide();
    return result;
  } catch(error) {
    if (window && !window.isDestroyed()) {
      if (started && !complete) {
        window.destroy();
        if (error.requiresUser && !shouldCancel() && !parentWindow?.isDestroyed()) {
          window = createDrive(parentWindow);
          window.show();
          void window.loadURL(locationFor(ROOT)).catch(()=>{});
        }
      } else if ((error.requiresUser || submitted) && !shouldCancel() && !parentWindow?.isDestroyed()) {
        window.show();
      } else window.hide();
    }
    if(error.code==="ENOSPC") throw Error("本地空间不足，请释放空间后重试上传");
    if (submitted && !shouldCancel()) throw Error(checkExisting);
    throw error;
  } finally{
    if(temporary) await fs.rm(temporary,{recursive:true,force:true}).catch(()=>{});
    busy=false;
  }
}

module.exports={openBaiduLogin,uploadAndShare};
