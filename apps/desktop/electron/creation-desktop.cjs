const { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } = require("electron");
const { execFile } = require("node:child_process");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic", ".heif", ".livp", ".libp"]);
const POST_IMAGE_THUMBNAIL_VERSION = 2;
let lastPostImageDirectory = "";

function apiRequest(baseUrl, endpoint, { method = "GET", body } = {}) {
  const url = new URL(`api/morrow/creation/${endpoint}`, baseUrl);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method,
      headers: payload ? {
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
      } : undefined,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        let result = {};
        try {
          result = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          result = {};
        }
        if ((response.statusCode || 500) >= 400) {
          const error = new Error(result.error || `MORROW 创作服务返回 ${response.statusCode}`);
          if (response.statusCode === 423) {
            error.code = "MORROW_LICENSE_INVALID";
            error.status = 423;
            error.license = result.license;
          }
          reject(error);
          return;
        }
        resolve(result);
      });
    });
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function isImageFile(fileName) {
  return IMAGE_EXTENSIONS.has(path.extname(String(fileName || "")).toLowerCase());
}

function imageMimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  if (extension === ".gif") return "image/gif";
  if (extension === ".avif") return "image/avif";
  if (extension === ".heic") return "image/heic";
  if (extension === ".heif") return "image/heif";
  return "image/jpeg";
}

function imageExtensionFromDataUrl(dataUrl = "") {
  const mime = String(dataUrl).match(/^data:image\/([a-zA-Z0-9.+-]+);base64,/)?.[1]?.toLowerCase();
  if (mime === "png") return ".png";
  if (mime === "webp") return ".webp";
  if (mime === "gif") return ".gif";
  if (mime === "avif") return ".avif";
  if (mime === "heic" || mime === "heif") return `.${mime}`;
  return ".jpg";
}

function jpegExifOrientation(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0x01) continue;
    if (marker === 0xd9 || marker === 0xda || offset + 2 > buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
    if (marker === 0xe1 && segmentLength >= 16 && buffer.toString("ascii", offset + 2, offset + 8) === "Exif\0\0") {
      const tiffOffset = offset + 8;
      const byteOrder = buffer.toString("ascii", tiffOffset, tiffOffset + 2);
      const littleEndian = byteOrder === "II";
      if (!littleEndian && byteOrder !== "MM") return null;
      const readUInt16 = (position) => littleEndian ? buffer.readUInt16LE(position) : buffer.readUInt16BE(position);
      const readUInt32 = (position) => littleEndian ? buffer.readUInt32LE(position) : buffer.readUInt32BE(position);
      if (tiffOffset + 8 > buffer.length || readUInt16(tiffOffset + 2) !== 0x2a) return null;
      const directoryOffset = tiffOffset + readUInt32(tiffOffset + 4);
      if (directoryOffset + 2 > buffer.length) return null;
      const entryCount = readUInt16(directoryOffset);
      for (let index = 0; index < entryCount; index += 1) {
        const entryOffset = directoryOffset + 2 + (index * 12);
        if (entryOffset + 12 > buffer.length) return null;
        if (readUInt16(entryOffset) === 0x0112) {
          const orientation = readUInt16(entryOffset + 8);
          return orientation >= 1 && orientation <= 8 ? orientation : null;
        }
      }
    }
    offset += segmentLength;
  }
  return null;
}

async function createSipsThumbnailBuffer(sourceBuffer, extension, maxEdge) {
  if (process.platform !== "darwin") return null;
  const temporaryDirectory = await fsp.mkdtemp(path.join(app.getPath("temp"), "morrow-creation-thumb-"));
  const safeExtension = IMAGE_EXTENSIONS.has(String(extension).toLowerCase()) ? String(extension).toLowerCase() : ".jpg";
  const sourcePath = path.join(temporaryDirectory, `source${safeExtension}`);
  const outputPath = path.join(temporaryDirectory, "thumbnail.jpg");
  try {
    await fsp.writeFile(sourcePath, sourceBuffer);
    await execFileAsync("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", String(maxEdge), sourcePath, "--out", outputPath]);
    const converted = await fsp.readFile(outputPath);
    return converted.length > 100 && converted.length < 750_000 ? converted : null;
  } catch {
    return null;
  } finally {
    await fsp.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

async function createThumbnailDataUrl(dataUrl, maxEdge = 360) {
  const match = String(dataUrl || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
  if (!match) return "";
  const sourceBuffer = Buffer.from(match[1], "base64");
  const boundedEdge = Math.max(80, Math.min(720, Number(maxEdge) || 360));
  const extension = imageExtensionFromDataUrl(dataUrl);
  const orientation = jpegExifOrientation(sourceBuffer);
  if ((orientation && orientation !== 1) || extension === ".heic" || extension === ".heif") {
    const converted = await createSipsThumbnailBuffer(sourceBuffer, extension, boundedEdge);
    if (converted) return `data:image/jpeg;base64,${converted.toString("base64")}`;
  }
  const source = nativeImage.createFromBuffer(sourceBuffer);
  if (!source.isEmpty()) {
    const size = source.getSize();
    const resized = size.width >= size.height
      ? source.resize({ width: boundedEdge, quality: "good" })
      : source.resize({ height: boundedEdge, quality: "good" });
    const result = resized.toJPEG(76);
    if (result.length > 100 && result.length < 750_000) return `data:image/jpeg;base64,${result.toString("base64")}`;
  }
  const converted = await createSipsThumbnailBuffer(sourceBuffer, extension, boundedEdge);
  return converted ? `data:image/jpeg;base64,${converted.toString("base64")}` : "";
}

async function imageFileToOriginalDataUrl(filePath) {
  const buffer = await fsp.readFile(filePath);
  return `data:${imageMimeType(filePath)};base64,${buffer.toString("base64")}`;
}

async function imageFileToThumbnailDataUrl(filePath) {
  const source = await imageFileToOriginalDataUrl(filePath);
  return await createThumbnailDataUrl(source, 360) || source;
}

async function choosePostImages(options = {}, parentWindow, baseUrl) {
  const multiple = options.multiple !== false;
  const limit = Math.max(1, Math.min(9, Math.round(Number(options.limit) || 9)));
  const dialogOptions = {
    defaultPath: lastPostImageDirectory || app.getPath("pictures"),
    properties: ["openFile", ...(multiple ? ["multiSelections"] : [])],
    filters: [{ name: "朋友圈图片", extensions: ["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif", "livp", "libp"] }],
    message: multiple ? "选择朋友圈图片，最多 9 张" : "选择朋友圈图片",
  };
  const result = parentWindow && !parentWindow.isDestroyed()
    ? await dialog.showOpenDialog(parentWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled || !result.filePaths.length) return [];
  const filePaths = result.filePaths.filter(isImageFile).slice(0, limit);
  if (filePaths[0]) lastPostImageDirectory = path.dirname(filePaths[0]);
  const imported = await apiRequest(baseUrl, "import-project-images", { method: "POST", body: { filePaths } });
  return imported.images || [];
}

async function showOpenDirectory(parentWindow, options) {
  const result = await showOpenDialog(parentWindow, options);
  return result.canceled ? "" : result.filePaths[0] || "";
}

function showOpenDialog(parentWindow, options) {
  return parentWindow && !parentWindow.isDestroyed()
    ? dialog.showOpenDialog(parentWindow, options)
    : dialog.showOpenDialog(options);
}

function showSaveDialog(parentWindow, options) {
  return parentWindow && !parentWindow.isDestroyed()
    ? dialog.showSaveDialog(parentWindow, options)
    : dialog.showSaveDialog(options);
}

async function revealExistingFile(filePath) {
  const resolved = path.resolve(String(filePath || ""));
  const stats = await fsp.stat(resolved);
  if (!stats.isFile()) throw new Error("文件不存在");
  shell.showItemInFolder(resolved);
  return { filePath: resolved };
}

function captureDataUrl(buffer, mimeType) {
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

function simulatorExportBuffer(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/(?:jpeg|png);base64,([a-zA-Z0-9+/=\s]+)$/);
  if (!match) throw new Error("只允许保存 MORROW 生成的 JPEG 或 PNG 图片");
  return Buffer.from(match[1], "base64");
}

async function saveSimulatorExport(dataUrl, fileName, requireValidLicense) {
  const directory = app.getPath("downloads");
  const name = path.basename(String(fileName || "")).trim();
  if (!name || name === "." || name === "..") throw new Error("导出文件名无效");
  const image = simulatorExportBuffer(dataUrl);
  const extension = path.extname(name);
  const baseName = path.basename(name, extension);
  await requireValidLicense();
  await fsp.mkdir(directory, { recursive: true });
  for (let copyNumber = 1; ; copyNumber += 1) {
    const availableName = copyNumber === 1 ? name : `${baseName} (${copyNumber})${extension}`;
    const filePath = path.join(directory, availableName);
    try {
      await requireValidLicense();
      const handle = await fsp.open(filePath, "wx");
      try {
        await handle.writeFile(image);
      } finally {
        await handle.close();
      }
      return { filePath, name: availableName, directory };
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
  }
}

function boundedCaptureInteger(value, minimum, maximum, label) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new Error(`${label}超出所见即所得捕获范围`);
  }
  return number;
}

async function waitForRendererCaptureFrames(webContents) {
  await webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
    true,
  );
}

async function remeasureCaptureNode(webContents, captureNodeId) {
  const identity = JSON.stringify(String(captureNodeId || ""));
  const findMarkedNode = `(() => {
    const id = ${identity};
    const roots = [document];
    for (let index = 0; index < roots.length; index += 1) {
      const root = roots[index];
      const match = Array.from(root.querySelectorAll?.("[data-morrow-capture-node]") || [])
        .find((candidate) => candidate.getAttribute("data-morrow-capture-node") === id);
      if (match) return match;
      for (const host of root.querySelectorAll?.("*") || []) {
        if (host.shadowRoot && !roots.includes(host.shadowRoot)) roots.push(host.shadowRoot);
      }
    }
    return null;
  })()`;
  if (!captureNodeId) throw new Error("导出失败：页面缩放已自动恢复，但当前预览无法重新定位");
  await webContents.executeJavaScript(`(() => {
    const node = ${findMarkedNode};
    if (!node) return false;
    node.scrollIntoView({ block: "center", inline: "nearest" });
    return true;
  })()`, true);
  await waitForRendererCaptureFrames(webContents);
  const rect = await webContents.executeJavaScript(`(() => {
    const node = ${findMarkedNode};
    if (!node) return null;
    const value = node.getBoundingClientRect();
    return { x: value.left, y: value.top, width: value.width, height: value.height };
  })()`, true);
  if (!rect || !Number.isFinite(Number(rect.width)) || !Number.isFinite(Number(rect.height))) {
    throw new Error("导出失败：页面缩放已自动恢复，但当前预览无法重新定位");
  }
  return rect;
}

async function capturePreviewPixels(parentWindow, payload = {}) {
  if (!parentWindow || parentWindow.isDestroyed()) throw new Error("MORROW 桌面窗口尚未准备好");
  const originalZoomFactor = parentWindow.webContents.getZoomFactor();
  const normalizedZoom = Math.abs(originalZoomFactor - 1) > 0.001;
  let source = payload.rect || {};
  try {
    if (normalizedZoom) {
      // Electron persists per-host zoom (for example after Cmd-minus).  The
      // capture bridge needs a 100% compositor coordinate space, but the
      // user's zoom must be restored after this one capture.  Re-measure the
      // marked live node after the browser has reflowed at 100%; the stale
      // rectangle from the zoomed page is never reused.
      parentWindow.webContents.setZoomFactor(1);
      source = await remeasureCaptureNode(parentWindow.webContents, payload.captureNodeId);
    }
    const sourceX = Number(source.x);
    const sourceY = Number(source.y);
    const sourceWidth = Number(source.width);
    const sourceHeight = Number(source.height);
    const viewport = await parentWindow.webContents.executeJavaScript(`({
      devicePixelRatio: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    })`, true);
    const bounds = parentWindow.getContentBounds();
    const captureBounds = {
      width: Number(viewport?.innerWidth) > 0 ? Number(viewport.innerWidth) : bounds.width,
      height: Number(viewport?.innerHeight) > 0 ? Number(viewport.innerHeight) : bounds.height,
    };
    const x = boundedCaptureInteger(Math.floor(sourceX), 0, Math.max(0, captureBounds.width - 1), "捕获横坐标");
    const y = boundedCaptureInteger(Math.floor(sourceY), 0, Math.max(0, captureBounds.height - 1), "捕获纵坐标");
    const right = boundedCaptureInteger(Math.ceil(sourceX + sourceWidth), x + 1, captureBounds.width, "捕获右边界");
    const bottom = boundedCaptureInteger(Math.ceil(sourceY + sourceHeight), y + 1, captureBounds.height, "捕获下边界");
    const width = right - x;
    const height = bottom - y;
    const targetWidth = boundedCaptureInteger(payload.targetWidth, 1, 4096, "输出宽度");
    const targetHeight = boundedCaptureInteger(payload.targetHeight, 1, 8192, "输出高度");
    const jpegQuality = boundedCaptureInteger(payload.jpegQuality ?? 100, 92, 100, "JPG 质量");
    const devicePixelRatio = Number(viewport?.devicePixelRatio);
    if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) throw new Error("无法读取 MORROW 高清导出比例");

    // capturePage only copies the already-fitted, visually缩小的桌面预览 and then
    // upscales it. CDP captures the same visible PhoneDeviceFrame at the requested
    // density, so the 1290px JPG has never passed through a low-resolution bitmap.
    const debug = parentWindow.webContents.debugger;
    const attachedHere = !debug.isAttached();
    if (attachedHere) debug.attach("1.3");
    let image;
    try {
    const scale = targetWidth / (sourceWidth * devicePixelRatio);
    const overscanCssPixels = Math.max(1, 4 / Math.max(0.001, scale * devicePixelRatio));
    const screenshot = await debug.sendCommand("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      clip: {
        x: sourceX + (Number(viewport?.scrollX) || 0),
        y: sourceY + (Number(viewport?.scrollY) || 0),
        width: Math.min(width, sourceWidth + overscanCssPixels),
        height: Math.min(height, sourceHeight + overscanCssPixels),
        scale,
      },
    });
    image = nativeImage.createFromBuffer(Buffer.from(String(screenshot?.data || ""), "base64"));
    } finally {
      if (attachedHere && debug.isAttached()) debug.detach();
    }
    if (!image || image.isEmpty()) throw new Error("Chromium 没有返回当前预览的高清像素");
    const outputSize = image.getSize();
    if (outputSize.width >= targetWidth && outputSize.height >= targetHeight) {
      image = image.crop({ x: 0, y: 0, width: targetWidth, height: targetHeight });
    }
    const croppedOutputSize = image.getSize();
    if (croppedOutputSize.width !== targetWidth || croppedOutputSize.height !== targetHeight) {
      throw new Error(`高清导出尺寸异常：得到 ${outputSize.width}×${outputSize.height}，应为 ${targetWidth}×${targetHeight}`);
    }
    const png = image.toPNG();
    const jpeg = image.toJPEG(jpegQuality);
    return {
      pngDataUrl: captureDataUrl(png, "image/png"),
      jpegDataUrl: captureDataUrl(jpeg, "image/jpeg"),
      width: croppedOutputSize.width,
      height: croppedOutputSize.height,
    };
  } finally {
    if (normalizedZoom && !parentWindow.isDestroyed()) {
      parentWindow.webContents.setZoomFactor(originalZoomFactor);
      await waitForRendererCaptureFrames(parentWindow.webContents);
    }
  }
}

function registerCreationDesktopBridge({ baseUrl, getMainWindow, creationHost, requireValidLicense, deliveryServices }) {
  let deliveryCoordinator;
  function autoDelivery() {
    if (!deliveryCoordinator) deliveryCoordinator = import("../src/modules/creation-studio/host/auto-delivery.mjs").then(({ createAutoDelivery }) => {
      const drive = require("./baidu-delivery.cjs");
      let lastSent = 0;
      return createAutoDelivery({
        creationHost,
        async assertLicense() {
          if (!(await requireValidLicense())?.valid) throw new Error("授权已失效，请重新授权后再上传");
        },
        downloads: app.getPath("downloads"),
        uploadAndShare: (options) => drive.uploadAndShare({ ...options, parentWindow: getMainWindow() }),
        ...deliveryServices,
        onProgress(progress) {
          const window = getMainWindow();
          if (!window || window.isDestroyed()) return;
          const now = Date.now();
          if (progress.current > 1 && progress.current !== progress.total && now - lastSent < 80) return;
          lastSent = now;
          window.webContents.send("creation:delivery-progress", progress);
        },
      });
    });
    return deliveryCoordinator;
  }
  const mainWindow = getMainWindow?.();
  mainWindow?.once?.("closed", () => { void deliveryCoordinator?.then(coordinator => coordinator.cancelAll()); void creationHost.abortAllCreationDeliveries?.().catch(() => {}); });
  ipcMain.removeHandler("creation:desktop-invoke");
  ipcMain.handle("creation:desktop-invoke", async (event, operation, payload = {}) => {
    const parentWindow = getMainWindow?.();
    if (!parentWindow || parentWindow.isDestroyed() || event.sender !== parentWindow.webContents
      || (event.senderFrame && event.senderFrame !== parentWindow.webContents.mainFrame)) {
      throw new Error("MORROW 桌面请求来源无效");
    }
    const assertLicense = async () => {
      if (typeof requireValidLicense !== "function") {
        const error = new Error("MORROW 授权校验尚未就绪");
        error.code = "MORROW_LICENSE_INVALID";
        error.status = 423;
        error.license = { valid: false, reason: "service", message: error.message };
        throw error;
      }
      const license = await requireValidLicense();
      if (!license?.valid) {
        const error = new Error(license?.message || "MORROW 授权已失效");
        error.code = "MORROW_LICENSE_INVALID";
        error.status = 423;
        error.license = license || { valid: false, reason: "service", message: error.message };
        throw error;
      }
      return license;
    };
    const runOperation = async () => {
    switch (operation) {
      case "saveProject": {
        const paths = await creationHost.getCreationHostPaths();
        const result = await showSaveDialog(parentWindow, {
          defaultPath: path.join(paths.projectLibraryDirectory, path.basename(payload.name || "朋友圈搭建方案.json")),
          filters: [{ name: "朋友圈搭建方案", extensions: ["json"] }],
        });
        if (result.canceled || !result.filePath) return null;
        await assertLicense();
        await fsp.writeFile(result.filePath, JSON.stringify(payload.project, null, 2), "utf8");
        return result.filePath;
      }
      case "openProject": {
        const paths = await creationHost.getCreationHostPaths();
        const result = await showOpenDialog(parentWindow, {
          defaultPath: paths.projectLibraryDirectory,
          properties: ["openFile"],
          filters: [{ name: "朋友圈搭建方案", extensions: ["json"] }],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        await assertLicense();
        const filePath = result.filePaths[0];
        return { path: filePath, project: await creationHost.openCreationProjectFile(filePath) };
      }
      case "saveManagedProject":
        return apiRequest(baseUrl, "save-project", { method: "POST", body: { project: payload.project, baseProject: payload.baseProject || null, filePath: payload.filePath, expectedHash: payload.project?.expectedHash || "" } });
      case "listManagedProjects":
        return apiRequest(baseUrl, "projects");
      case "listProjectCategories":
        return apiRequest(baseUrl, "project-categories");
      case "createProjectCategory":
        { const result = await apiRequest(baseUrl, "project-category-create", { method: "POST", body: { name: payload.name } }); return result.category || result; }
      case "renameProjectCategory":
        { const result = await apiRequest(baseUrl, "project-category-rename", { method: "POST", body: { categoryId: payload.categoryId, name: payload.name } }); return result.category || result; }
      case "deleteProjectCategory":
        return apiRequest(baseUrl, "project-category-delete", { method: "POST", body: { categoryId: payload.categoryId } });
      case "assignProjectCategory":
        return apiRequest(baseUrl, "project-category-assign", { method: "POST", body: { projectId: payload.projectId, categoryId: payload.categoryId || "" } });
      case "reorderManagedProjects":
        return apiRequest(baseUrl, "project-reorder", { method: "POST", body: { projectId: payload.projectId, beforeProjectId: payload.beforeProjectId || "", categoryId: payload.categoryId || "" } });
      case "pinManagedProject":
        return apiRequest(baseUrl, "project-pin", { method: "POST", body: { projectId: payload.projectId, pinned: payload.pinned !== false } });
      case "openManagedProject":
        return apiRequest(baseUrl, "open-project", { method: "POST", body: { projectId: payload.projectId, filePath: payload.filePath } });
      case "duplicateManagedProject":
        return apiRequest(baseUrl, "duplicate-project", { method: "POST", body: { projectId: payload.projectId, filePath: payload.filePath, projectName: payload.projectName } });
      case "copyPostToManagedProject":
        return apiRequest(baseUrl, "copy-post-to-project", { method: "POST", body: {
          sourceProjectId: payload.sourceProjectId,
          sourceFilePath: payload.sourceFilePath,
          postId: payload.postId,
          targetProjectId: payload.targetProjectId,
          targetFilePath: payload.targetFilePath,
        } });
      case "renameManagedProject":
        return apiRequest(baseUrl, "rename-project", { method: "POST", body: { projectId: payload.projectId, filePath: payload.filePath, projectName: payload.projectName } });
      case "deleteManagedProject":
        return apiRequest(baseUrl, "delete-project", { method: "POST", body: { projectId: payload.projectId, filePath: payload.filePath } });
      case "revealManagedProject": {
        const projects = await apiRequest(baseUrl, "projects");
        const item = projects.find((project) => project.projectId === payload.projectId)
          || projects.find((project) => project.filePath === payload.filePath);
        return revealExistingFile(item?.filePath || payload.filePath);
      }
      case "getProjectLibrarySettings": {
        const settings = await apiRequest(baseUrl, "settings");
        return { directory: settings.projectDirectory };
      }
      case "loadSocialLibrary":
        return apiRequest(baseUrl, "social-library");
      case "saveSocialLibrary": {
        const result = await apiRequest(baseUrl, "social-library-save", { method: "POST", body: payload.library });
        return Boolean(result.saved);
      }
      case "importPeopleAvatars": {
        const paths = await creationHost.getCreationHostPaths();
        const result = await showOpenDialog(parentWindow, {
          defaultPath: paths.projectLibraryDirectory,
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "头像图片", extensions: ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "livp", "libp"] }],
          message: "选择要导入人物库的头像图片",
        });
        if (result.canceled || !result.filePaths.length) return null;
        await assertLicense();
        return creationHost.importCreationPeopleAvatarPaths(payload.gender, result.filePaths);
      }
      case "revealPeopleLibrary": {
        const library = await apiRequest(baseUrl, "social-library");
        const error = await shell.openPath(library.directory);
        if (error) throw new Error(error);
        return { directory: library.directory };
      }
      case "openPlannerPostFolder":
        return apiRequest(baseUrl, "planner-post-folder-open", { method: "POST", body: payload.value });
      case "syncPlannerPostFolder":
        return apiRequest(baseUrl, "planner-post-folder-sync", { method: "POST", body: payload.value });
      case "deletePlannerPostFolder":
        return apiRequest(baseUrl, "planner-post-folder-delete", { method: "POST", body: payload.value });
      case "saveImage": {
        const result = await apiRequest(baseUrl, "save-image", { method: "POST", body: { dataUrl: payload.dataUrl, fileName: payload.name, options: payload.options || {} } });
        return result.filePath;
      }
      case "createThumbnail":
        return createThumbnailDataUrl(payload.dataUrl, payload.maxEdge);
      case "pickPostImages":
        return choosePostImages(payload.options, parentWindow, baseUrl);
      case "revealExportedFile":
        return revealExistingFile(payload.filePath);
      case "saveSimulatorExport":
        return saveSimulatorExport(payload.dataUrl, payload.name, assertLicense);
      case "inspectOriginals":
        return creationHost.inspectCreationOriginals(payload);
      case "deliveryCopy":
        return (await autoDelivery()).control(payload);
      case "deliveryBegin":
        return (await autoDelivery()).begin(payload);
      case "deliveryCancelBegin":
        return creationHost.cancelCreationDeliveryBegin(payload.requestId);
      case "deliveryAppend":
        return creationHost.appendCreationDelivery(payload);
      case "deliveryFinish":
        return (await autoDelivery()).finish(payload.sessionId);
      case "deliveryAbort":
        return deliveryCoordinator ? (await deliveryCoordinator).abort(payload.sessionId) : creationHost.abortCreationDelivery(payload.sessionId);
      case "capturePreviewPixels": {
        const result = await capturePreviewPixels(parentWindow, payload);
        await assertLicense();
        return result;
      }
      case "listChatArchives":
        return apiRequest(baseUrl, "chat-archives");
      case "getChatArchiveSettings":
        return apiRequest(baseUrl, "chat-archive-settings");
      case "saveChatArchive":
        return apiRequest(baseUrl, "chat-archive-save", { method: "POST", body: { record: payload.record, filePath: payload.filePath } });
      case "openChatArchive":
        return apiRequest(baseUrl, "chat-archive-open", { method: "POST", body: { chatId: payload.chatId, filePath: payload.filePath } });
      case "revealChatArchive": {
        const records = await apiRequest(baseUrl, "chat-archives");
        const item = records.find((record) => record.chatId === payload.chatId)
          || records.find((record) => record.filePath === payload.filePath);
        const directory = item?.directory || path.dirname(payload.filePath || "");
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
        return { filePath: item?.filePath || payload.filePath, directory };
      }
      case "deleteChatArchive": {
        const paths = await creationHost.getCreationHostPaths();
        const records = await apiRequest(baseUrl, "chat-archives");
        const item = records.find((record) => record.chatId === payload.chatId)
          || records.find((record) => record.filePath === payload.filePath);
        if (!item?.filePath) throw new Error("Chat archive not found");
        const root = path.resolve(paths.chatArchiveDirectory);
        const filePath = path.resolve(item.filePath);
        if (!filePath.startsWith(`${root}${path.sep}`)) throw new Error("聊天记录不在 MORROW 创作目录内");
        const directory = path.dirname(filePath);
        await assertLicense();
        if (path.resolve(directory) === root) await shell.trashItem(filePath);
        else await shell.trashItem(directory);
        return { chatId: item.chatId, filePath, directory, deleted: true };
      }
      case "getSystemStatus":
        return apiRequest(baseUrl, "system-status");
      default:
        throw new Error(`Unsupported creation desktop operation: ${operation}`);
    }
    };
    try {
      if (operation !== "deliveryAbort") await assertLicense();
      return await runOperation();
    } catch (error) {
      if (error.code === "MORROW_LICENSE_INVALID" || error.status === 423) {
        return { __morrowLicenseError: true, error: error.message || "MORROW 授权已失效", license: error.license || { valid: false, reason: "service" } };
      }
      throw error;
    }
  });
}

module.exports = { registerCreationDesktopBridge };
