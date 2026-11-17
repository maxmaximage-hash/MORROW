import React, { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { PlannerDemo } from "/src/planner/PlannerDemo.jsx";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/styles.css";
import "/src/planner/planner.css";

const legacyImage = (index) => {
  const color = `hsl(${index * 40} 72% 52%)`;
  const padding = "x".repeat(1024 * 1024);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="${color}"/><!--${padding}--></svg>`)}`;
};
const legacyMedia = (index) => ({ id: `drag-media-${index}`, src: legacyImage(index) });

window.__momentsDragInitialImages = Array.from({ length: 9 }, (_, index) => legacyMedia(index));
window.__momentsDragSnapshots = [];
window.__momentsDragOrder = [];

const initialData = {
  posts: [{
    id: "drag-performance-post",
    date: "2026-08-25",
    slot: "afternoon",
    contentType: "share",
    order: 0,
    text: "朋友圈九图拖动性能回归",
    location: "",
    visibility: "公开",
    status: "pending",
    images: window.__momentsDragInitialImages,
    tags: [],
    draftRevision: 0,
    scheduleClearedAt: "2026-08-25T00:00:00.000Z",
  }],
  assets: [],
  tags: [],
  templates: [],
  publishEvents: [],
  selectedId: "drag-performance-post",
  selectedDate: "2026-08-25",
  managerMonth: "2026-08",
  planningEndDate: "2026-08-25",
};

function Fixture() {
  const capture = useCallback((next) => {
    window.__momentsDragSnapshots.push(next);
    const post = next.posts?.find((item) => item.id === "drag-performance-post");
    const asset = next.assets?.find((item) => item.id === post?.assetId);
    if (asset?.images) window.__momentsDragOrder = asset.images.map((image) => image?.id || "");
  }, []);
  return <PlannerDemo
    page="workbench"
    profile={{ nickname: "MAX", avatar: "", cover: "", signature: "" }}
    theme="light"
    watermark={{ previewEnabled: false, presets: [] }}
    initialData={initialData}
    onDataChange={capture}
    onPageChange={() => {}}
  />;
}

createRoot(document.getElementById("root")).render(<Fixture />);
