import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import editorStyles from "../../shared/vendor/gravity-watermark-editor/1.1.2/editor.css?raw";
import uiThemeStyles from "./ui-theme.css?raw";
import watermarkSchemaSource from "../../shared/vendor/gravity-watermark-editor/1.1.2/schema.js?raw";
import watermarkPresetsSource from "../../shared/vendor/gravity-watermark-editor/1.1.2/presets.js?raw";
import watermarkBrowserSource from "../../shared/vendor/gravity-watermark-editor/1.1.2/browser.js?raw";
import quickExportBrowserSource from "../../shared/vendor/gravity-quick-export/1.0.1/browser.js?raw";
import fontMetadataSource from "../../shared/vendor/gravity-font-manager/1.1.2/metadata.js?raw";
import fontClassificationSource from "../../shared/vendor/gravity-font-manager/1.1.2/classification.js?raw";
import fontClassifierSource from "../../shared/vendor/gravity-font-manager/1.1.2/classifier.js?raw";
import fontBrowserSource from "../../shared/vendor/gravity-font-manager/1.1.2/browser.js?raw";
import {
  activeWatermarkPreset,
  hasWatermarkContent,
  normalizeWatermarkState,
  publishWatermarkPreset,
  watermarkExportOptions,
  watermarkHostConfig,
  watermarkSchema,
  watermarkStateFromHostConfig,
} from "./state.js";

export const watermarkModule = Object.freeze({
  id: "private-domain.watermark",
  name: "发布水印",
  scope: "private-domain",
  description: "通过 Gravity Watermark Editor 1.1.2 统一生成预览与真实发布素材。",
});

const FALLBACK_FONTS = [
  "PingFang SC",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "Helvetica Neue",
  "Helvetica",
  "Arial",
  "Hiragino Sans GB",
  "Songti SC",
  "Kaiti SC",
  "STSong",
  "STHeiti",
  "STFangsong",
  "Times New Roman",
  "Georgia",
];

const previewPayloadCache = new Map();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function applyObject(target, source) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, clone(source));
}

function basename(value) {
  return String(value || "").split(/[\\/]/).pop() || "";
}

function fileUrl(value) {
  const source = String(value || "");
  if (!source || /^(blob:|data:|https?:|file:|\/)/.test(source)) return source;
  return `file://${encodeURI(source).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
}

function appendClassicSource(frameWindow, source, label) {
  frameWindow.eval(`${source}\n//# sourceURL=morrow-shared/${label}`);
}

function askPresetName(frameDocument, title, defaultValue = "") {
  return new Promise((resolve) => {
    const overlay = frameDocument.createElement("div");
    overlay.className = "preset-dialog-backdrop";
    const dialog = frameDocument.createElement("div");
    dialog.className = "preset-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const heading = frameDocument.createElement("h3");
    heading.textContent = title;
    const input = frameDocument.createElement("input");
    input.value = defaultValue;
    input.placeholder = "输入预设名称";
    const actions = frameDocument.createElement("div");
    actions.className = "preset-dialog-actions";
    const cancel = frameDocument.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    const confirm = frameDocument.createElement("button");
    confirm.type = "button";
    confirm.className = "primary compact";
    confirm.textContent = "确定";
    actions.append(cancel, confirm);
    dialog.append(heading, input, actions);
    overlay.append(dialog);
    frameDocument.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.addEventListener("click", () => close(""));
    confirm.addEventListener("click", () => close(input.value.trim()));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close("");
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") close(input.value.trim());
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close("");
      }
    });
    input.focus();
    input.select();
  });
}

function showNotice(frameDocument, message, type = "info") {
  const toast = frameDocument.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  frameDocument.body.append(toast);
  frameDocument.defaultView.setTimeout(() => toast.classList.add("show"), 10);
  frameDocument.defaultView.setTimeout(() => toast.remove(), 2400);
}

function savedWatermarkForHost(frameWindow, settings) {
  const preset = frameWindow.watermarkPresetsApi.findPreset(frameWindow.config.watermarkPresets, settings?.presetId);
  return preset
    ? { ...clone(preset.watermark), presetId: preset.id }
    : { ...clone(frameWindow.BUILTIN_WATERMARK), presetId: "" };
}

function restoreWatermarkFromSavedPreset(frameWindow, settings) {
  if (!settings) return false;
  applyObject(settings, savedWatermarkForHost(frameWindow, settings));
  frameWindow.GravityWatermarkEditor?.prepare(settings);
  return true;
}

async function loadFontCatalog() {
  const response = await fetch("/api/morrow/fonts", { cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "无法读取 Mac 系统字体");
  return Array.isArray(result.fonts) ? result.fonts : [];
}

function fallbackPreviewImage() {
  return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1200' height='800'%3E%3Crect width='1200' height='800' fill='%238b8177'/%3E%3Ccircle cx='870' cy='210' r='170' fill='%23d6b28d'/%3E%3Cpath d='M0 690L340 330L560 555L770 390L1200 800H0Z' fill='%2345534a'/%3E%3C/svg%3E";
}

function fitEditorPreview(frameWindow, dimensions) {
  const preview = frameWindow.document.getElementById("localPreview");
  const stage = preview?.querySelector(".preview-stage");
  const card = preview?.closest(".preview-card");
  if (!preview || !stage || !card) return;
  const ratio = Math.max(0.1, Number(dimensions?.width || 1200) / Math.max(1, Number(dimensions?.height || 800)));
  const maxWidth = Math.max(260, card.clientWidth - 36);
  const maxHeight = Math.min(520, Math.max(300, frameWindow.innerHeight - 150));
  let width = maxWidth;
  let height = width / ratio;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * ratio;
  }
  preview.style.setProperty("width", `${Math.round(width)}px`, "important");
  preview.style.setProperty("height", `${Math.round(height)}px`, "important");
  preview.style.setProperty("min-height", "0", "important");
  stage.style.width = `${Math.round(width)}px`;
  stage.style.height = `${Math.round(height)}px`;
}

async function initializeSharedEditor(frame, state, previewImages, onCommit, onClose) {
  const frameWindow = frame.contentWindow;
  const frameDocument = frame.contentDocument;
  if (!frameWindow || !frameDocument) return;
  const fontCatalog = await loadFontCatalog();
  const previewList = previewImages.length ? previewImages : [fallbackPreviewImage()];
  const config = watermarkHostConfig(state);
  const fallbackCatalog = FALLBACK_FONTS.map((family) => ({
    family,
    faces: [{ label: "常规体", fullName: family, postscriptName: family, fontPath: "", weight: 400, style: "normal" }],
  }));

  frameDocument.open();
  frameDocument.write(`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${editorStyles}
    html,body{min-height:100%;height:auto;background:#f5f5f4}
    body{overflow:auto}
    main.morrow-watermark-embedded{min-height:100%;padding:20px}
    .morrow-watermark-embedded>.grid{align-items:start}
    .morrow-watermark-embedded .preview-card{position:sticky;top:0}
    .morrow-watermark-embedded .preview-stage{overflow:hidden}
    ${uiThemeStyles}
  </style></head><body><main class="morrow-watermark-embedded">
    <div class="grid">
      <section class="card preview-card">
        <div class="preview-toolbar">
          <button id="morrowPreviewPrevious" type="button" aria-label="上一张">‹</button>
          <span id="localPreviewLabel">预览 1/${previewList.length}</span>
          <button id="morrowPreviewNext" type="button" aria-label="下一张">›</button>
        </div>
        <div id="localPreview" class="preview">
          <div class="preview-stage">
            <div class="preview-photo"></div>
            <div class="preview-watermark is-hidden"></div>
          </div>
        </div>
        <div id="localQuickExport"></div>
      </section>
      <section class="card form-card">
        <h2>水印编辑</h2>
        <div id="localWatermarkForm" class="watermark-form"></div>
      </section>
    </div>
  </main></body></html>`);
  frameDocument.close();
  frameDocument.documentElement.dataset.uiTheme = document.documentElement.dataset.uiTheme || "light";

  frameWindow.config = config;
  frameWindow.FALLBACK_FONTS = FALLBACK_FONTS.slice();
  frameWindow.FALLBACK_FONT_CATALOG = fallbackCatalog;
  frameWindow.runtimeFontCatalog = fontCatalog;
  frameWindow.MAX_FONT_CATALOG = fontCatalog;
  frameWindow.availableFontCatalog = fallbackCatalog;
  frameWindow.availableFonts = FALLBACK_FONTS.slice();
  frameWindow.availableFontGroups = [{ id: "latin-sans", label: "英文字体", fonts: FALLBACK_FONTS.slice() }];
  frameWindow.fontCatalogReady = false;
  frameWindow.childProcess = null;
  frameWindow.$ = (id) => frameDocument.getElementById(id);
  frameWindow.value = (id) => frameDocument.getElementById(id)?.value || "";
  frameWindow.path = { basename };
  frameWindow.fileUrl = fileUrl;
  frameWindow.notify = (message, type) => showNotice(frameDocument, message, type);
  frameWindow.askPresetName = (title, defaultValue) => askPresetName(frameDocument, title, defaultValue);
  frameWindow.renderWatermarkPreviewPayload = null;
  frameWindow.renderWatermarkVectorPreviewPayload = null;
  frameWindow.previewState = {
    local: { items: [], index: 0 },
    online: { items: [], index: 0 },
  };
  frameWindow.previewRenderJobs = {
    local: { version: 0, frame: null, settleTimer: null, running: false, pending: null, lastPayload: null, lastSettings: null },
    online: { version: 0, frame: null, settleTimer: null, running: false, pending: null, lastPayload: null, lastSettings: null },
  };
  frameWindow.eagle = {
    dialog: {
      async showOpenDialog() {
        const response = await fetch("/api/morrow/watermark-image-pick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "图片选择失败");
        return { canceled: result.canceled !== false, filePaths: result.image ? [result.image] : [] };
      },
    },
  };

  appendClassicSource(frameWindow, fontMetadataSource, "font-manager/metadata.js");
  appendClassicSource(frameWindow, fontClassificationSource, "font-manager/classification.js");
  appendClassicSource(frameWindow, fontClassifierSource, "font-manager/classifier.js");
  appendClassicSource(frameWindow, watermarkSchemaSource, "watermark-editor/schema.js");
  appendClassicSource(frameWindow, watermarkPresetsSource, "watermark-editor/presets.js");
  appendClassicSource(frameWindow, quickExportBrowserSource, "quick-export/browser.js");

  frameWindow.watermarkSchema = frameWindow.GravityWatermarkSchema;
  frameWindow.watermarkPresetsApi = frameWindow.GravityWatermarkPresets;
  frameWindow.BUILTIN_WATERMARK = frameWindow.GravityWatermarkSchema.emptyWatermark();
  frameWindow.save = () => {
    frameWindow.config.localExport.watermark = savedWatermarkForHost(frameWindow, frameWindow.config.localExport.watermark);
    frameWindow.config.online.watermark = clone(frameWindow.config.localExport.watermark);
    onCommit(watermarkStateFromHostConfig(frameWindow.config, state.previewEnabled));
  };
  frameWindow.restoreWatermarkFromSavedPreset = (settings) => restoreWatermarkFromSavedPreset(frameWindow, settings);

  appendClassicSource(frameWindow, fontBrowserSource, "font-manager/browser.js");
  frameWindow.runtimeWatermarkSettings = (settings) => {
    const runtime = clone(settings || {});
    const face = frameWindow.GravityFontManager?.resolveFace(runtime);
    if (face) frameWindow.GravityFontManager.applyFace(runtime, face);
    return runtime;
  };
  appendClassicSource(frameWindow, watermarkBrowserSource, "watermark-editor/browser.js");

  let previewIndex = 0;
  const updatePreviewImage = () => {
    const source = previewList[previewIndex] || fallbackPreviewImage();
    const item = { filePath: source, width: 1200, height: 800 };
    frameWindow.previewState.local.items = [item];
    frameWindow.previewState.local.index = 0;
    frameDocument.querySelector(".preview-photo").style.backgroundImage = `url("${source.replace(/"/g, "%22")}")`;
    frameDocument.getElementById("localPreviewLabel").textContent = `预览 ${previewIndex + 1}/${previewList.length}`;
    const image = new frameWindow.Image();
    image.onload = () => {
      item.width = image.naturalWidth || 1200;
      item.height = image.naturalHeight || 800;
      fitEditorPreview(frameWindow, item);
      frameWindow.GravityWatermarkEditor.updatePreview("localPreview", frameWindow.config.localExport.watermark);
    };
    image.onerror = () => {
      fitEditorPreview(frameWindow, item);
      frameWindow.GravityWatermarkEditor.updatePreview("localPreview", frameWindow.config.localExport.watermark);
    };
    image.src = source;
  };
  frameDocument.getElementById("morrowPreviewPrevious").addEventListener("click", () => {
    previewIndex = (previewIndex - 1 + previewList.length) % previewList.length;
    updatePreviewImage();
  });
  frameDocument.getElementById("morrowPreviewNext").addEventListener("click", () => {
    previewIndex = (previewIndex + 1) % previewList.length;
    updatePreviewImage();
  });
  frameDocument.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !frameDocument.querySelector(".preset-dialog-backdrop")) {
      event.preventDefault();
      onClose();
    }
  });

  await frameWindow.GravityFontManager.refresh();
  frameWindow.GravityWatermarkEditor.mount(
    "localWatermarkForm",
    frameWindow.config.localExport.watermark,
    "localPreview",
  );
  const quickExportController = frameWindow.GravityQuickExport.mount("localQuickExport", {
    state: frameWindow.config.localExport,
    chooseDirectory: async () => {
      const response = await fetch("/api/morrow/creation/choose-one-time-export-directory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentDirectory: frameWindow.config.localExport.directory || "" }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "无法选择导出文件夹");
      return result?.directory || "";
    },
    onStateChange: () => frameWindow.save(),
    notify: frameWindow.notify,
    exportItems: async ({ state: exportState, onProgress }) => {
      const results = [];
      for (let index = 0; index < previewList.length; index += 1) {
        const response = await fetch("/api/morrow/watermark-export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            images: [previewList[index]],
            indexOffset: index,
            directory: exportState.directory,
            watermark: savedWatermarkForHost(frameWindow, frameWindow.config.localExport.watermark),
            exportOptions: exportState,
          }),
        });
        const result = await response.json().catch(() => ({}));
        const item = Array.isArray(result.results) ? result.results[0] : null;
        if (!response.ok || !item) throw new Error(result.error || "图片导出失败");
        results.push(item);
        await onProgress({
          current: index + 1,
          total: previewList.length,
          item: { name: item.fileName || `图片 ${index + 1}` },
        });
      }
      return results;
    },
  });
  quickExportController.setItemCount(previewList.length);
  updatePreviewImage();
}

export function WatermarkSettingsDialog({ value, onChange, onClose, previewImages = [] }) {
  const frameRef = useRef(null);
  const initialStateRef = useRef(normalizeWatermarkState(value));
  const onChangeRef = useRef(onChange);
  const onCloseRef = useRef(onClose);
  const previewImagesRef = useRef(previewImages.slice(0, 9));
  const [error, setError] = useState("");
  onChangeRef.current = onChange;
  onCloseRef.current = onClose;

  useEffect(() => {
    let cancelled = false;
    const frame = frameRef.current;
    if (!frame) return undefined;
    const syncUiTheme = () => {
      if (frame.contentDocument?.documentElement) {
        frame.contentDocument.documentElement.dataset.uiTheme = document.documentElement.dataset.uiTheme || "light";
      }
    };
    const themeObserver = new MutationObserver(syncUiTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-ui-theme"] });
    const initialize = () => {
      initializeSharedEditor(
        frame,
        initialStateRef.current,
        previewImagesRef.current,
        (next) => { if (!cancelled) onChangeRef.current(next); },
        () => { if (!cancelled) onCloseRef.current(); },
      ).catch((nextError) => {
        if (!cancelled) setError(nextError.message || "共享水印编辑器加载失败");
      });
    };
    frame.addEventListener("load", initialize, { once: true });
    frame.srcdoc = "<!doctype html><html><body></body></html>";
    const handleEscape = (event) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", handleEscape);
    return () => {
      cancelled = true;
      themeObserver.disconnect();
      frame.removeEventListener("load", initialize);
      window.removeEventListener("keydown", handleEscape);
    };
  }, []);

  return (
    <div className="morrow-watermark-host-backdrop" onClick={() => onCloseRef.current()}>
      <section className="morrow-watermark-host-dialog" role="dialog" aria-modal="true" aria-label="水印设置" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="morrow-watermark-host-close" aria-label="关闭水印设置" onClick={() => onCloseRef.current()}>×</button>
        {error ? <div className="morrow-watermark-host-error">{error}</div> : <iframe ref={frameRef} title="Gravity Watermark Editor 1.1.2" />}
      </section>
    </div>
  );
}

async function requestPreviewPayload(settings, width, height) {
  const key = JSON.stringify([watermarkSchema.canonicalWatermark(settings), width, height]);
  if (!previewPayloadCache.has(key)) {
    const promise = fetch("/api/watermark-preview-layout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings, width, height }),
    }).then(async (response) => {
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "水印预览渲染失败");
      return result;
    }).catch((error) => {
      previewPayloadCache.delete(key);
      throw error;
    });
    previewPayloadCache.set(key, promise);
  }
  return previewPayloadCache.get(key);
}

export function WatermarkPreviewImage({
  src,
  alt = "",
  settings,
  className = "",
  loading,
  decoding,
  style,
  fit = "cover",
}) {
  const wrapperRef = useRef(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [payload, setPayload] = useState(null);
  const canonical = useMemo(() => watermarkSchema.canonicalWatermark(settings || {}), [settings]);
  const settingsKey = useMemo(() => JSON.stringify(canonical), [canonical]);

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return undefined;
    const update = () => setBox({ width: wrapper.clientWidth, height: wrapper.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!natural.width || !natural.height || !hasWatermarkContent(canonical)) {
      setPayload(null);
      return undefined;
    }
    let active = true;
    const width = Math.max(1, Math.min(2560, natural.width));
    const height = Math.max(1, Math.round(width * natural.height / natural.width));
    requestPreviewPayload(canonical, width, height)
      .then((result) => { if (active) setPayload(result); })
      .catch(() => { if (active) setPayload(null); });
    return () => { active = false; };
  }, [natural.width, natural.height, settingsKey]);

  const fitted = useMemo(() => {
    if (!box.width || !box.height || !natural.width || !natural.height) return null;
    const scale = fit === "contain"
      ? Math.min(box.width / natural.width, box.height / natural.height)
      : Math.max(box.width / natural.width, box.height / natural.height);
    const width = natural.width * scale;
    const height = natural.height * scale;
    return {
      left: (box.width - width) / 2,
      top: (box.height - height) / 2,
      width,
      height,
    };
  }, [box, natural, fit]);

  return (
    <span ref={wrapperRef} className={`morrow-watermarked-image ${className}`.trim()} style={{ ...style, "--morrow-image-fit": fit }}>
      <img
        src={src}
        alt={alt}
        loading={loading}
        decoding={decoding}
        onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
      />
      {payload && fitted && <span className="morrow-shared-watermark-layer" style={fitted} aria-hidden="true">
        {payload.placements.map((placement, index) => {
          const asset = payload.assets[placement.asset];
          if (!asset) return null;
          return <img
            key={`${placement.asset}-${index}`}
            src={asset.dataUrl}
            alt=""
            draggable="false"
            style={{
              left: `${placement.left / payload.width * 100}%`,
              top: `${placement.top / payload.height * 100}%`,
              width: `${asset.width / payload.width * 100}%`,
              height: `${asset.height / payload.height * 100}%`,
            }}
          />;
        })}
      </span>}
    </span>
  );
}

export { activeWatermarkPreset, normalizeWatermarkState, publishWatermarkPreset, watermarkExportOptions };
