const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const root = path.resolve(__dirname, "..");

async function waitFor(window, expression, message) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const result = await window.webContents.executeJavaScript(`Boolean(${expression})`);
    if (result) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function evaluate(window, source) {
  return window.webContents.executeJavaScript(`(async () => { ${source} })()`);
}

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  const window = new BrowserWindow({
    width: 1680,
    height: 1040,
    show: false,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL(`http://127.0.0.1:${address.port}/scripts/fixtures/moments-image-drop.html`);
    await waitFor(window, "document.querySelectorAll('.product-mode-switch button').length === 2", "模拟器未渲染");
    await evaluate(window, `document.querySelectorAll('.product-mode-switch button')[0].click();`);
    await waitFor(window, "document.querySelector('.add-image')", "朋友圈编辑图片格未渲染");

    const result = await evaluate(window, `
      const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
      const file = (name, color) => new File([
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="' + color + '"/></svg>'
      ], name, { type: 'image/svg+xml' });
      const transfer = (files) => {
        const data = new DataTransfer();
        files.forEach((item) => data.items.add(item));
        return data;
      };
      const enter = (target, files) => {
        const dataTransfer = transfer(files);
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
        return dataTransfer;
      };
      const drop = (target, files) => {
        const dataTransfer = enter(target, files);
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      };
      const refs = (selector) => Array.from(document.querySelectorAll(selector)).map((node) => node.querySelector('img')?.dataset.morrowFullSrc || node.querySelector('img')?.src || '');

      const add = document.querySelector('.add-image');
      const firstFiles = [file('first.svg', '#d92121'), file('second.svg', '#215bd9')];
      enter(add, firstFiles);
      await wait(20);
      const addTargetGreen = add.classList.contains('is-external-drag');
      drop(add, firstFiles);
      while (document.querySelectorAll('.upload-thumb').length !== 2) await wait(20);
      const initialEditor = refs('.upload-thumb');
      const initialPreview = refs('.publish-sortable-image');

      const editorTiles = document.querySelectorAll('.upload-thumb');
      const editorSecondFiles = [file('editor-replacement.svg', '#11a95b'), file('ignored.svg', '#111111')];
      enter(editorTiles[1], editorSecondFiles);
      await wait(20);
      const editorTargetOnly = editorTiles[1].classList.contains('is-external-drop-target') && !editorTiles[0].classList.contains('is-external-drop-target');
      drop(editorTiles[1], editorSecondFiles);
      while (refs('.upload-thumb')[1] === initialEditor[1]) await wait(20);
      const afterEditor = refs('.upload-thumb');
      const editorOrderPreserved = afterEditor[0] === initialEditor[0] && afterEditor[1] !== initialEditor[1];
      const multiFileNotice = Array.from(document.querySelectorAll('.toast')).some((node) => node.textContent.includes('一次只替换一张'));

      const previewTiles = document.querySelectorAll('.publish-sortable-image');
      const previewReplacement = [file('preview-replacement.svg', '#e2b31b')];
      enter(previewTiles[1], previewReplacement);
      await wait(20);
      const previewTargetOnly = previewTiles[1].classList.contains('is-external-drop-target') && !previewTiles[0].classList.contains('is-external-drop-target');
      drop(previewTiles[1], previewReplacement);
      while (refs('.publish-sortable-image')[1] === afterEditor[1]) await wait(20);
      const afterPreview = refs('.publish-sortable-image');
      const previewOrderPreserved = afterPreview[0] === initialPreview[0] && afterPreview[1] !== initialPreview[1];

      const grid = document.querySelector('.image-grid-publish');
      const beforeGapDrop = refs('.publish-sortable-image');
      drop(grid, [file('gap.svg', '#444444')]);
      await wait(80);
      const gapIgnored = JSON.stringify(refs('.publish-sortable-image')) === JSON.stringify(beforeGapDrop);

      const editorAdd = document.querySelector('.add-image');
      drop(editorAdd, [file('third.svg', '#8d3bd1')]);
      while (document.querySelectorAll('.upload-thumb').length !== 3) await wait(20);
      const afterAdd = refs('.upload-thumb');
      const explicitAddAppended = afterAdd.length === 3 && afterAdd[0] === beforeGapDrop[0] && afterAdd[1] === beforeGapDrop[1];

      const importButton = Array.from(document.querySelectorAll('.header-actions button')).find((node) => node.textContent.includes('加入到内容库'));
      importButton?.click();
      while (!window.__morrowCreationRequests?.length) await wait(20);
      const structuredRequest = window.__morrowCreationRequests.at(-1);
      const structuredImport = {
        transferMode: structuredRequest?.transferMode,
        source: structuredRequest?.source,
        imageCount: structuredRequest?.images?.length || 0,
        hasTextField: Object.prototype.hasOwnProperty.call(structuredRequest || {}, 'text'),
        hasLocationField: Object.prototype.hasOwnProperty.call(structuredRequest || {}, 'location'),
        isSingleScreenshot: structuredRequest?.images?.length === 1 && String(structuredRequest.images[0]).includes('capture'),
      };

      return {
        addTargetGreen,
        editorTargetOnly,
        editorOrderPreserved,
        multiFileNotice,
        previewTargetOnly,
        previewOrderPreserved,
        gapIgnored,
        explicitAddAppended,
        structuredImport,
        editorCount: document.querySelectorAll('.upload-thumb').length,
        previewCount: document.querySelectorAll('.publish-sortable-image').length,
      };
    `);

    assert.deepEqual(result, {
      addTargetGreen: true,
      editorTargetOnly: true,
      editorOrderPreserved: true,
      multiFileNotice: true,
      previewTargetOnly: true,
      previewOrderPreserved: true,
      gapIgnored: true,
      explicitAddAppended: true,
      structuredImport: {
        transferMode: "structured-moments",
        source: "moments-simulator",
        imageCount: 3,
        hasTextField: true,
        hasLocationField: true,
        isSingleScreenshot: false,
      },
      editorCount: 3,
      previewCount: 3,
    });
    const beforeSort = await evaluate(window, `
      const tiles = Array.from(document.querySelectorAll('.upload-thumb'));
      const refs = tiles.map((node) => node.querySelector('img')?.dataset.morrowFullSrc || node.querySelector('img')?.src || '');
      const rects = tiles.map((node) => {
        const rect = node.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      });
      return { refs, rects };
    `);
    await evaluate(window, `
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const tiles = Array.from(document.querySelectorAll('.upload-thumb'));
      const fromRect = tiles[0].getBoundingClientRect();
      const toRect = tiles[2].getBoundingClientRect();
      const from = { x: fromRect.left + fromRect.width / 2, y: fromRect.top + fromRect.height / 2 };
      const to = { x: toRect.left + toRect.width / 2, y: toRect.top + toRect.height / 2 };
      const pointer = (type, target, point, buttons) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 71, pointerType: 'mouse', isPrimary: true,
        clientX: point.x, clientY: point.y, button: 0, buttons,
      }));
      pointer('pointerdown', tiles[0], from, 1);
      pointer('pointermove', document, { x: from.x + 9, y: from.y + 9 }, 1);
      await wait(30);
      pointer('pointermove', document, to, 1);
      await wait(80);
      pointer('pointerup', document, to, 0);
      await wait(120);
    `);
    const afterSort = await evaluate(window, `return Array.from(document.querySelectorAll('.upload-thumb')).map((node) => node.querySelector('img')?.dataset.morrowFullSrc || node.querySelector('img')?.src || '');`);
    assert.deepEqual(afterSort, [beforeSort.refs[1], beforeSort.refs[2], beforeSort.refs[0]], "外部文件 drop 不得破坏既有内部图片排序");
    console.log("朋友圈图片格真实 Chromium 拖放验证通过。");
  } finally {
    window.destroy();
    await server.close();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
