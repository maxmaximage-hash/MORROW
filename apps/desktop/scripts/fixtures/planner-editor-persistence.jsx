import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PlannerDemo } from "/src/planner/PlannerDemo.jsx";
import { normalizeMediaAnnotationMap, stableMediaIdentity } from "/src/modules/shared/media-annotation/index.mjs";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/styles.css";
import "/src/planner/planner.css";

const clone = (value) => structuredClone(value);
const image = (index) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="hsl(${index * 37} 72% 48%)"/></svg>`)}`;
const nineImages = Array.from({ length: 9 }, (_, index) => image(index + 10));
const patternedImage = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><defs><pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><rect width="12" height="12" fill="#e52948"/><rect width="6" height="6" fill="#1acddd"/><rect x="6" y="6" width="6" height="6" fill="#f7ee15"/></pattern></defs><rect width="240" height="240" fill="url(#p)"/></svg>')}`;
const publishedImages = [patternedImage, image(1)];
const publishedAnnotations = normalizeMediaAnnotationMap({ byMediaId: {
  [stableMediaIdentity(patternedImage)]: {
    width: 240, height: 240,
    privacy: { enabled: true, effect: "pixelate", intensity: 24, regions: [{ id: "visible-mask", x: .1, y: .1, width: .7, height: .45 }] },
    textVisible: true,
    text: [{ id: "unchanged-text", text: "KEEP TEXT", x: 20, y: 190, width: .84, fontSize: 24, color: "#ffffff", fontFamily: "Arial", fontWeight: 700 }],
  },
} }, publishedImages, "published-edit-asset");
const fixtureWatermark = {
  previewEnabled: true, settings: { presetId: "fixture-watermark" },
  presets: [{ id: "fixture-watermark", name: "隔离测试水印", watermark: { enabled: true, type: "text", text: "KEEP WATERMARK", opacity: 1 } }],
};

window.__plannerCommitMode = "success";
window.__plannerCommitAttempts = [];
window.__plannerInitialNineImages = clone(nineImages);

const initialData = {
  assets: [{
    id: "published-edit-asset",
    sourcePostId: "published-edit-post",
    contentType: "share",
    text: "发布时正文必须保持",
    images: publishedImages,
    mediaAnnotations: publishedAnnotations,
    location: "",
    visibility: "公开",
    tags: ["原标签"],
    lockedAt: "2026-08-27T15:00:00.000+08:00",
  }, {
    id: "timeline-nine-asset",
    sourcePostId: "timeline-nine-post",
    contentType: "work",
    text: "测试文案",
    images: nineImages,
    location: "杭州",
    visibility: "公开",
    tags: ["海外作品", "九图顺序"],
  }],
  posts: [{
    id: "published-edit-post",
    assetId: "published-edit-asset",
    date: "2026-08-27",
    slot: "afternoon",
    status: "published",
    scheduleSnapshot: {
      date: "2026-08-27",
      slot: "afternoon",
      contentType: "share",
      text: "发布时正文必须保持",
      images: publishedImages,
      mediaAnnotations: publishedAnnotations,
      tags: ["原标签"],
      status: "published",
      publishedAt: "2026-08-27T15:00:00.000+08:00",
    },
  }, {
    id: "timeline-nine-post",
    assetId: "timeline-nine-asset",
    date: "2026-08-27",
    slot: "afternoon",
    order: 1,
    status: "pending",
    draftRevision: 9,
    draftVisible: true,
  }],
  tags: [
    { name: "原标签", type: "share" },
    { name: "广告标签", type: "ad" },
    { name: "案例标签", type: "case" },
    { name: "海外作品", type: "work" },
    { name: "九图顺序", type: "work" },
  ],
  templates: [],
  publishEvents: [],
  selectedId: "published-edit-post",
  selectedDate: "2026-08-27",
  managerMonth: "2026-08",
  planningEndDate: "2026-08-28",
};

function Fixture() {
  const [page, setPage] = useState("library");
  const [syncStatus, setSyncStatus] = useState("saved");
  const [syncError, setSyncError] = useState("");
  const hydratedRef = useRef(false);
  const commitRef = useRef(null);
  const controllerRef = useRef({
    sequence: 0,
    dirty: false,
    conflict: false,
    timer: 0,
    retryTimer: 0,
    queue: Promise.resolve(),
    latest: clone(initialData),
    durable: clone(initialData),
  });

  const commitSnapshot = useCallback((snapshot, sequence) => {
    const controller = controllerRef.current;
    const request = async () => {
      const attempt = { sequence, snapshot: clone(snapshot), mode: window.__plannerCommitMode, at: performance.now() };
      window.__plannerCommitAttempts.push(attempt);
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      if (window.__plannerCommitMode === "conflict") throw new Error("revision 冲突：Library 已被其他入口更新");
      if (window.__plannerCommitMode === "error") throw new Error("隔离 Host 返回 500");
      controller.durable = clone(snapshot);
      window.__plannerDurable = clone(snapshot);
      if (sequence === controller.sequence) {
        controller.dirty = false;
        setSyncStatus("saved");
        setSyncError("");
      }
      return { revision: window.__plannerCommitAttempts.length, state: { planner: clone(snapshot) } };
    };
    const queued = controller.queue.then(request);
    controller.queue = queued.catch(() => {});
    return queued.catch((error) => {
      if (window.__plannerCommitMode === "conflict" || /revision|冲突/i.test(error.message)) {
        controller.conflict = true;
        setSyncStatus("conflict");
        setSyncError(error.message);
        throw error;
      }
      controller.dirty = true;
      setSyncStatus("error");
      setSyncError(error.message);
      window.clearTimeout(controller.retryTimer);
      controller.retryTimer = window.setTimeout(() => {
        controller.retryTimer = 0;
        if (controller.dirty && !controller.conflict) void commitRef.current(controller.latest, controller.sequence).catch(() => {});
      }, 160);
      throw error;
    });
  }, []);
  commitRef.current = commitSnapshot;

  const onDataChange = useCallback((snapshot, { immediate = false } = {}) => {
    const controller = controllerRef.current;
    controller.latest = clone(snapshot);
    window.__plannerLatest = clone(snapshot);
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      window.__plannerDurable = clone(snapshot);
      return;
    }
    controller.sequence += 1;
    controller.dirty = true;
    if (!controller.conflict) setSyncStatus("saving");
    window.clearTimeout(controller.timer);
    window.clearTimeout(controller.retryTimer);
    controller.retryTimer = 0;
    if (controller.conflict) return;
    if (immediate) void commitRef.current(controller.latest, controller.sequence).catch(() => {});
    else controller.timer = window.setTimeout(() => {
      controller.timer = 0;
      void commitRef.current(controller.latest, controller.sequence).catch(() => {});
    }, 400);
  }, []);

  const onCommitDataChange = useCallback(async (snapshot) => {
    const controller = controllerRef.current;
    controller.latest = clone(snapshot);
    controller.sequence += 1;
    controller.dirty = true;
    setSyncStatus("saving");
    return commitRef.current(controller.latest, controller.sequence);
  }, []);

  const flush = useCallback(async () => {
    const controller = controllerRef.current;
    window.clearTimeout(controller.timer);
    window.clearTimeout(controller.retryTimer);
    controller.timer = 0;
    controller.retryTimer = 0;
    await controller.queue;
    if (controller.conflict) return false;
    if (!controller.dirty) return true;
    try {
      await commitRef.current(controller.latest, controller.sequence);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    window.__setPlannerFixturePage = setPage;
    window.__plannerFlush = flush;
    window.__plannerController = controllerRef.current;
    return () => {
      delete window.__setPlannerFixturePage;
      delete window.__plannerFlush;
      delete window.__plannerController;
    };
  }, [flush]);

  return <PlannerDemo
    page={page}
    initialData={initialData}
    profile={{ nickname: "MAX", avatar: "", cover: "", signature: "" }}
    theme="light"
    watermark={fixtureWatermark}
    onDataChange={onDataChange}
    onCommitDataChange={onCommitDataChange}
    onFlushDataChange={flush}
    syncStatus={syncStatus}
    syncError={syncError}
    onPageChange={setPage}
  />;
}

createRoot(document.getElementById("root")).render(<Fixture />);
