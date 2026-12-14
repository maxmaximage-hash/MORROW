import React from "react";
import { createRoot } from "react-dom/client";
import { MorrowApp } from "/src/morrow/MorrowApp.jsx";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/styles.css";
import "/src/planner/planner.css";

const clone = (value) => structuredClone(value);
const initialPlanner = {
  posts: [{
    id: "inline-canonical-post",
    assetId: "",
    date: "2026-08-27",
    slot: "afternoon",
    contentType: "work",
    text: "测试文案",
    images: ["/api/morrow/media/inline-a.jpg", "/api/morrow/media/inline-b.jpg", "/api/morrow/media/inline-c.jpg"],
    location: "",
    visibility: "公开",
    tags: ["海外作品"],
    status: "pending",
    draftRevision: 4,
    draftVisible: true,
  }],
  assets: [{
    id: "morrow-core-asset",
    sourcePostId: "",
    contentType: "share",
    text: "MorrowApp 自动同步核心",
    images: ["/api/morrow/media/core-a.jpg", "/api/morrow/media/core-b.jpg"],
    location: "杭州",
    visibility: "公开",
    tags: ["核心回归"],
  }],
  tags: [{ name: "核心回归", type: "share" }, { name: "海外作品", type: "work" }],
  templates: [],
  publishEvents: [],
  selectedId: "inline-canonical-post",
  selectedDate: "2026-08-27",
  managerMonth: "2026-08",
  planningEndDate: "2026-08-27",
};
const initialState = {
  profile: { nickname: "MAX", avatar: "", cover: "", signature: "" },
  theme: "light",
  watermark: { previewEnabled: false, presets: [] },
  planner: initialPlanner,
};

window.__morrowHostMode = "success";
window.__morrowSaveAttempts = [];
window.__morrowHost = { revision: 0, state: clone(initialState) };
window.__morrowCloseResults = [];

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

window.fetch = async (input, options = {}) => {
  const url = String(input);
  if (url === "/api/morrow/license-status") return jsonResponse(window.__morrowLicenseResponse || { valid: true, reason: "active", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), adminAvailable: false, deviceCode: "fixture" });
  if (url === "/api/morrow/license-activate") return jsonResponse(window.__morrowActivationResponse || { valid: true, reason: "active", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), adminAvailable: false, deviceCode: "fixture" });
  if (url === "/api/morrow/audit-denied") return jsonResponse({ error: "授权已到期", license: { valid: false, reason: "expired", message: "授权已到期" } }, 423);
  if (url === "/api/morrow/library") { window.__morrowLibraryReads = (window.__morrowLibraryReads || 0) + 1; return jsonResponse({ directory: "/fixture/MORROW.library", sessionId: "fixture-session", revision: window.__morrowHost.revision, state: clone(window.__morrowHost.state) }); }
  if (url === "/api/morrow/library-save") {
    const payload = JSON.parse(options.body || "{}");
    window.__morrowSaveAttempts.push({ payload: clone(payload), mode: window.__morrowHostMode, at: performance.now() });
    await new Promise((resolve) => window.setTimeout(resolve, 25));
    if (window.__morrowHostMode === "error") return jsonResponse({ error: "隔离 Host 500" }, 500);
    if (window.__morrowHostMode === "conflict") return jsonResponse({ error: "这个 Library 已被另一个入口更新，revision 冲突" }, 500);
    if (payload.expectedRevision !== window.__morrowHost.revision) return jsonResponse({ error: "revision 冲突" }, 500);
    if (window.__morrowHostMode === "bad-echo") {
      return jsonResponse({ directory: "/fixture/MORROW.library", sessionId: "fixture-session", revision: window.__morrowHost.revision + 1, state: clone(window.__morrowHost.state) });
    }
    window.__morrowHost.revision += 1;
    window.__morrowHost.state = clone(payload.state);
    // Normal Host replies add persistence metadata and consume these transient
    // planner fields. They must not remount the editor after every save.
    window.__morrowHost.state.savedAt = new Date().toISOString();
    delete window.__morrowHost.state.planner.purgeMediaFiles;
    delete window.__morrowHost.state.planner.smartFolders;
    return jsonResponse({ directory: "/fixture/MORROW.library", sessionId: "fixture-session", revision: window.__morrowHost.revision, state: clone(window.__morrowHost.state) });
  }
  if (url === "/api/system-status") return jsonResponse({ battery: 80, online: true, wifiConnected: true, signalBars: 4 });
  return jsonResponse({});
};

window.morrowDesktop = {
  onBeforeClose(callback) {
    window.__morrowBeforeClose = callback;
    return () => { delete window.__morrowBeforeClose; };
  },
  finishCloseSave(saved, error) {
    window.__morrowCloseResults.push({ saved, error });
  },
};

createRoot(document.getElementById("root")).render(<MorrowApp />);
