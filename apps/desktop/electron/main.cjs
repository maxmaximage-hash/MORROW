const { app, BrowserWindow, Menu, ipcMain, shell, dialog } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { registerCreationDesktopBridge } = require("./creation-desktop.cjs");
const { registerMediaContextMenu } = require("./media-context-menu.cjs");

const applicationRoot = path.resolve(__dirname, "..");
const distributionRoot = path.join(applicationRoot, "dist");
const hostModuleUrl = pathToFileURL(path.join(applicationRoot, "src", "host", "morrow-host.mjs")).href;
const creationHostModuleUrl = pathToFileURL(path.join(applicationRoot, "src", "modules", "creation-studio", "host", "creation-host.mjs")).href;
const applicationIcon = path.join(applicationRoot, "assets", "branding", "morrow-app-icon.png");
const hostAddress = "127.0.0.1";
const requestedHostPort = Number.parseInt(process.env.MORROW_HOST_PORT || "4178", 10);
const hostPort = Number.isInteger(requestedHostPort) && requestedHostPort >= 0 && requestedHostPort <= 65535 ? requestedHostPort : 4178;
// Only isolated development smoke tests may run the real shell without presenting it.
const hiddenStartupTest = !app.isPackaged && hostPort === 0 && process.env.MORROW_HEADLESS_STARTUP_TEST === "1"
  && Boolean(process.env.MORROW_READY_FILE && process.env.MORROW_USER_DATA_ROOT && process.env.MORROW_DATA_ROOT);
if (hiddenStartupTest && process.platform === "darwin") app.setActivationPolicy("accessory");

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

let localServer = null;
let mainWindow = null;
let closeSavePending = false;
let closeSaveReady = false;
let appQuitRequested = false;

app.setName("MORROW");
app.setPath("userData", path.resolve(process.env.MORROW_USER_DATA_ROOT || path.join(app.getPath("appData"), "MORROW")));

function sendPlain(response, statusCode, message) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(message);
}

function resolveStaticFile(requestUrl) {
  const pathname = decodeURIComponent(new URL(requestUrl, `http://${hostAddress}`).pathname);
  const requestedPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(distributionRoot, requestedPath);
  if (filePath !== distributionRoot && !filePath.startsWith(`${distributionRoot}${path.sep}`)) return "";
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return filePath;
  return path.join(distributionRoot, "index.html");
}

function serveStaticFile(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, `http://${hostAddress}`).pathname);
  if (pathname.startsWith("/api/")) {
    sendPlain(response, 404, "Not found");
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendPlain(response, 404, "Not found");
    return;
  }
  const filePath = resolveStaticFile(request.url);
  if (!filePath || !fs.existsSync(filePath)) {
    sendPlain(response, 404, "MORROW 前端尚未构建，请先运行 npm run build");
    return;
  }
  const extension = path.extname(filePath).toLowerCase();
  response.statusCode = 200;
  response.setHeader("Content-Type", mimeTypes.get(extension) || "application/octet-stream");
  response.setHeader(
    "Cache-Control",
    path.basename(filePath) === "index.html" ? "no-store" : "public, max-age=31536000, immutable",
  );
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(filePath)
    .on("error", () => sendPlain(response, 500, "MORROW 本地文件读取失败"))
    .pipe(response);
}

function reportReady(url, extra = {}) {
  if (!process.env.MORROW_READY_FILE) return;
  const file = path.resolve(process.env.MORROW_READY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ url, pid: process.pid, ...extra }), "utf8");
}

async function startLocalServer() {
  const { createMorrowApiMiddleware, requireValidMorrowLicense, resolveMorrowMediaFile } = await import(hostModuleUrl);
  const creationHost = await import(creationHostModuleUrl);
  const { createCreationApiMiddleware } = creationHost;
  const apiMiddleware = createMorrowApiMiddleware();
  const creationApiMiddleware = createCreationApiMiddleware();

  // Opening the shell must not depend on the active Library, a NAS mount, or
  // the optional native image picker.  Each API already validates and opens
  // its own data boundary when the user actually asks for that feature.
  // Warming them here made a transient NAS or helper failure fatal before the
  // first window could be shown.

  localServer = http.createServer((request, response) => {
    Promise.resolve(apiMiddleware(request, response, () => creationApiMiddleware(request, response, () => serveStaticFile(request, response))))
      .catch((error) => {
        if (!response.writableEnded) sendPlain(response, 500, error.message || "MORROW 本地服务启动失败");
      });
  });

  await new Promise((resolve, reject) => {
    localServer.once("error", reject);
    localServer.listen(hostPort, hostAddress, resolve);
  });
  const actualPort = localServer.address().port;
  const applicationUrl = `http://${hostAddress}:${actualPort}/`;
  if (!hiddenStartupTest) reportReady(applicationUrl);
  registerCreationDesktopBridge({
    baseUrl: applicationUrl,
    getMainWindow: () => mainWindow,
    creationHost,
    requireValidLicense: requireValidMorrowLicense,
  });
  const { sharePreparedIphone } = await import(new URL("./iphone-share.mjs", hostModuleUrl).href);
  ipcMain.removeHandler("morrow:share-iphone");
  ipcMain.handle("morrow:share-iphone", async (event, token) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("隔空投送请求来源无效");
    await requireValidMorrowLicense();
    return sharePreparedIphone(token);
  });
  registerMediaContextMenu({
    ipcMain, Menu, shell, dialog,
    getMainWindow: () => mainWindow,
    resolveMediaFile: resolveMorrowMediaFile,
    requireValidLicense: requireValidMorrowLicense,
  });
  return applicationUrl;
}

function installApplicationMenu() {
  const template = [
    {
      label: "MORROW",
      submenu: [
        { role: "about", label: "关于 MORROW" },
        { type: "separator" },
        { role: "hide", label: "隐藏 MORROW" },
        { role: "hideOthers", label: "隐藏其他" },
        { role: "unhide", label: "全部显示" },
        { type: "separator" },
        { role: "quit", label: "退出 MORROW" },
      ],
    },
    { role: "editMenu", label: "编辑" },
    { role: "viewMenu", label: "显示" },
    { role: "windowMenu", label: "窗口" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function enforceMorrowPageZoom(window) {
  const contents = window?.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.setZoomFactor(1);
  const limits = contents.setVisualZoomLevelLimits?.(1, 1);
  if (limits && typeof limits.catch === "function") limits.catch(() => {});
}

async function createMainWindow(applicationUrl) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: "#f4f2ed",
    show: false,
    title: "MORROW",
    webPreferences: {
      allowRunningInsecureContent: false,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
    },
  });

  // Electron persists per-host zoom in the profile.  MORROW's fitted preview
  // and native compositor capture share a 100% CSS coordinate space, so a
  // stale Cmd-minus value must never make the top-level UI render at 50% on
  // the next launch.  Capture still restores a user's value for the current
  // transaction, while every new window starts from the supported 100% scale.
  enforceMorrowPageZoom(mainWindow);
  mainWindow.webContents.on("did-finish-load", () => enforceMorrowPageZoom(mainWindow));
  mainWindow.once("ready-to-show", () => {
    enforceMorrowPageZoom(mainWindow);
    if (hiddenStartupTest) {
      reportReady(applicationUrl, { hidden: !mainWindow.isVisible() && !mainWindow.isFocused() });
      return;
    }
    mainWindow.show();
    mainWindow.focus();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(applicationUrl)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  mainWindow.on("close", (event) => {
    if (closeSaveReady || mainWindow.webContents.isDestroyed()) return;
    event.preventDefault();
    if (closeSavePending) return;
    closeSavePending = true;
    mainWindow.webContents.send("morrow:before-close");
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    closeSavePending = false;
    closeSaveReady = false;
    appQuitRequested = false;
  });

  await mainWindow.loadURL(applicationUrl);
}

ipcMain.on("morrow:close-save-result", (event, result = {}) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  closeSavePending = false;
  if (!result.ok) {
    appQuitRequested = false;
    if (hiddenStartupTest) return;
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  closeSaveReady = true;
  if (appQuitRequested) app.quit();
  else mainWindow.close();
});

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || hiddenStartupTest) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

app.whenReady().then(async () => {
    if (process.platform === "darwin" && fs.existsSync(applicationIcon)) app.dock.setIcon(applicationIcon);
    installApplicationMenu();
    const applicationUrl = await startLocalServer();
    await createMainWindow(applicationUrl);
    app.on("activate", async () => {
      if (!BrowserWindow.getAllWindows().length) await createMainWindow(applicationUrl);
    });
  }).catch((error) => {
    // Keep a structured local diagnostic.  Do not write the original Error to
    // Electron's stdout stream: the crash report shows the old fatal path
    // stopping while Node was writing that stream, which hid the real failure.
    const diagnosticPath = path.join(app.getPath("userData"), "startup-failure.json");
    const diagnostic = {
      at: new Date().toISOString(),
      phase: "desktop-startup",
      name: error?.name || "Error",
      message: error?.message || String(error),
      stack: error?.stack || "",
    };
    fs.promises.mkdir(path.dirname(diagnosticPath), { recursive: true })
      .then(() => fs.promises.writeFile(diagnosticPath, JSON.stringify(diagnostic, null, 2), "utf8"))
      .catch(() => {});
    app.quit();
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (!closeSaveReady && mainWindow && !mainWindow.isDestroyed()) {
    event.preventDefault();
    appQuitRequested = true;
    if (!closeSavePending) {
      closeSavePending = true;
      mainWindow.webContents.send("morrow:before-close");
    }
    return;
  }
  localServer?.close();
  localServer = null;
});
