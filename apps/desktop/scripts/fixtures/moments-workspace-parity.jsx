import React, { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { PlannerDemo } from "/src/planner/PlannerDemo.jsx";
import { CreationStudio } from "/src/modules/creation-studio/index.jsx";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/modules/shared/moments-preview/styles.css";
import "/src/styles.css";
import "/src/planner/planner.css";
import "/src/morrow/ui-theme.css";
import "/src/planner/ui-theme.css";

// Entire Host and picker live in this page's memory. No real Library or disk
// bridge is exposed to these production components.
const clone = (value) => structuredClone(value);
const params = new URLSearchParams(location.search);
const entry = params.get("entry") || "planner";
const locked = params.get("locked") === "1";
const image = (id, width, height, color) => {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = color; context.fillRect(0, 0, width, height);
  context.fillStyle = "#ffffff"; context.fillRect(0, 0, width, 5); context.fillRect(0, height - 5, width, 5);
  context.fillStyle = "#292929"; context.font = "bold 32px Arial"; context.fillText(id, 20, 50);
  const src = canvas.toDataURL("image/png");
  return { id, mediaId: id, mediaType: "image", src, thumbSrc: src, name: `${id}.png` };
};
const media = [image("A", 360, 480, "#d79b59"), image("B", 480, 360, "#61a5b1"), image("C", 360, 360, "#a4b974"), image("R", 360, 480, "#b875a4")];
const content = { text: "", images: media.slice(0, 2), location: "", visibility: "公开", contentType: "share", tags: [] };
const initialData = {
  assets: [{ id: "parity-asset", ...clone(content), ...(locked ? { lockedAt: "2026-08-27T15:00:00+08:00" } : {}) }],
  posts: [{ id: "parity-post", assetId: "parity-asset", date: "2026-08-27", slot: "afternoon", status: locked ? "published" : "pending", draftVisible: true, draftRevision: 1,
    ...(locked ? { scheduleSnapshot: { ...clone(content), date: "2026-08-27", slot: "afternoon", status: "published", publishedAt: "2026-08-27T15:00:00+08:00" } } : {}) }],
  tags: [], templates: [], publishEvents: [], selectedId: "parity-post", selectedDate: "2026-08-27", managerMonth: "2026-08", planningEndDate: "2026-08-27",
};
window.__parity = { entry, locked, media, pickerQueue: [], pickerCalls: [], requests: [], unexpected: [], saves: [], latestPlanner: clone(initialData), latestProject: null };
const state = window.__parity;
const pick = (options) => { state.pickerCalls.push(clone(options)); return clone(state.pickerQueue.shift() || []); };
const saveProject = (project) => {
  const saved = clone(project);
  delete saved.expectedHash;
  state.latestProject = saved;
  state.saves.push({ kind: "project", value: clone(saved) });
  return { project: saved, filePath: "/fixture/parity-project.json", saveGuard: { expectedHash: "fixture-hash" } };
};
window.desktop = { pickPostImages: async (options) => pick(options), saveManagedProject: async (project) => saveProject(project) };
window.alert = (message) => { throw new Error(`Unexpected alert: ${message}`); };
window.confirm = () => true;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, options = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith("/api/")) return originalFetch(input, options);
  const body = options.body ? JSON.parse(options.body) : {};
  state.requests.push({ url, body: clone(body) });
  if (url === "/api/system-status") return json({ battery: 80, wifiConnected: true, signalBars: 4 });
  if (url === "/api/morrow/images-pick") return json({ images: pick(body) });
  if (url === "/api/morrow/moments-media-import") return json({ media: body.media.map((item) => typeof item === "string" ? item : ({ ...item, id: crypto.randomUUID() })) });
  if (url === "/api/morrow/creation/thumbnail") return json({ dataUrl: body.dataUrl });
  if (url === "/api/morrow/creation/save-project") return json(saveProject(body.project));
  if (url === "/api/morrow/creation/settings") return json({ projectDirectory: "/fixture/projects" });
  if (url === "/api/morrow/creation/projects") return json([]);
  if (url === "/api/morrow/creation/project-categories") return json({ categories: [] });
  if (/fonts/.test(url)) return json({ fonts: [] });
  state.unexpected.push(url);
  return json({ error: `Unmocked fixture request ${url}` }, 500);
};
state.current = () => entry === "planner"
  ? clone(state.latestPlanner.assets.find((item) => item.id === "parity-asset"))
  : clone(state.latestProject?.posts?.[0] || {});
function Fixture() {
  const onDataChange = useCallback((snapshot) => { state.latestPlanner = clone(snapshot); state.saves.push({ kind: "planner", value: clone(snapshot) }); }, []);
  return entry === "planner" ? <PlannerDemo page="workbench" initialData={initialData} profile={{ nickname: "QA", avatar: "", cover: "", signature: "" }} theme="light" watermark={{ previewEnabled: false, presets: [] }} onDataChange={onDataChange} onCommitDataChange={async (snapshot) => { onDataChange(snapshot); return true; }} onFlushDataChange={async () => true} syncStatus="saved" />
    : <CreationStudio entryWorkspace="moments" lockWorkspace uiTheme="light" />;
}
createRoot(document.getElementById("root")).render(<Fixture />);
