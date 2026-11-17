const assert = require("node:assert/strict");
const { app, BrowserWindow, nativeImage } = require("electron");

async function captureRawSize(window, rect, { targetWidth, devicePixelRatio }) {
  const shot = await window.webContents.debugger.sendCommand("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
    clip: { ...rect, scale: targetWidth / (rect.width * devicePixelRatio) },
  });
  return nativeImage.createFromBuffer(Buffer.from(shot.data, "base64")).getSize();
}

async function captureProductionSize(window, rect, { targetWidth, targetHeight, devicePixelRatio }) {
  const scale = targetWidth / (rect.width * devicePixelRatio);
  const overscanCssPixels = Math.max(1, 4 / Math.max(0.001, scale * devicePixelRatio));
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  const width = Math.ceil(rect.x + rect.width) - x;
  const height = Math.ceil(rect.y + rect.height) - y;
  const shot = await window.webContents.debugger.sendCommand("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
    clip: {
      x: rect.x,
      y: rect.y,
      width: Math.min(width, rect.width + overscanCssPixels),
      height: Math.min(height, rect.height + overscanCssPixels),
      scale,
    },
  });
  const image = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
  return image.crop({ x: 0, y: 0, width: targetWidth, height: targetHeight }).getSize();
}

async function run() {
  const window = new BrowserWindow({ width: 900, height: 680, show: false, webPreferences: { backgroundThrottling: false } });
  await window.loadURL(`data:text/html,${encodeURIComponent(`
    <style>
      body { margin: 0; overflow: hidden; background: #ddd; }
      #phone { width: 430px; height: 932px; transform: scale(.5); transform-origin: top left;
        background: repeating-conic-gradient(#000 0 25%, #fff 0 50%) 0 / 4px 4px; }
    </style><div id="phone"></div>
  `)}`);
  const rect = await window.webContents.executeJavaScript(`(() => {
    const value = document.querySelector('#phone').getBoundingClientRect();
    return { x: value.x, y: value.y, width: value.width, height: value.height };
  })()`);
  const targetWidth = 1290;
  const targetHeight = 2796;
  const devicePixelRatio = await window.webContents.executeJavaScript("window.devicePixelRatio");
  window.webContents.debugger.attach("1.3");
  try {
    const shot = await window.webContents.debugger.sendCommand("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      clip: { ...rect, scale: targetWidth / (rect.width * devicePixelRatio) },
    });
    const image = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
    assert.deepEqual(image.getSize(), { width: targetWidth, height: targetHeight }, "CDP 必须按目标原生密度直接输出，不得先截小图再放大");
    const bitmap = image.toBitmap();
    let grayPixels = 0;
    for (let offset = 0; offset < bitmap.length; offset += 4) {
      const value = bitmap[offset];
      if (value > 12 && value < 243) grayPixels += 1;
    }
    assert.ok(grayPixels < bitmap.length / 200, "高密度截图不得把缩放预览先插值成大面积灰边");

    await window.loadURL(`data:text/html,${encodeURIComponent(`
      <style>
        body { margin: 0; overflow: hidden; background: #ddd; }
        #host { position: absolute; left: 21.35px; top: 17.65px; width: 278.25px; height: 603.15px; overflow: hidden; }
        #phone { width: 430px; height: 932px; transform: scale(.647); transform-origin: top left;
          background: repeating-linear-gradient(90deg, #000 0 1px, #fff 1px 2px); }
      </style><div id="host"><div id="phone"></div></div>
    `)}`);
    const fractionalRect = await window.webContents.executeJavaScript(`(() => {
      const value = document.querySelector('#host').getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height };
    })()`);
    const rawFractionalSize = await captureRawSize(window, fractionalRect, { targetWidth, devicePixelRatio });
    assert.notDeepEqual(rawFractionalSize, { width: targetWidth, height: targetHeight }, "基线必须覆盖旧裸 CDP 小数几何会丢像素的失败");
    const fractionalSize = await captureProductionSize(window, fractionalRect, { targetWidth, targetHeight, devicePixelRatio });
    assert.deepEqual(fractionalSize, { width: targetWidth, height: targetHeight }, "小数缩放的可见预览也必须精确输出 1290×2796");
  } finally {
    window.webContents.debugger.detach();
    window.destroy();
  }
  console.log("CDP 高密度捕获验证通过：缩放预览可直接生成 1290×2796 原生截图。");
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
