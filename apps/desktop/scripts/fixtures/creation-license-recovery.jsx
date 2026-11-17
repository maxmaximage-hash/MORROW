import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "/src/modules/creation-studio/runtime/App.jsx";
import "/src/modules/creation-studio/runtime/styles.css";

window.__creationSaveMode = "denied";
window.__creationAttempts = [];
window.__creationDurable = null;
window.__creationRevision = 0;
window.__creationHeldRelease = null;
window.desktop = {
  saveManagedProject: async (payload, filePath) => {
    const attempt = { payload: structuredClone(payload), filePath };
    window.__creationAttempts.push(attempt);
    if (window.__creationSaveMode === "denied") throw new Error("MORROW 授权已到期（隔离测试）");
    if (window.__creationSaveMode === "conflict") throw new Error("PROJECT_REVISION_CONFLICT（隔离测试）");
    if (window.__creationSaveMode === "hold") await new Promise((resolve) => { window.__creationHeldRelease = resolve; });
    if ((payload.expectedHash || "") !== (window.__creationRevision ? `hash-${window.__creationRevision}` : "")) throw new Error("expectedHash 未跟随最新快照");
    const { expectedHash, ...project } = structuredClone(payload);
    window.__creationDurable = project;
    window.__creationRevision += 1;
    return { project, filePath: "/isolated/MORROW/creation-project.json", saveGuard: { expectedHash: `hash-${window.__creationRevision}` } };
  },
  getSystemStatus: async () => ({ battery: null }),
};
const originalFetch = window.fetch;
window.fetch = (input, options) => {
  const value = typeof input === "string" ? input : input.url;
  if (String(value).startsWith("/api/")) return Promise.resolve(new Response(JSON.stringify({ fonts: [], people: [], records: [], presets: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  return originalFetch(input, options);
};
window.__flushCreation = async () => {
  const detail = { promises: [] };
  window.dispatchEvent(new CustomEvent("morrow:flush-creation", { detail }));
  return { registered: detail.promises.length, results: await Promise.all(detail.promises) };
};
createRoot(document.getElementById("root")).render(<App embedded entryWorkspace="moments" lockWorkspace />);
