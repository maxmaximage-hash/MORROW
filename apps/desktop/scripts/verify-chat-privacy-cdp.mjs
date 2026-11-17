import assert from "node:assert/strict";
import { mkdir, readdir, rm, readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const CDP_ENDPOINT = "http://127.0.0.1:9229/json";
const EXPORT_DIRECTORY = "/tmp/morrow-chat-privacy-cdp";
const TARGET_WIDTH = 1290;

async function connectToMorrow() {
  const targets = await (await fetch(CDP_ENDPOINT)).json();
  const target = targets.find((item) => item.type === "page" && item.url.startsWith("http://127.0.0.1:4178/"));
  if (!target?.webSocketDebuggerUrl) throw new Error("4178 正式 MORROW 页面未提供 remote-debugging CDP 目标");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const resolve = pending.get(message.id);
    if (!resolve) return;
    pending.delete(message.id);
    if (message.error) resolve.reject(new Error(JSON.stringify(message.error)));
    else resolve.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "4178 页面脚本执行失败");
    return result.result?.value;
  };
  return { call, evaluate, close: () => socket.close() };
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function dispatchMouse(cdp, type, x, y, buttons = 1) {
  await cdp.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
}

async function readCanvasSignature(cdp) {
  return cdp.evaluate(`(() => {
    const host = document.querySelector('.morrow-creation-runtime');
    const root = host?.shadowRoot;
    const canvas = root?.querySelector('.wechat-privacy-canvas');
    const screen = root?.querySelector('.wechat-chat-screen');
    if (!root || !canvas || !screen) throw new Error('4178 聊天隐私 Canvas 尚未挂载');
    const pixels = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let checksum = 0;
    const colors = new Set();
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3]) opaque += 1;
      colors.add(pixels[index] + ',' + pixels[index + 1] + ',' + pixels[index + 2] + ',' + pixels[index + 3]);
      checksum = (checksum + pixels[index] * (index + 1)) % 2147483647;
    }
    const labels = [...root.querySelectorAll('.wechat-privacy-region.is-smart')].map((item) => item.getAttribute('aria-label')).filter(Boolean);
    const screenRect = screen.getBoundingClientRect();
    const title = root.querySelector('.wechat-privacy-region.is-smart[aria-label="聊天名称"]')?.getBoundingClientRect();
    const toLogical = (rect) => rect ? ({
      x: (rect.x - screenRect.x) * 430 / screenRect.width,
      y: (rect.y - screenRect.y) * 932 / screenRect.height,
      width: rect.width * 430 / screenRect.width,
      height: rect.height * 932 / screenRect.height,
    }) : null;
    const manual = [...root.querySelectorAll('.wechat-privacy-region.is-rect')].map((item) => item.getBoundingClientRect()).map(toLogical);
    return { opaque, colors: colors.size, checksum, labels, title: toLogical(title), manual };
  })()`);
}

async function waitForVisiblePrivacyPixels(cdp, timeoutMs = 4000) {
  for (let attempt = 0; attempt < Math.ceil(timeoutMs / 50); attempt += 1) {
    const signature = await readCanvasSignature(cdp);
    if (signature.opaque > 500) return signature;
    await wait(50);
  }
  throw new Error("真实聊天预览在首次原像素捕获后仍未生成打码 Canvas");
}

async function ensureTargetChat(cdp) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const state = await cdp.evaluate(`(() => {
      const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
      if (!root) return { ready: false };
      const chatTab = [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === '聊天');
      const screen = root.querySelector('.wechat-chat-screen');
      const title = root.querySelector('.wechat-chat-nav > strong')?.textContent.trim() || '';
      return { ready: true, chat: Boolean(screen), title, project: title === '王磊stone' };
    })()`);
    if (!state.ready) {
      await wait(100);
      continue;
    }
    if (!state.chat) {
      await cdp.evaluate(`(() => {
        const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
        [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === '聊天')?.click();
        return true;
      })()`);
      await wait(250);
      continue;
    }
    if (!state.project) {
      await cdp.evaluate(`(() => {
        const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
        [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === '项目管理')?.click();
        return true;
      })()`);
      await wait(800);
      const opened = await cdp.evaluate(`(() => {
        const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
        const row = [...root.querySelectorAll('.library-project')].find((item) => item.textContent.includes('77 · 王磊stone'));
        row?.querySelector('button')?.click();
        return Boolean(row);
      })()`);
      if (!opened) throw new Error('正式 MORROW 当前 Library 找不到授权聊天项目 77 · 王磊stone');
      await wait(500);
      continue;
    }
    await cdp.evaluate(`(() => {
      const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
      const panel = root.querySelector('.chat-privacy-panel');
      if (!panel || panel.getAttribute('aria-hidden') === 'true') {
        [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === '隐私打码')?.click();
      }
      return true;
    })()`);
    await wait(150);
    return;
  }
  throw new Error('正式 MORROW 4178 聊天项目导航超时');
}

async function clickButton(cdp, text) {
  return cdp.evaluate(`(() => {
    const root = document.querySelector('.morrow-creation-runtime')?.shadowRoot;
    const button = [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(text)});
    if (!button) throw new Error('聊天页面找不到按钮：' + ${JSON.stringify(text)});
    button.click();
    return button.textContent.trim();
  })()`);
}

async function setIntensity(cdp, value) {
  return cdp.evaluate(`(() => {
    const input = document.querySelector('.morrow-creation-runtime')?.shadowRoot?.querySelector('.chat-privacy-panel input[type="range"]');
    if (!input) throw new Error('隐私强度滑杆未挂载');
    input.value = ${Number(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
}

async function waitForExportToast(cdp, marker) {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const body = await cdp.evaluate(`document.querySelector('.morrow-creation-runtime')?.shadowRoot?.innerText || document.body.innerText`);
    if (body.includes(marker)) return body;
    await wait(100);
  }
  throw new Error(`4178 ${marker} 超时`);
}

async function verifyExportPixels(files, titleRect) {
  assert.ok(files.length >= 2, `真实导出必须生成当前屏和完整长图 JPG，实际 ${files.length} 个`);
  const images = await Promise.all(files.map(async (file) => ({ file, image: sharp(file), metadata: await sharp(file).metadata() })));
  const current = images.find((item) => item.metadata.height === 2796) || images[0];
  const full = images.reduce((best, item) => item.metadata.height > best.metadata.height ? item : best, images[0]);
  assert.deepEqual({ width: current.metadata.width, height: current.metadata.height }, { width: TARGET_WIDTH, height: 2796 }, "当前屏 JPG 必须是 1290×2796");
  assert.ok(full.metadata.height >= current.metadata.height, "完整长图 JPG 高度不得小于当前屏");
  assert.ok(titleRect, "必须存在可核验的聊天名称智能打码区域");
  const left = Math.max(0, Math.floor(titleRect.x * 3));
  const top = Math.max(0, Math.floor(titleRect.y * 3));
  const width = Math.max(1, Math.min(current.metadata.width - left, Math.ceil(titleRect.width * 3)));
  const height = Math.max(1, Math.min(current.metadata.height - top, Math.ceil(titleRect.height * 3)));
  const [currentRaw, fullRaw] = await Promise.all([
    current.image.clone().extract({ left, top, width, height }).raw().toBuffer(),
    full.image.clone().extract({ left, top, width, height }).raw().toBuffer(),
  ]);
  let distance = 0;
  for (let index = 0; index < currentRaw.length; index += 1) distance += Math.abs(currentRaw[index] - fullRaw[index]);
  const meanDistance = distance / Math.max(1, currentRaw.length);
  assert.ok(meanDistance < 24, `当前屏与完整长图的同一打码区域必须一致，平均像素差 ${meanDistance.toFixed(2)}`);
  return {
    current: { file: current.file, width: current.metadata.width, height: current.metadata.height },
    full: { file: full.file, width: full.metadata.width, height: full.metadata.height },
    titleRegionMeanPixelDistance: Number(meanDistance.toFixed(2)),
  };
}

const cdp = await connectToMorrow();
try {
  await ensureTargetChat(cdp);
  await mkdir(EXPORT_DIRECTORY, { recursive: true });
  for (const file of await readdir(EXPORT_DIRECTORY)) await rm(path.join(EXPORT_DIRECTORY, file), { force: true, recursive: true });

  for (const label of ['模糊', '框选', '我方头像', '对方头像', '聊天名称']) {
    const active = await cdp.evaluate(`(() => { const root=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const button=[...root.querySelectorAll('button')].find((item)=>item.textContent.trim()===${JSON.stringify(label)}); return Boolean(button?.classList.contains('is-active')); })()`);
    if (!active) {
      await clickButton(cdp, label);
      await wait(120);
    }
  }
  const previewNeedsOpen = await cdp.evaluate(`(() => { const root=document.querySelector('.morrow-creation-runtime')?.shadowRoot; return [...root.querySelectorAll('button')].some((item)=>item.textContent.trim()==='预览隐藏'); })()`);
  if (previewNeedsOpen) {
    await clickButton(cdp, '预览隐藏');
    await wait(120);
  }
  for (const label of ['我方头像', '对方头像', '聊天名称']) {
    const active = await cdp.evaluate(`(() => { const root=document.querySelector('.morrow-creation-runtime')?.shadowRoot; const button=[...root.querySelectorAll('button')].find((item)=>item.textContent.trim()===${JSON.stringify(label)}); return Boolean(button?.classList.contains('is-active')); })()`);
    if (!active) {
      await clickButton(cdp, label);
      await wait(100);
    }
  }
  const initial = await waitForVisiblePrivacyPixels(cdp);
  assert.ok(initial.labels.includes("我方头像"), "智能我方头像必须有效");
  assert.ok(initial.labels.includes("对方头像"), "智能对方头像必须有效");
  assert.ok(initial.labels.includes("聊天名称"), "智能聊天名称必须有效");

  await clickButton(cdp, "马赛克");
  const pixelateImmediately = await readCanvasSignature(cdp);
  assert.ok(pixelateImmediately.opaque >= initial.opaque * 0.95, "马赛克点击当帧不得清空旧隐私像素");
  assert.notEqual(pixelateImmediately.checksum, initial.checksum, "blur -> pixelate 必须立即改变真实 Canvas 像素");
  await cdp.evaluate("new Promise((resolve) => requestAnimationFrame(() => resolve(true)))");
  const pixelateCommitted = await readCanvasSignature(cdp);
  assert.equal(pixelateCommitted.checksum, pixelateImmediately.checksum, "React 提交后不得用旧图层覆盖即时马赛克");
  await clickButton(cdp, "模糊");
  const blurAgain = await readCanvasSignature(cdp);
  assert.equal(blurAgain.checksum, initial.checksum, "pixelate -> blur 必须恢复同一确定性像素");

  const sliderResults = [];
  for (const intensity of [8, 16, 22]) {
    await setIntensity(cdp, intensity);
    sliderResults.push(await readCanvasSignature(cdp));
  }
  assert.ok(sliderResults.every((item) => item.opaque >= initial.opaque * 0.95), "连续拖动强度滑杆不得清空隐私像素");

  await clickButton(cdp, "预览显示");
  const hidden = await readCanvasSignature(cdp);
  assert.equal(hidden.opaque, 0, "关闭预览必须清空打码显示");
  await clickButton(cdp, "预览隐藏");
  await cdp.evaluate("new Promise((resolve) => requestAnimationFrame(() => resolve(true)))");
  const reopened = await readCanvasSignature(cdp);
  assert.ok(reopened.opaque >= initial.opaque * 0.95, "重新打开预览必须恢复完整打码像素");

  const screen = await cdp.evaluate(`(() => { const r = document.querySelector('.morrow-creation-runtime').shadowRoot.querySelector('.wechat-chat-screen').getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height }; })()`);
  const start = { x: screen.x + screen.width * 0.35, y: screen.y + screen.height * 0.70 };
  const end = { x: start.x + screen.width * 0.16, y: start.y + screen.height * 0.10 };
  await dispatchMouse(cdp, "mousePressed", start.x, start.y);
  await dispatchMouse(cdp, "mouseMoved", end.x, end.y);
  await dispatchMouse(cdp, "mouseReleased", end.x, end.y, 0);
  await wait(80);
  const afterAdd = await readCanvasSignature(cdp);
  assert.ok(afterAdd.manual.length >= initial.manual.length + 1, "框选添加必须产生新的手工隐私区域");
  const added = afterAdd.manual.at(-1);
  const center = { x: screen.x + added.x * screen.width / 430 + added.width * screen.width / 860, y: screen.y + added.y * screen.height / 932 + added.height * screen.height / 1864 };
  const movedPoint = { x: center.x + 14, y: center.y + 12 };
  await dispatchMouse(cdp, "mousePressed", center.x, center.y);
  await dispatchMouse(cdp, "mouseMoved", movedPoint.x, movedPoint.y);
  await dispatchMouse(cdp, "mouseReleased", movedPoint.x, movedPoint.y, 0);
  await wait(80);
  const afterMove = await readCanvasSignature(cdp);
  assert.notDeepEqual(afterMove.manual.at(-1), added, "框选移动必须更新区域位置");
  const handle = await cdp.evaluate(`(() => { const item = [...document.querySelector('.morrow-creation-runtime').shadowRoot.querySelectorAll('.wechat-privacy-region.is-rect')].at(-1); const button = item?.querySelector('.is-se'); if (!button) return null; const r=button.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()`);
  assert.ok(handle, "新增框选区域必须有缩放手柄");
  await dispatchMouse(cdp, "mousePressed", handle.x, handle.y);
  await dispatchMouse(cdp, "mouseMoved", handle.x + 18, handle.y + 16);
  await dispatchMouse(cdp, "mouseReleased", handle.x + 18, handle.y + 16, 0);
  await wait(80);
  const afterResize = await readCanvasSignature(cdp);
  assert.notDeepEqual(afterResize.manual.at(-1), afterMove.manual.at(-1), "框选缩放必须更新区域尺寸");

  const manualEnabled = afterResize;
  assert.ok(manualEnabled.manual.length > 0, "框选开启时必须显示已有手工框");
  await clickButton(cdp, "框选");
  const manualDisabled = await readCanvasSignature(cdp);
  assert.equal(manualDisabled.manual.length, 0, "关闭框选后必须隐藏全部手工编辑框");
  assert.notEqual(manualDisabled.checksum, manualEnabled.checksum, "关闭框选后手工区域必须立即从合成像素排除");
  await clickButton(cdp, "框选");
  const manualReopened = await readCanvasSignature(cdp);
  assert.deepEqual(manualReopened.manual, manualEnabled.manual, "重新打开框选必须恢复保留的区域数据");
  assert.equal(manualReopened.checksum, manualEnabled.checksum, "重新打开框选必须恢复手工打码像素");
  await clickButton(cdp, "框选");
  const manualDisabledAgain = await readCanvasSignature(cdp);
  assert.equal(manualDisabledAgain.manual.length, 0, "框选再次关闭后蓝色编辑框不得残留");
  await clickButton(cdp, "框选");

  await cdp.evaluate(`(() => { const desktop = window.desktop; if (!desktop) throw new Error('4178 desktop bridge 缺失'); desktop.chooseOneTimeExportDirectory = async () => ({ directory: ${JSON.stringify(EXPORT_DIRECTORY)} }); return true; })()`);
  await clickButton(cdp, "导出当前");
  await waitForExportToast(cdp, "当前屏 JPG 已导出");
  await clickButton(cdp, "完整长图");
  await waitForExportToast(cdp, "完整长图 JPG 已导出");
  const files = (await readdir(EXPORT_DIRECTORY)).filter((file) => file.toLowerCase().endsWith(".jpg")).map((file) => path.join(EXPORT_DIRECTORY, file));
  const exportPixels = await verifyExportPixels(files, reopened.title);

  console.log("聊天隐私 4178 CDP 真实回归通过：框选添加/移动/缩放、智能头像/聊天名称、blur↔pixelate、连续强度、预览开关及当前屏/完整长图 JPG 均通过。", JSON.stringify({
    initial,
    pixelateImmediately,
    sliderOpaque: sliderResults.map((item) => item.opaque),
    hiddenOpaque: hidden.opaque,
    reopenedOpaque: reopened.opaque,
    exportPixels,
  }));
} finally {
  cdp.close();
}
