const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");
const temporaryProfile = fs.mkdtempSync(path.join(os.tmpdir(), "morrow-media-text-"));
app.setPath("userData", temporaryProfile);

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const evaluate = (window, source) => window.webContents.executeJavaScript(`(async () => { ${source} })()`);

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (await evaluate(window, `return Boolean(${expression});`)) return;
    await pause(50);
  }
  throw new Error(message);
}

async function clickButton(window, text, selector = ".media-annotation-text-panel") {
  await evaluate(window, `
    const button = Array.from(document.querySelector(${JSON.stringify(selector)}).querySelectorAll('button'))
      .find((node) => node.textContent.trim() === ${JSON.stringify(text)});
    if (!button) throw new Error('找不到按钮 ' + ${JSON.stringify(text)});
    button.click();
  `);
  await pause(70);
}

async function enterInput(window, selector, value) {
  await evaluate(window, `
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('找不到输入框 ' + ${JSON.stringify(selector)});
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  `);
  await pause(70);
}

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const window = new BrowserWindow({
    width: 1680,
    height: 1040,
    show: true,
    webPreferences: {
      partition: `morrow-media-text-${Date.now()}`,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const pageErrors = [];
  window.webContents.on("console-message", (event) => {
    if ((event.level === "error" || event.level >= 3) && !event.message.includes("404")) pageErrors.push(event.message);
  });
  const evidenceDirectory = path.join(temporaryProfile, "evidence");
  fs.mkdirSync(evidenceDirectory);
  const capture = async (name) => {
    await evaluate(window, `
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    `);
    await pause(120);
    const screenshot = await window.webContents.capturePage();
    fs.writeFileSync(path.join(evidenceDirectory, name), screenshot.toPNG());
  };
  const results = [];
  const check = async (name, action) => {
    try {
      results.push({ name, ok: true, detail: await action() });
    } catch (error) {
      results.push({ name, ok: false, error: error.message });
    }
  };
  try {
    await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/media-text.html`);
    await waitFor(window, "document.querySelector('.media-annotation-image-stage')?.clientWidth > 100", "图片编辑器未渲染");
    await pause(150);
    await clickButton(window, "文字", ".media-annotation-mode-tabs");
    await clickButton(window, "＋ 添加文字");
    await waitFor(window, "document.querySelector('.media-text-layer .gravity-text-annotation')", "新增文字未产生图层");

    await check("新增 placeholder 在缩小图片中保持可见", async () => {
      const metrics = await evaluate(window, `
        const placeholder = document.querySelector('.media-text-layer .gravity-text-placeholder');
        const rect = placeholder.getBoundingClientRect();
        const item = placeholder.closest('.gravity-text-annotation');
        return { width: rect.width, height: rect.height, logicalFontSize: parseFloat(getComputedStyle(placeholder).fontSize), selected: item.classList.contains('is-selected') };
      `);
      assert.ok(metrics.height > 12, `placeholder 实际高度 ${metrics.height}px`);
      assert.ok(metrics.width > 24, `placeholder 实际宽度 ${metrics.width}px`);
      assert.equal(metrics.selected, true);
      await capture("01-placeholder.png");
      return metrics;
    });

    await check("textarea 输入即时写入 recipe", async () => {
      await evaluate(window, "document.querySelector('.gravity-text-content-section textarea').focus();");
      await window.webContents.insertText("文字测试");
      await waitFor(window, "window.__mediaTextRecipe.text[0]?.text === '文字测试'", "文字输入未保存");
      return await evaluate(window, "return window.__mediaTextRecipe.text[0].text;");
    });

    await check("字体菜单默认收起，打开后有界且可滚动", async () => {
      const closed = await evaluate(window, "return getComputedStyle(document.querySelector('.gravity-font-picker-menu')).display;");
      assert.equal(closed, "none");
      await clickButton(window, "⌄");
      const metrics = await evaluate(window, `
        const menu = document.querySelector('.gravity-font-picker-menu');
        return { display: getComputedStyle(menu).display, height: menu.clientHeight, scrollHeight: menu.scrollHeight, overflow: getComputedStyle(menu).overflowY };
      `);
      assert.equal(metrics.display, "block");
      assert.ok(metrics.height > 100 && metrics.height <= 270, `字体菜单高度 ${metrics.height}px`);
      assert.ok(metrics.scrollHeight > metrics.height);
      assert.ok(["auto", "scroll"].includes(metrics.overflow));
      await capture("02-font-menu.png");
      return metrics;
    });

    await check("字体选择写回同一图层", async () => {
      await evaluate(window, `
        const picker = document.querySelector('.gravity-font-picker');
        if (!picker.classList.contains('open')) picker.querySelector('.gravity-font-picker-arrow').click();
        const font = picker.querySelector('[data-font-value="Arial"][data-font-copy="original"]');
        if (!font) throw new Error('没有 Arial 字体选项');
        font.click();
      `);
      await waitFor(window, "window.__mediaTextRecipe.text[0]?.fontFamily === 'Arial'", "字体未保存");
      return await evaluate(window, "return window.__mediaTextRecipe.text[0].fontFamily;");
    });

    await check("字号超过 240 可保存且重开保持", async () => {
      await evaluate(window, `
        const label = Array.from(document.querySelectorAll('.gravity-text-range')).find((node) => node.firstElementChild.textContent === '大小');
        const range = label.querySelector('input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '280');
        range.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await waitFor(window, "window.__mediaTextRecipe.text[0]?.fontSize === 280", "大字号被截断或未写入");
      return await evaluate(window, "return window.__mediaTextRecipe.text[0].fontSize;");
    });

    await check("预设创建、重命名和删除", async () => {
      await clickButton(window, "另存为");
      await enterInput(window, ".gravity-text-preset-dialog input", "图片测试预设");
      await clickButton(window, "确认保存");
      await waitFor(window, "document.querySelector('.gravity-text-presets select')?.selectedOptions[0]?.textContent === '图片测试预设'", "预设创建未生效");
      await clickButton(window, "重命名");
      await enterInput(window, ".gravity-text-preset-dialog input", "图片测试改名");
      await clickButton(window, "确认重命名");
      await waitFor(window, "document.querySelector('.gravity-text-presets select')?.selectedOptions[0]?.textContent === '图片测试改名'", "预设重命名未生效");
      await clickButton(window, "删除", ".gravity-text-preset-actions");
      await waitFor(window, "!Array.from(document.querySelector('.gravity-text-presets select').options).some((item) => item.textContent === '图片测试改名')", "预设删除未生效");
      return { presetId: await evaluate(window, "return window.__mediaTextRecipe.text[0].presetId;") };
    });

    await check("原生鼠标拖动按缩放坐标移动", async () => {
      await enterInput(window, ".gravity-text-content-section textarea", "测试");
      const before = await evaluate(window, `
        const item = document.querySelector('.media-text-layer .gravity-text-annotation');
        const rect = item.getBoundingClientRect();
        const frame = document.querySelector('.media-text-layer-frame');
        const scale = new DOMMatrixReadOnly(getComputedStyle(frame).transform).a;
        return { x: rect.left + Math.min(20, rect.width / 2), y: rect.top + Math.min(20, rect.height / 2), scale, annotation: window.__mediaTextRecipe.text[0] };
      `);
      window.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(before.x), y: Math.round(before.y) });
      window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: Math.round(before.x), y: Math.round(before.y) });
      await pause(30);
      window.webContents.sendInputEvent({ type: "mouseMove", button: "left", x: Math.round(before.x + 40), y: Math.round(before.y + 30) });
      await pause(50);
      window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: Math.round(before.x + 40), y: Math.round(before.y + 30) });
      await pause(100);
      const after = await evaluate(window, "return window.__mediaTextRecipe.text[0];");
      assert.ok(Math.abs(after.x - before.annotation.x - 40 / before.scale) < 3, `横向移动 ${after.x - before.annotation.x}，期望 ${40 / before.scale}`);
      assert.ok(Math.abs(after.y - before.annotation.y - 30 / before.scale) < 3, `纵向移动 ${after.y - before.annotation.y}，期望 ${30 / before.scale}`);
      return { scale: before.scale, dx: after.x - before.annotation.x, dy: after.y - before.annotation.y };
    });

    await check("关闭重开保留文字内容、字体、字号与位置", async () => {
      const before = await evaluate(window, "return window.__mediaTextRecipe.text[0];");
      await evaluate(window, "document.querySelector('[aria-label=\"关闭图片标注\"]').click();");
      await waitFor(window, "!document.querySelector('.media-annotation-editor')", "编辑器未关闭");
      await evaluate(window, "document.querySelector('#reopen-editor').click();");
      await waitFor(window, "document.querySelector('.media-annotation-image-stage')?.clientWidth > 100", "编辑器未重开");
      await pause(150);
      await clickButton(window, "文字", ".media-annotation-mode-tabs");
      const after = await evaluate(window, "return window.__mediaTextRecipe.text[0];");
      assert.deepEqual(after, before);
      const text = await evaluate(window, "return document.querySelector('.media-text-layer .gravity-text-annotation > span').textContent;");
      assert.equal(text, before.text);
      const fontSize = await evaluate(window, "return parseFloat(getComputedStyle(document.querySelector('.media-text-layer .gravity-text-annotation > span')).fontSize);");
      assert.equal(fontSize, 280);
      await capture("03-reopened-editor.png");
      return { text: after.text, fontFamily: after.fontFamily, fontSize: after.fontSize, x: after.x, y: after.y };
    });

    await check("原图和缩略图文字位置比例一致", async () => {
      await evaluate(window, `
        window.__mediaTextFixture.setRecipe({ mediaId: 'media-text-fixture', width: 1600, height: 2400, textVisible: true,
          text: [{ id: 'ratio-test', text: '同比例', x: 320, y: 840, fontSize: 80, fontFamily: 'Arial', color: '#ffffff' }] });
      `);
      await waitFor(window, "document.querySelectorAll('#preview-pair .gravity-text-annotation').length === 2", "两种尺寸文字预览未渲染");
      const metrics = await evaluate(window, `
        return Array.from(document.querySelectorAll('#preview-pair .morrow-privacy-preview-image')).map((wrapper) => {
          const frame = wrapper.getBoundingClientRect();
          const item = wrapper.querySelector('.gravity-text-annotation').getBoundingClientRect();
          const text = wrapper.querySelector('.gravity-text-annotation > span').getBoundingClientRect();
          return { x: (item.left - frame.left) / frame.width, y: (item.top - frame.top) / frame.height, textHeight: text.height };
        });
      `);
      assert.ok(Math.abs(metrics[0].x - .2) < .003);
      assert.ok(Math.abs(metrics[0].y - .35) < .003);
      assert.ok(Math.abs(metrics[0].x - metrics[1].x) < .003);
      assert.ok(Math.abs(metrics[0].y - metrics[1].y) < .003);
      assert.ok(Math.abs(metrics[0].textHeight - metrics[1].textHeight) < 1);
      await evaluate(window, "document.querySelector('[aria-label=\"关闭图片标注\"]').click();");
      await waitFor(window, "!document.querySelector('.media-annotation-editor')", "预览截图前编辑器未关闭");
      await capture("04-original-thumbnail.png");
      return metrics;
    });

    await check("文字与隐私区域重叠时显示在隐私像素上方", async () => {
      await evaluate(window, `
        window.__mediaTextFixture.setRecipe({ mediaId: 'media-text-fixture', width: 1600, height: 2400, textVisible: true,
          privacy: { enabled: true, effect: 'blur', intensity: 2, regions: [{ id: 'overlap-region', x: .05, y: .05, width: .9, height: .9 }] },
          text: [{ id: 'overlap-text', text: '同比例', x: 320, y: 840, fontSize: 80, fontFamily: 'Arial', color: '#ffffff' }] });
      `);
      await waitFor(window, "window.__mediaTextRecipe.privacy.regions.length === 1 && document.querySelectorAll('#preview-pair .gravity-text-annotation').length === 2", "重叠样例未渲染");
      const paintSettled = async () => {
        await evaluate(window, `
          await document.fonts.ready;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        `);
        await pause(120);
      };
      const brightTextPixels = async () => {
        const rectangles = await evaluate(window, `
          return Array.from(document.querySelectorAll('#preview-pair .gravity-text-annotation > span')).map((text) => {
            const rect = text.getBoundingClientRect();
            return { x: Math.floor(rect.left - 2), y: Math.floor(rect.top - 2), width: Math.ceil(rect.width + 4), height: Math.ceil(rect.height + 4) };
          });
        `);
        const counts = [];
        for (const rectangle of rectangles) {
          const pixels = await window.webContents.capturePage(rectangle);
          const data = pixels.toBitmap();
          let bright = 0;
          for (let offset = 0; offset < data.length; offset += 4) {
            if (data[offset] >= 230 && data[offset + 1] >= 230 && data[offset + 2] >= 230 && data[offset + 3] >= 230) bright += 1;
          }
          counts.push(bright);
        }
        return counts;
      };
      await paintSettled();
      const layerMetrics = await evaluate(window, `
        return Array.from(document.querySelectorAll('#preview-pair .morrow-privacy-preview-image')).map((wrapper) => {
          const canvas = wrapper.querySelector('.morrow-privacy-preview-overlay');
          const pixel = canvas.getContext('2d').getImageData(Math.round(canvas.width * .2), Math.round(canvas.height * .35), 1, 1).data;
          return { privacyZ: Number(getComputedStyle(canvas).zIndex), textZ: Number(getComputedStyle(wrapper.querySelector('.media-preview-text-frame')).zIndex), privacyAlphaAtText: pixel[3] };
        });
      `);
      layerMetrics.forEach((metric) => {
        assert.ok(metric.textZ > metric.privacyZ, `文字层 ${metric.textZ} 必须高于隐私层 ${metric.privacyZ}`);
        assert.ok(metric.privacyAlphaAtText > 240, "文字位置必须确实被隐私区域覆盖");
      });
      const visibleCounts = await brightTextPixels();
      visibleCounts.forEach((count) => assert.ok(count > 30, `隐私区域上方只找到 ${count} 个白色文字像素`));
      await capture("05-text-over-privacy.png");
      await evaluate(window, "document.querySelectorAll('#preview-pair .media-preview-text-frame').forEach((node) => { node.style.zIndex = '2'; });");
      await paintSettled();
      const coveredCounts = await brightTextPixels();
      coveredCounts.forEach((count) => assert.equal(count, 0, "降低文字层级的负对照应被隐私层完全覆盖"));
      await evaluate(window, "document.querySelectorAll('#preview-pair .media-preview-text-frame').forEach((node) => { node.style.zIndex = ''; });");
      await paintSettled();
      return { layerMetrics, visibleTextPixels: visibleCounts, negativeControlTextPixels: coveredCounts };
    });

    console.log(JSON.stringify({ isolated: true, partition: "memory", evidenceDirectory, results, pageErrors }, null, 2));
    assert.equal(results.filter((result) => !result.ok).length, 0, "图片文字浏览器回归存在失败项");
    assert.equal(pageErrors.length, 0, "浏览器存在渲染错误");
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
