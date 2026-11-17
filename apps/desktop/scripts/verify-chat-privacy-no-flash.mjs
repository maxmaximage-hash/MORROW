import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const CDP_ENDPOINT = "http://127.0.0.1:9229/json";
const OUTPUT_DIRECTORY = "/tmp/morrow-chat-privacy-no-flash";
const FRAME_COUNT = 8;
const FRAME_DELAY = 16;

async function connect() {
  const targets = await (await fetch(CDP_ENDPOINT)).json();
  const target = targets.find((item) => item.type === "page" && item.url.startsWith("http://127.0.0.1:4178/"));
  if (!target?.webSocketDebuggerUrl) throw new Error("4178 正式 MORROW 页面未提供 CDP 目标");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    pending.set(requestId, { resolve, reject });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "4178 页面脚本失败");
    return result.result?.value;
  };
  return { call, evaluate, close: () => socket.close() };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ensureTargetChat(cdp) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const state = await cdp.evaluate(`(() => {
      const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
      if (!root) return { ready: false };
      const screen = root.querySelector('.wechat-chat-screen');
      const title = root.querySelector('.wechat-chat-nav > strong')?.textContent.trim() || '';
      return { ready: true, chat: Boolean(screen), project: title === '王磊stone' };
    })()`);
    if (!state.ready) { await wait(100); continue; }
    if (!state.chat) {
      await cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; [...r.querySelectorAll('button')].find((b)=>b.textContent.trim()==='聊天')?.click(); })()`);
      await wait(250);
      continue;
    }
    if (!state.project) {
      await cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; [...r.querySelectorAll('button')].find((b)=>b.textContent.trim()==='项目管理')?.click(); })()`);
      await wait(700);
      const opened = await cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const row=[...r.querySelectorAll('.library-project')].find((x)=>x.textContent.includes('77 · 王磊stone')); row?.querySelector('button')?.click(); return Boolean(row); })()`);
      if (!opened) throw new Error("Library 找不到授权聊天项目 77 · 王磊stone");
      await wait(500);
      continue;
    }
    await cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const p=r.querySelector('.chat-privacy-panel'); if (!p || p.getAttribute('aria-hidden')==='true') [...r.querySelectorAll('button')].find((b)=>b.textContent.trim()==='隐私打码')?.click(); })()`);
    await wait(250);
    return;
  }
  throw new Error("4178 聊天项目导航超时");
}

async function click(cdp, label) {
  await cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const b=[...r.querySelectorAll('button')].find((x)=>x.textContent.trim()===${JSON.stringify(label)}); if(!b) throw new Error('找不到按钮：'+${JSON.stringify(label)}); b.click(); })()`);
  await wait(35);
}

async function collectFrame(cdp) {
  const geometry = await cdp.evaluate(`(() => {
    const host=document.querySelector('.morrow-creation-runtime'); const root=host?.shadowRoot;
    const main=host?.getBoundingClientRect(); const phone=root?.querySelector('.wechat-chat-screen')?.getBoundingClientRect();
    return { viewport:[innerWidth,innerHeight], main:main&&{x:main.x,y:main.y,width:main.width,height:main.height}, phone:phone&&{x:phone.x,y:phone.y,width:phone.width,height:phone.height} };
  })()`);
  const screenshot = await cdp.call("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  const buffer = Buffer.from(String(screenshot.data || ""), "base64");
  const metadata = await sharp(buffer).metadata();
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  let nonBlank = 0;
  for (let index = 0; index < data.length; index += info.channels) {
    const r = data[index] || 0; const g = data[index + 1] || 0; const b = data[index + 2] || 0;
    if (r + g + b > 18) nonBlank += 1;
  }
  return { geometry, width: metadata.width, height: metadata.height, nonBlank, total: info.width * info.height };
}

function assertStable(frames, label) {
  const first = frames[0];
  assert.ok(first?.geometry?.main && first.geometry.phone, `${label} 必须存在 MORROW 主体和聊天手机预览`);
  for (const frame of frames) {
    assert.deepEqual(frame.geometry.main, first.geometry.main, `${label} 操作期间 MORROW 主体不得偏移或缩放`);
    assert.deepEqual(frame.geometry.phone, first.geometry.phone, `${label} 操作期间手机预览不得偏移或缩放`);
    assert.equal(frame.width, first.width, `${label} 操作期间页面截图宽度不得变化`);
    assert.equal(frame.height, first.height, `${label} 操作期间页面截图高度不得变化`);
    assert.ok(frame.nonBlank > first.total * 0.08, `${label} 不得出现接近全空白帧`);
  }
}

const cdp = await connect();
try {
  await ensureTargetChat(cdp);
  await mkdir(OUTPUT_DIRECTORY, { recursive: true });
  const operations = [
    ["blur", async () => click(cdp, "模糊")],
    ["pixelate", async () => click(cdp, "马赛克")],
    ["blur-again", async () => click(cdp, "模糊")],
    ["intensity", async () => cdp.evaluate(`(() => { const r=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const input=r.querySelector('.chat-privacy-panel input[type=range]'); for (const value of [8,16,22]) { input.value=value; input.dispatchEvent(new Event('input',{bubbles:true})); } })()`)],
    ["smart-self", async () => click(cdp, "我方头像")],
    ["smart-peer", async () => click(cdp, "对方头像")],
    ["smart-title", async () => click(cdp, "聊天名称")],
    ["manual-off", async () => click(cdp, "框选")],
    ["manual-on", async () => click(cdp, "框选")],
    ["preview-off", async () => click(cdp, "预览显示")],
    ["preview-on", async () => click(cdp, "预览隐藏")],
  ];
  const results = {};
  for (const [label, operation] of operations) {
    await operation();
    const frames = [];
    for (let index = 0; index < FRAME_COUNT; index += 1) {
      frames.push(await collectFrame(cdp));
      await wait(FRAME_DELAY);
    }
    assertStable(frames, label);
    results[label] = { frames: frames.length, minNonBlank: Math.min(...frames.map((frame) => frame.nonBlank)), geometry: frames[0].geometry };
  }
  const output = path.join(OUTPUT_DIRECTORY, "sequence.json");
  await writeFile(output, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  console.log("聊天隐私无闪屏 CDP 回归通过：", output, JSON.stringify(results));
} finally {
  cdp.close();
}
