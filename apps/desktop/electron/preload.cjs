const { contextBridge, ipcRenderer, webUtils } = require("electron");

const invokeDesktop = async (channel, ...args) => {
  const requestStartedAt = performance.timeOrigin + performance.now();
  const result = await ipcRenderer.invoke(channel, ...args);
  if (result?.__morrowLicenseError === true) {
    const license = result.license || { valid: false, reason: "service", message: result.error || "MORROW 授权已失效" };
    window.dispatchEvent(new CustomEvent("morrow:license-invalid", { detail: { license, requestStartedAt } }));
    const error = new Error(result.error || license.message || "MORROW 授权已失效");
    error.code = "MORROW_LICENSE_INVALID";
    error.status = 423;
    error.license = license;
    throw error;
  }
  return result;
};
const invokeCreation = (operation, payload) => invokeDesktop("creation:desktop-invoke", operation, payload);

contextBridge.exposeInMainWorld("morrowDesktop", {
  platform: process.platform,
  isDesktop: true,
  shareIphone: (token) => invokeDesktop("morrow:share-iphone", token),
  showMediaContextMenu: (source) => invokeDesktop("morrow:show-media-context-menu", source),
  onBeforeClose: (callback) => {
    const listener = () => void callback();
    ipcRenderer.on("morrow:before-close", listener);
    return () => ipcRenderer.removeListener("morrow:before-close", listener);
  },
  finishCloseSave: (ok, error = "") => ipcRenderer.send("morrow:close-save-result", { ok: Boolean(ok), error: String(error || "") }),
});

contextBridge.exposeInMainWorld("desktop", {
  saveProject: (project, name) => invokeCreation("saveProject", { project, name }),
  openProject: () => invokeCreation("openProject"),
  saveManagedProject: (project, filePath, baseProject = null) => invokeCreation("saveManagedProject", { project, filePath, baseProject }),
  listManagedProjects: () => invokeCreation("listManagedProjects"),
  listProjectCategories: () => invokeCreation("listProjectCategories"),
  createProjectCategory: (name) => invokeCreation("createProjectCategory", { name }),
  renameProjectCategory: (categoryId, name) => invokeCreation("renameProjectCategory", { categoryId, name }),
  deleteProjectCategory: (categoryId) => invokeCreation("deleteProjectCategory", { categoryId }),
  assignProjectCategory: (projectId, categoryId) => invokeCreation("assignProjectCategory", { projectId, categoryId }),
  reorderManagedProjects: (projectId, beforeProjectId, categoryId) => invokeCreation("reorderManagedProjects", { projectId, beforeProjectId, categoryId }),
  pinManagedProject: (projectId, pinned = true) => invokeCreation("pinManagedProject", { projectId, pinned }),
  openManagedProject: (projectId, filePath) => invokeCreation("openManagedProject", { projectId, filePath }),
  duplicateManagedProject: (projectId, filePath, projectName) => invokeCreation("duplicateManagedProject", { projectId, filePath, projectName }),
  copyPostToManagedProject: (sourceProjectId, sourceFilePath, postId, targetProjectId, targetFilePath) => invokeCreation("copyPostToManagedProject", { sourceProjectId, sourceFilePath, postId, targetProjectId, targetFilePath }),
  renameManagedProject: (projectId, filePath, projectName) => invokeCreation("renameManagedProject", { projectId, filePath, projectName }),
  deleteManagedProject: (projectId, filePath) => invokeCreation("deleteManagedProject", { projectId, filePath }),
  revealManagedProject: (projectId, filePath) => invokeCreation("revealManagedProject", { projectId, filePath }),
  getProjectLibrarySettings: () => invokeCreation("getProjectLibrarySettings"),
  loadSocialLibrary: () => invokeCreation("loadSocialLibrary"),
  saveSocialLibrary: (library) => invokeCreation("saveSocialLibrary", { library }),
  importPeopleAvatars: (gender) => invokeCreation("importPeopleAvatars", { gender }),
  revealPeopleLibrary: () => invokeCreation("revealPeopleLibrary"),
  openPlannerPostFolder: (value) => invokeCreation("openPlannerPostFolder", { value }),
  syncPlannerPostFolder: (value) => invokeCreation("syncPlannerPostFolder", { value }),
  deletePlannerPostFolder: (value) => invokeCreation("deletePlannerPostFolder", { value }),
  saveImage: (dataUrl, name, options) => invokeCreation("saveImage", { dataUrl, name, options }),
  createThumbnail: (dataUrl, maxEdge) => invokeCreation("createThumbnail", { dataUrl, maxEdge }),
  pickPostImages: (options) => invokeCreation("pickPostImages", { options }),
  revealExportedFile: (filePath) => invokeCreation("revealExportedFile", { filePath }),
  saveSimulatorExport: (dataUrl, name) => invokeCreation("saveSimulatorExport", { dataUrl, name }),
  getFilePath: (file) => { try { return webUtils.getPathForFile(file); } catch { return ""; } },
  inspectOriginals: (payload) => invokeCreation("inspectOriginals", payload),
  deliveryCopy: (payload) => invokeCreation("deliveryCopy", payload),
  onDeliveryProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("creation:delivery-progress", listener);
    return () => ipcRenderer.removeListener("creation:delivery-progress", listener);
  },
  deliveryBegin: (payload) => invokeCreation("deliveryBegin", payload),
  deliveryCancelBegin: (payload) => invokeCreation("deliveryCancelBegin", payload),
  deliveryAppend: (payload) => invokeCreation("deliveryAppend", payload),
  deliveryFinish: (payload) => invokeCreation("deliveryFinish", payload),
  deliveryAbort: (payload) => invokeCreation("deliveryAbort", payload),
  capturePreviewPixels: (options) => invokeCreation("capturePreviewPixels", options),
  listChatArchives: () => invokeCreation("listChatArchives"),
  getChatArchiveSettings: () => invokeCreation("getChatArchiveSettings"),
  saveChatArchive: (record, filePath) => invokeCreation("saveChatArchive", { record, filePath }),
  openChatArchive: (chatId, filePath) => invokeCreation("openChatArchive", { chatId, filePath }),
  revealChatArchive: (chatId, filePath) => invokeCreation("revealChatArchive", { chatId, filePath }),
  deleteChatArchive: (chatId, filePath) => invokeCreation("deleteChatArchive", { chatId, filePath }),
  getSystemStatus: () => invokeCreation("getSystemStatus"),
});
