import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const source = (path) => readFile(new URL(path, import.meta.url), "utf8");

const [
  previewSource,
  sharedTopStyles,
  rootSource,
  studioSource,
  rootStyles,
  runtimeStyles,
  chatSource,
  chatStyles,
  appSource,
  captureSource,
] = await Promise.all([
  source("../src/modules/shared/moments-preview/index.jsx"),
  source("../src/modules/shared/moments-preview/phone-top.css"),
  source("../src/main.jsx"),
  source("../src/modules/creation-studio/index.jsx"),
  source("../src/styles.css"),
  source("../src/modules/creation-studio/runtime/styles.css"),
  source("../src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx"),
  source("../src/modules/creation-studio/runtime/modules/simulator/chat/chat.css"),
  source("../src/modules/creation-studio/runtime/App.jsx"),
  source("../src/modules/shared/export/capture.js"),
]);

assert.equal(
  (previewSource.match(/export function PhoneStatusDisplay/g) || []).length,
  1,
  "状态栏 DOM 必须只有一个共享实现",
);
assert.equal(
  (previewSource.match(/export function PhoneNavigationIcon/g) || []).length,
  1,
  "顶部导航图标必须只有一个共享实现",
);
assert.match(
  previewSource,
  /className="cover-top"><PhoneNavigationIcon type="back" \/><PhoneNavigationIcon type="more" \/>/,
  "朋友圈主页必须使用共享返回和更多图标",
);
assert.match(
  previewSource,
  /className="detail-nav"[\s\S]*<PhoneNavigationIcon type="back" \/>[\s\S]*<PhoneNavigationIcon type="more" \/>/,
  "朋友圈详情必须使用共享返回和更多图标",
);
assert.match(chatSource, /<PhoneNavigationIcon type="back" \/>/);
assert.match(chatSource, /<PhoneNavigationIcon type="more" className="wechat-chat-more" \/>/);
assert.doesNotMatch(chatSource, /wechat-native-nav-icon/);
assert.doesNotMatch(chatStyles, /wechat-native-nav-icon/);

assert.match(rootSource, /import "\.\/modules\/shared\/moments-preview\/phone-top\.css";/);
assert.match(studioSource, /import phoneTopStyles from "\.\.\/shared\/moments-preview\/phone-top\.css\?inline";/);
assert.match(studioSource, /baseStyles\.replaceAll\(":root", ":host"\),\s*phoneTopStyles,/);

for (const [name, styles] of [
  ["根样式", rootStyles],
  ["创作运行时样式", runtimeStyles],
  ["聊天样式", chatStyles],
]) {
  assert.doesNotMatch(styles, /padding:\s*14px 20px/, `${name}不得恢复聊天旧状态栏边距`);
  assert.doesNotMatch(styles, /17\.6px/, `${name}不得恢复旧信号或 Wi-Fi 尺寸`);
  assert.doesNotMatch(styles, /30\.8px/, `${name}不得恢复旧电池尺寸`);
}
assert.doesNotMatch(rootStyles, /^\.phone-status\s*\{/m, "根样式不得重复定义共享状态栏");
assert.doesNotMatch(runtimeStyles, /^\.phone-status\s*\{/m, "运行时样式不得重复定义共享状态栏");
assert.doesNotMatch(chatStyles, /\.wechat-chat-screen \.phone-status\s*\{/m, "聊天不得二次缩放共享状态栏");

assert.match(sharedTopStyles, /--phone-status-padding-left:\s*48px/);
assert.match(sharedTopStyles, /--phone-status-padding-right:\s*31px/);
assert.match(sharedTopStyles, /--phone-signal-width:\s*22px/);
assert.match(sharedTopStyles, /--phone-wifi-width:\s*24\.5px/);
assert.match(sharedTopStyles, /--phone-battery-width:\s*28px/);
assert.match(sharedTopStyles, /\.phone-screen \.phone-status\s*\{/);
assert.match(sharedTopStyles, /--phone-status-padding-left:\s*43\.535px/);
assert.match(sharedTopStyles, /\.phone-screen \.phone-native-nav-icon\s*\{/);

assert.match(appSource, /capturePixels\(node, \{[\s\S]*scope,[\s\S]*kind: type === "chat"/);
assert.match(appSource, /pixelRatio: 3/);
assert.match(chatSource, /<PhoneDeviceFrame ref=\{captureRef\}/);
assert.match(captureSource, /await document\.fonts\.ready/);
assert.match(captureSource, /node\.querySelectorAll\("img"\)/);
assert.doesNotMatch(previewSource, /<svg[^>]*(?:back|more)/i, "返回和更多不得退回临时 SVG 图标");

for (const asset of ["nav-back.png", "nav-more.png"]) {
  const image = sharp(fileURLToPath(new URL(`../public/chat/native/${asset}`, import.meta.url)));
  const metadata = await image.metadata();
  assert.equal(metadata.width, 72, `${asset} 宽度必须为 72`);
  assert.equal(metadata.height, 72, `${asset} 高度必须为 72`);
  assert.equal(metadata.hasAlpha, true, `${asset} 必须保留透明通道`);
  const { data, info: { channels } } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let alphaPixels = 0;
  for (let offset = channels - 1; offset < data.length; offset += channels) {
    if (data[offset] > 0) alphaPixels += 1;
  }
  assert.ok(alphaPixels > 0, `${asset} 的透明通道内必须存在有效图形`);
}

console.log("顶部导出验证通过：朋友圈与聊天共享同一状态栏和原生导航图标，390/430 几何桥接与导出捕获链均已锁定。");
