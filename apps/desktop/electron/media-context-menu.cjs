function registerMediaContextMenu({ ipcMain, Menu, shell, dialog, getMainWindow, resolveMediaFile, requireValidLicense }) {
  const channel = "morrow:show-media-context-menu";
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, source) => {
    const window = getMainWindow?.();
    if (!window || window.isDestroyed() || event.sender !== window.webContents
      || (event.senderFrame && event.senderFrame !== window.webContents.mainFrame)) {
      throw new Error("MORROW 桌面请求来源无效");
    }
    const licenseError = (error) => ({
      __morrowLicenseError: true,
      error: error.message || "MORROW 授权已失效",
      license: error.license || { valid: false, reason: "service" },
    });
    try {
      await requireValidLicense();
    } catch (error) {
      if (error.code === "MORROW_LICENSE_INVALID" || error.status === 423) return licenseError(error);
      throw error;
    }
    if (typeof source !== "string" || !source.trim()) throw new Error("图片来源为空，无法在访达中显示");
    return new Promise((resolve) => {
      let selected = false;
      let settled = false;
      let menu;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        window.removeListener("closed", onClosed);
        resolve(result);
      };
      const onClosed = () => {
        finish({ canceled: true });
      };
      const reveal = async () => {
        if (window.isDestroyed()) return finish({ canceled: true });
        try {
          await requireValidLicense();
          const filePath = await resolveMediaFile(source);
          if (window.isDestroyed()) return finish({ canceled: true });
          shell.showItemInFolder(filePath);
          finish({ revealed: true, filePath });
        } catch (error) {
          if (settled || window.isDestroyed()) return finish({ canceled: true });
          if (error.code === "MORROW_LICENSE_INVALID" || error.status === 423) return finish(licenseError(error));
          dialog.showErrorBox("无法在访达中显示", error.message || "图片原文件无法定位");
          finish({ error: error.message || "图片原文件无法定位" });
        }
      };
      try {
        menu = Menu.buildFromTemplate([{
          label: "在访达中显示",
          click: () => { selected = true; void reveal(); },
        }]);
        window.once("closed", onClosed);
        menu.popup({ window, callback: () => { if (!selected) finish({ canceled: true }); } });
      } catch (error) {
        dialog.showErrorBox("无法显示图片菜单", error.message || "请稍后重试");
        finish({ error: error.message || "无法显示图片菜单" });
      }
    });
  });
}

module.exports = { registerMediaContextMenu };
