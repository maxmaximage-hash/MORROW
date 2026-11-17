const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

async function run() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await window.loadFile(path.join(__dirname, "fixtures/chat-privacy-pixels.html"));
  const result = await window.webContents.executeJavaScript("window.__privacyPixelResult");

  assert.deepEqual(
    result.regionKinds,
    ["manual", "peer-avatar", "self-avatar", "title"],
    "智能标题、双方头像与手工框选必须进入同一隐私区域集合",
  );
  assert.equal(result.firstBlurMatchesSecond, true, "blur→pixelate→blur 必须恢复为同一确定性像素结果");
  assert.equal(result.effectsDiffer, true, "模糊与马赛克的最终像素必须不同");
  assert.equal(result.outsideAlpha, 0, "隐私 Canvas 不得改写打码区域以外的像素");

  for (const [kind, stats] of Object.entries(result.regions)) {
    assert.equal(stats.blur.opaque, stats.blur.area, `${kind} 的模糊区域必须完整覆盖`);
    assert.equal(stats.pixelate.opaque, stats.pixelate.area, `${kind} 的马赛克区域必须完整覆盖`);
    assert.ok(
      stats.blurChangedFromSource > stats.blur.area * 0.5,
      `${kind} 的模糊必须真实改变原始像素`,
    );
    assert.ok(
      stats.pixelateChangedFromSource > stats.pixelate.area * 0.5,
      `${kind} 的马赛克必须真实改变原始像素`,
    );
    assert.ok(
      stats.pixelate.uniqueColors < stats.blur.uniqueColors,
      `${kind} 的马赛克必须形成比模糊更少的离散色块`,
    );
  }

  console.log("聊天隐私最终像素验证通过：智能区域与手工区域共享同一 Canvas，效果连续切换稳定。");
  window.destroy();
}

app.whenReady()
  .then(run)
  .then(() => app.quit())
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
