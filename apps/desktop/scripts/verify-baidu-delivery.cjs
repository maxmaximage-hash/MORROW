"use strict";
// The project test runner starts all delivery checks with Node. This one
// additionally exercises Chromium's real directory input and isolated DOM.
if (!process.versions.electron) {
  const result = require("node:child_process").spawnSync(require("electron"), [__filename], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
const {app,session,BrowserWindow} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname,"../../../data/qa/20261223-oneclick-5.55");
fs.mkdirSync(root,{recursive:true});
const home = fs.mkdtempSync(path.join(root,"cloud-test-"));
app.commandLine.appendSwitch("host-resolver-rules","MAP * ~NOTFOUND");
if(process.platform==="darwin") app.setActivationPolicy("accessory");
app.setPath("userData",home);
process.env.MORROW_DATA_ROOT=home;

const customer="隔离测试";
const target="/新版交付文件夹";
const names = ["1-发布排版","2-人像精修汇总","3-环境图汇总","4-头像背景图","5-人物原图","6-第一组"];
const directory = path.join(home,"下载",customer);
const files = names.map((folder,index)=>{
  fs.mkdirSync(path.join(directory,folder),{recursive:true});
  const relativePath=folder+"/"+(index===5 ? "文案.txt":"样片.jpg");
  const content = Buffer.from("sample-"+index);
  fs.writeFileSync(path.join(directory,relativePath),content);
  return {relativePath,bytes:content.length,sha256:crypto.createHash("sha256").update(content).digest("hex")};
});
for (const ext of ["bmp","DNG","cr2","CR3","arw","nef","raf","orf","rw2"]) {
  const relativePath=names[4]+"/原图."+ext;
  const content = Buffer.from("raw-test");
  fs.writeFileSync(path.join(directory,relativePath),content);
  files.push({relativePath,bytes:content.length,sha256:crypto.createHash("sha256").update(content).digest("hex")});
}
fs.writeFileSync(path.join(directory,"交付校验清单.json"),"local only");
fs.writeFileSync(path.join(directory,"6-第一组","private.txt"),"unlisted");
const html = scenario=>`<!doctype html><meta charset="utf-8"><style>input{width:450px}</style>
<div class="breadcrumb"></div><div id=count></div><div id=list></div>
<input type=file webkitdirectory multiple><div class="transfer-panel"></div>
<script>
addEventListener("hashchange",()=>location.reload());
const p=decodeURIComponent(location.hash.split("path=")[1]);
const root=${JSON.stringify(target)};
const customer=${JSON.stringify(customer)};
const scenario=${JSON.stringify(scenario)};
const names=${JSON.stringify(names)};
const files=${JSON.stringify(files.map(f=>f.relativePath))};
const match=p.split("/").filter(Boolean);
if (scenario==="login" && !localStorage.login) {
  const prompt = document.createElement("section");
  prompt.className="login-box";
  prompt.textContent="请登录";
  document.body.append(prompt);
  setTimeout(()=>{
    localStorage.login="fixture";
    location.replace("/disk/home#/index?category=all&path=%2F");
  },1100);
}
if (scenario==="challenge" && !localStorage.verified) {
  const prompt = document.createElement("section");
  prompt.setAttribute("role","dialog");
  prompt.textContent="安全验证";
  document.body.append(prompt);
  setTimeout(()=>{localStorage.verified="fixture";prompt.remove();},1100);
}
document.querySelector(".breadcrumb").innerHTML=match.map(s=>"<span>"+s+"</span>").join("/");
const uploaded=JSON.parse(localStorage.getItem("items") || "[]");
const items= match.length===1 ? (uploaded.length || scenario==="duplicate" ? [customer] : []) : match.length===2 ? [...names] : files.filter(f=>f.startsWith(match[2]+"/")).map(f=>f.split("/")[1]);
if(scenario==="extra" && match.length===3 && match[2]===names[5]) items.push("意外文件.jpg");
if(scenario==="wrongfile" && match.length===3 && match[2]===names[5]) items[0]="另一份文件.jpg";
if(scenario==="wrongtree" && match.length===2) items.pop();
if(match.length===1 && ["virtual","unknownGrid"].includes(scenario)) {
  items.unshift("其他甲","其他乙","其他丙");
  items.push("其他丁","其他戊","其他己","其他庚","其他辛","其他壬");
}
document.getElementById("count").textContent="已全部加载，共"+items.length+"个";
const list=document.getElementById("list");
const virtual=scenario==="virtual" && match.length===1 && uploaded.length;
const render=()=>{
  const grid=["virtual","unknownGrid"].includes(scenario) && !localStorage.list;
  const first=virtual? Math.floor(list.scrollTop/40):0;
  list.innerHTML=items.slice(first,virtual?first+3:items.length).map(s=>'<div style="height:40px" class="'+(grid?'wp-s-grid-view__item':'file-item')+'"><span class="file-name">'+s+'</span> '+(grid?'':'<span>'+(scenario==="badsize"?"1":"8")+' B</span>')+'<button>分享</button></div>').join("");
  if(virtual) {
    const wrapper=document.createElement("div");
    wrapper.style.height=(items.length*40)+"px";
    wrapper.style.paddingTop=(first*40)+"px";
    wrapper.style.boxSizing="border-box";
    wrapper.append(...list.childNodes);
    list.append(wrapper);
  }
};
if(virtual) {
  list.style.cssText="height:120px;overflow-y:auto;";
  list.addEventListener("scroll",render);
}
if(scenario==="virtual" && !localStorage.list){
  const button=document.createElement("button");
  button.title="切换为列表视图";
  button.textContent="切换";
  button.onclick=()=>{localStorage.list="1";button.remove();render();};
  list.before(button);
}
render();
document.querySelector("input").addEventListener("change",e=>{
  localStorage.uploads=Number(localStorage.uploads||0)+1;
  localStorage.setItem("items",JSON.stringify(Array.from(e.target.files,f=>f.webkitRelativePath)));
  const panel=document.querySelector(".transfer-panel");
  panel.textContent="正在上传";
  setTimeout(()=>panel.textContent=scenario==="failed" ? "上传失败" : "全部上传成功",1350);
});
list.addEventListener("click",event=>{
 if (event.target.tagName!=="BUTTON") return;
 const selected=event.target.parentElement.querySelector(".file-name").textContent;
 localStorage.clicked=selected;
 const form=document.createElement("section");form.setAttribute("role","dialog");
 form.innerHTML='<header>分享：'+customer+'</header><button>永久有效</button><button class="selected">随机生成</button><label><input type=checkbox>分享文件夹支持被订阅和回答</label><label><input type=checkbox>分享链接自动填充提取码</label><label><input type=checkbox checked>允许对方订阅并自动转存</label><select><option>不限制</option></select><button id=go>创建链接</button>';
 if(scenario==="wrong" || selected!==customer) form.querySelector("header").textContent="分享：其他客户";
 document.body.append(form);
 form.querySelector("button").onclick=e=>e.target.classList.add("selected");
 form.querySelector("#go").onclick=()=>{
   if(!form.querySelector("button.selected")||!form.querySelectorAll("input")[1].checked) throw Error("not configured");
   localStorage.setItem("share","done");
   localStorage.shares=Number(localStorage.shares||0)+1;
   if(scenario==="lost"){form.textContent="已提交，未收到结果";return;}
   form.innerHTML='<input value="https://pan.baidu.com/s/testfixture?pwd=Ab12"><span>提取码：Ab12</span>';
 };
});
</script>`;

app.whenReady().then(async()=>{
  const {uploadAndShare}=require("../electron/baidu-delivery.cjs");
  const isolated=session.fromPartition("persist:morrow-baidu-delivery-v1");
  let scenario="normal";
  isolated.protocol.handle("https",request=>{
    assert.equal(new URL(request.url).origin,"https://pan.baidu.com");
    return new Response(html(scenario),{headers:{"Content-Type":"text/html; charset=utf-8"}});
  });
  const parentWindow=new BrowserWindow({show:false});
  let shown=0,uploaded=0,snapshotSeen=false;
  app.on("browser-window-created",(_e,window)=>{
    // macOS may deliver 'show' after uploadAndShare has already rejected.
    // Also sample actual native visibility throughout the background task.
    window.on("show",()=>{shown=1;});
    const timer=setInterval(()=>{if(!window.isDestroyed() && window.isVisible()) shown=1;},20);
    window.on("closed",()=>clearInterval(timer));
  });
  const options={
    parentWindow,customer,directory,files,taskId:crypto.randomUUID(),
    onProgress:({label})=>{
      if(label==="正在上传至新版交付文件夹") {
        const siblings=fs.readdirSync(path.dirname(directory)).filter(n=>n.startsWith(".morrow-baidu-"));
        assert.equal(siblings.length,1);
        assert.ok(fs.existsSync(path.join(path.dirname(directory),siblings[0],customer,files[0].relativePath)));
        snapshotSeen=true;
      }
      if (label.startsWith("正在核对云端")) assert.equal(uploaded,1);
      if (!label.startsWith("正在核对")) console.log(scenario,label);
    },
    onUploaded:async()=>{uploaded++;},
  };
  await assert.rejects(uploadAndShare({...options,files:files.slice(1)}),/缺少素材/);
  await assert.rejects(uploadAndShare({...options,customer:".."}),/客户名/);
  await assert.rejects(uploadAndShare({...options,files:[...files,{...files[0],relativePath:"6-第一组/../private.txt"}]}),/清单/);
  await assert.rejects(uploadAndShare({...options,files:[...files,{...files[0],relativePath:"5-人物原图/未授权.json"}]}),/清单/);
  await assert.rejects(uploadAndShare({...options,shouldCancel:()=>true}),/中止/);
  const win=()=>BrowserWindow.getAllWindows().find(w=>w!==parentWindow);
  const cleanupCheck=()=>assert.deepEqual(fs.readdirSync(path.dirname(directory)),[customer]);
  const resume=()=>uploadAndShare({...options,resumeUploaded:true});
  const totals=()=>win().webContents.executeJavaScript("[Number(localStorage.uploads||0), Number(localStorage.shares||0)]");
  const result={url:"https://pan.baidu.com/s/testfixture?pwd=Ab12",code:"Ab12"};
  async function reset(){
    win()?.destroy();
    cleanupCheck();
    await isolated.clearStorageData();
    options.taskId=crypto.randomUUID();
    shown=uploaded=0;
    snapshotSeen=false;
  }
  try{
    scenario="duplicate";
    await assert.rejects(uploadAndShare(options),/同名/);
    assert.deepEqual(await totals(),[0,0]);
    await reset();
    scenario="unknownGrid";
    await assert.rejects(uploadAndShare(options),/列表视图.*尚未提交上传/);
    assert.equal(await win().webContents.executeJavaScript("localStorage.items"),undefined);
    await reset();
    scenario="normal";
    await assert.rejects(uploadAndShare({...options,files:files.map(f=>({...f,sha256:"0".repeat(64)}))}),/已变化/);
    assert.equal(shown,0);
    await reset();
    await assert.rejects(resume(),/未找到.*客户目录/);
    assert.deepEqual(await totals(),[0,0]);
    await reset();
    scenario="failed";
    await assert.rejects(uploadAndShare(options),/传输失败/);
    assert.equal(uploaded,0);
    await reset();
    for(const [name,problem] of [["badsize",/大小不符/],["wrong",/核对客户名/],["normal",null],["login",null],["challenge",null],["virtual",null]]){
      scenario=name;
      if(problem) await assert.rejects(uploadAndShare(options),problem);
      else assert.deepEqual(await uploadAndShare(options),result);
      assert.equal(uploaded,1);
      assert.equal(snapshotSeen,true);
      assert.equal(win().isVisible(),Boolean(problem));
      if (!problem) assert.equal(shown,["login","challenge"].includes(name) ? 1:0);
      cleanupCheck();
      const {items,share} = await win().webContents.executeJavaScript('({items:JSON.parse(localStorage.items),share:localStorage.share})');
      assert.deepEqual(items.sort(),files.map(f=>customer+"/"+f.relativePath).sort());
      assert.equal(share,problem ? undefined:"done");
      if(name==="badsize") {
        snapshotSeen=false;
        for(const [next,expected] of [["badsize",/大小不符/],["wrongtree",/目录结构/],["extra",/数量不符/],["wrongfile",/缺失/]]) {
          win().destroy();
          scenario=next;
          await assert.rejects(resume(),expected);
          assert.deepEqual(await totals(),[1,0]);
        }
        win().destroy();
        scenario="normal";
        shown=0;
        assert.deepEqual(await resume(),result);
        assert.deepEqual(await totals(),[1,1]);
        assert.equal(uploaded,1);
        assert.equal(shown,0);
        assert.equal(snapshotSeen,false);
        console.log("PASS receipt before cloud checks, mismatch rejection, safe resume without another upload");
      }
      if(name==="virtual") {
        assert.deepEqual(await win().webContents.executeJavaScript("[localStorage.list,localStorage.clicked]"),["1",customer]);
        console.log("PASS grid-to-list switch, virtual customer row, RAW file selection");
      }
      await reset();
    }
    console.log("PASS background success, temporary login or challenge, automatic return to delivery directory");
    scenario="lost";
    await assert.rejects(uploadAndShare(options),/核对已有分享/);
    assert.deepEqual(await totals(),[1,1]);
    assert.equal(win().isVisible(),true);
    win().destroy();
    scenario="normal";
    await assert.rejects(resume(),/核对已有分享/);
    assert.deepEqual(await totals(),[1,1]);
    assert.equal(uploaded,1);
    cleanupCheck();
    console.log("PASS lost response cannot create a second share after window restart");
    console.log("PASS isolated Electron Baidu DOM simulation. No external requests or live credentials.");
  }catch(e){
    if(win()) console.log(await win().webContents.executeJavaScript('({url:location.href,text:document.body.innerText,items:localStorage.items})'));
    throw e;
  }
}).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)});
