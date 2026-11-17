import assert from "node:assert/strict";
import fs from "node:fs/promises";

const appPort = Number(process.env.MORROW_APP_PORT || 4178);
const cdpPort = Number(process.env.MORROW_CDP_PORT || 9229);
const endpoint = `http://127.0.0.1:${cdpPort}/json`;
const targets = await (await fetch(endpoint)).json();
const target = targets.find((item) => item.type === "page" && item.url.startsWith(`http://127.0.0.1:${appPort}/`));
if (!target?.webSocketDebuggerUrl) throw new Error("4178 正式 MORROW 页面未提供 remote-debugging CDP 目标");

const socket = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  const resolver = pending.get(message.id);
  if (!resolver) return;
  pending.delete(message.id);
  message.error ? resolver.reject(new Error(JSON.stringify(message.error))) : resolver.resolve(message.result);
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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "4178 页面脚本执行失败");
  return result.result?.value;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(expression, message) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await wait(50);
  }
  throw new Error(message);
}
async function clickOuter(text) {
  await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const button = buttons.find((item) => item.textContent.trim() === ${JSON.stringify(text)})
      || (${JSON.stringify(text)} === '发布工作台' ? buttons.find((item) => item.textContent.trim() === '发布' || item.textContent.trim().startsWith('发布进入')) : null)
      || (${JSON.stringify(text)} === '微信模拟器' ? buttons.find((item) => item.textContent.trim() === '创作' || item.textContent.trim().startsWith('创作进入')) : null);
    if (!button) throw new Error('找不到 MORROW 导航：' + ${JSON.stringify(text)});
    button.click();
    return true;
  })()`);
}
async function readPreview(label, rootExpression) {
  const signature = await evaluate(`(() => {
    const root = (${rootExpression});
    const screen = root?.querySelector('.publish-screen, .detail-screen, .timeline-screen');
    if (!screen) return null;
    const screenRect = screen.getBoundingClientRect();
    const round = (value) => Math.round(value * 1000) / 1000;
    const box = (node) => { const rect = node.getBoundingClientRect(); return { x: round((rect.x - screenRect.x) / screenRect.width), y: round((rect.y - screenRect.y) / screenRect.height), width: round(rect.width / screenRect.width), height: round(rect.height / screenRect.height) }; };
    return {
      screen: screen.className,
      phoneParts: ['.phone-status', '.publish-nav', '.publish-body', '.publish-options', '.detail-nav', '.detail-post', '.detail-grid', '.detail-social', '.detail-compose'].filter((selector) => screen.querySelector(selector)).map((selector) => [selector, box(screen.querySelector(selector))]),
      images: [...screen.querySelectorAll('[data-moments-preview-image-index]')].map((node) => ({ index: node.dataset.momentsPreviewImageIndex, box: box(node), className: node.className })),
      text: screen.querySelector('.detail-copy')?.textContent?.trim() || screen.querySelector('.publish-copy')?.value?.trim() || '',
      imageCount: screen.querySelectorAll('.detail-grid img, .image-grid-publish img').length,
    };
  })()`);
  if (!signature) throw new Error(`${label} 未挂载共享 MomentsPreview 核心`);
  assert.equal(signature.imageCount, 9, `${label} 必须以 9 图内容验收`);
  assert.ok(signature.phoneParts.some(([selector]) => selector === ".phone-status"), `${label} 缺少手机顶部`);
  assert.ok(signature.phoneParts.some(([selector]) => [".detail-compose", ".publish-options"].includes(selector)), `${label} 缺少互动底部`);
  const shot = await call("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  await fs.writeFile(`/tmp/morrow-4178-${label}.png`, Buffer.from(shot.data, "base64"));
  return signature;
}

try {
  await clickOuter("发布工作台");
  await waitFor("document.querySelectorAll('.planner-preview-column .publish-screen img').length === 9", "4178 工作台 9 图共享发布预览超时");
  const workbench = await readPreview("workbench", "document");

  await clickOuter("微信模拟器");
  await waitFor("document.querySelector('.morrow-creation-runtime')?.shadowRoot", "4178 模拟器运行时超时");
  const simulatorRoot = "document.querySelector('.morrow-creation-runtime')?.shadowRoot";
  await evaluate(`(() => { const root = ${simulatorRoot}; const button = [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === '朋友圈'); if (!button) throw new Error('4178 模拟器缺少朋友圈子页入口'); button.click(); return true; })()`);
  await waitFor(`${simulatorRoot} && [...${simulatorRoot}.querySelectorAll('button')].some((item) => item.textContent.includes('张图片'))`, "4178 模拟器朋友圈项目未打开");
  await evaluate(`(() => { const root = ${simulatorRoot}; const button = [...root.querySelectorAll('button')].find((item) => item.textContent.includes('9 张图片')); if (!button) throw new Error('4178 模拟器找不到 9 图内容'); button.click(); return true; })()`);
  await waitFor(`${simulatorRoot}?.querySelector('.publish-screen, .detail-screen')`, "4178 模拟器共享预览超时");
  const simulator = await readPreview("simulator", simulatorRoot);

  assert.equal(simulator.text, workbench.text, "同一输入下模拟器与工作台配文必须一致");
  assert.deepEqual(simulator.phoneParts, workbench.phoneParts, "共享核心手机结构几何必须一致");
  assert.deepEqual(simulator.images.map((item) => item.box), workbench.images.map((item) => item.box), "共享核心 9 图格几何必须一致");
  console.log("4178 正式 App 双入口 MomentsPreview DOM/几何/截图回归通过：", JSON.stringify({ screenshots: ["/tmp/morrow-4178-workbench.png", "/tmp/morrow-4178-simulator.png"], imageCount: 9 }));
} finally {
  socket.close();
}
