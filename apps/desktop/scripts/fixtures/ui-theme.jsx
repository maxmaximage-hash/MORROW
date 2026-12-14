import React from "react";
import { createRoot } from "react-dom/client";
import { toPng } from "html-to-image";
import { MomentsPublishPreview } from "/src/modules/shared/moments-preview/index.jsx";
import { applyUiTheme, readUiTheme } from "/src/morrow/ui-theme.js";
import "./morrow-autosync.jsx";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/privacy-editor.css";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-text-annotation/1.0.0-rc.1/text-annotation.css";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-font-manager/1.2.0-rc.1/font-picker.css";
import "/src/modules/creation-studio/runtime/modules/shared/text-annotation/styles.css";
import "/src/morrow/ui-theme.css";
import "/src/planner/ui-theme.css";

// This fixture inherits the existing in-memory Host. All additional routes remain in memory.
const OriginalDate = window.Date;
const fixedTime = new OriginalDate("2026-08-27T06:30:00.000Z").valueOf();
window.Date = class extends OriginalDate {
  constructor(...values) { super(...(values.length ? values : [fixedTime])); }
  static now() { return fixedTime; }
};
const image = (color) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="${color}"/><circle cx="400" cy="400" r="180" fill="#ffe3a1"/></svg>`)}`;
const images = [image("#2c7898"), image("#a2424e"), image("#39805e")];
window.__morrowHost.state.profile.avatar = "/api/morrow/media/theme-avatar.jpg";
window.__morrowHost.state.profile.cover = "/api/morrow/media/theme-cover.jpg";
const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
const hostFetch = window.fetch;
const networkFetch = globalThis.__uiThemeNetworkFetch;
window.__uiThemeRequests = [];
window.fetch = (input, options = {}) => {
  const url = typeof input === "string" ? input : input.url;
  window.__uiThemeRequests.push({ url, method: options.method || "GET" });
  if (url.startsWith("/api/morrow/media/")) return networkFetch(input, options);
  if (url === "/api/morrow/libraries") return Promise.resolve(json({ libraries: [{ directory: "/fixture/MORROW.library", name: "隔离主题回归库", current: true }], directory: "/fixture/MORROW.library" }));
  if (url === "/api/morrow/creation/projects") return Promise.resolve(json([
    { projectId: "theme-project", name: "主题回归项目", projectName: "主题回归项目", nickname: "测试客户", postCount: 3, categoryId: "product-a", filePath: "/fixture/projects/theme-project.json", updatedAt: "2026-08-27T06:00:00.000Z" },
  ]));
  if (url === "/api/morrow/creation/settings") return Promise.resolve(json({ projectDirectory: "/fixture/projects" }));
  if (url === "/api/morrow/creation/project-categories") return Promise.resolve(json({ categories: [{ id: "product-a", name: "产品 A" }] }));
  if (url.includes("fonts")) return Promise.resolve(json({ fonts: [{ family: "Arial", faces: [{ label: "Regular", fullName: "Arial", postscriptName: "ArialMT", weight: 400, style: "normal" }] }] }));
  if (url.startsWith("/api/morrow/creation/")) return Promise.resolve(json({ people: [], files: [], avatars: [], records: [], presets: [], source: { available: false, reason: "隔离测试" } }));
  if (!url.startsWith("/api/")) return networkFetch(input, options);
  return hostFetch(input, options);
};
applyUiTheme(readUiTheme());

const exportRoot = document.createElement("div");
exportRoot.id = "ui-theme-export-fixtures";
exportRoot.style.cssText = "position:fixed;left:-2400px;top:0;width:800px;display:flex;gap:12px;pointer-events:none";
document.body.append(exportRoot);
const draft = { text: "完整图片与原有预览效果\nUI theme pixel regression", images, location: "杭州", visibility: "公开" };
createRoot(exportRoot).render(<>{["light", "dark"].map((theme) => <div key={theme} data-export-theme={theme}><MomentsPublishPreview draft={draft} theme={theme} interactive={false} status={{ time: "14:30", battery: 80, wifiConnected: true, signalBars: 4 }} /></div>)}</>);

window.__exportThemePreview = async (theme) => {
  const node = document.querySelector(`[data-export-theme="${theme}"] .phone-screen`);
  if (!node) throw new Error("导出 fixture 尚未渲染");
  await document.fonts.ready;
  await Promise.all(Array.from(node.querySelectorAll("img")).map((item) => item.decode()));
  const css = Array.from(node.querySelectorAll("*"), (item) => {
    const style = getComputedStyle(item);
    return [item.tagName, item.className?.baseVal || item.className, style.color, style.backgroundColor, style.borderColor, style.width, style.height, style.fontFamily, style.fontSize];
  });
  const png = await toPng(node, { pixelRatio: 1, cacheBust: false, skipFonts: true });
  return { css, png, width: node.clientWidth, height: node.clientHeight, background: getComputedStyle(node).backgroundColor };
};
