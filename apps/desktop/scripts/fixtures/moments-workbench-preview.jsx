import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { PlannerDemo } from "/src/planner/PlannerDemo.jsx";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/styles.css";
import "/src/planner/planner.css";

const image = (color) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="${color}"/></svg>`)}`;

const initialData = {
  posts: [{
    id: "workbench-preview-post",
    date: "2026-08-12",
    slot: "afternoon",
    contentType: "share",
    order: 0,
    text: "发布工作台共享预览",
    location: "杭州",
    visibility: "公开",
    status: "pending",
    images: [image("#d92121"), image("#215bd9")],
    tags: [],
    draftRevision: 0,
    scheduleClearedAt: "2026-08-12T00:00:00.000Z",
  }],
  assets: [],
  tags: [],
  templates: [],
  publishEvents: [],
  selectedId: "workbench-preview-post",
  selectedDate: "2026-08-12",
  managerMonth: "2026-08",
  planningEndDate: "2026-08-12",
};

window.__plannerSnapshots = [];

async function runSecondTileReplacement() {
  const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const tiles = Array.from(document.querySelectorAll('[data-moments-preview-core="publish"] .publish-sortable-image'));
  const before = tiles.map((node) => node.querySelector("img")?.dataset.morrowFullSrc || node.querySelector("img")?.src || "");
  const replacement = new File([
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#10a95b"/></svg>',
  ], "workbench-replacement.svg", { type: "image/svg+xml" });
  const transfer = new DataTransfer();
  transfer.items.add(replacement);
  tiles[1].dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  tiles[1].dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await wait(50);
  const targetStates = Array.from(document.querySelectorAll('[data-moments-preview-core="publish"] .publish-sortable-image')).map((node) => ({
    target: node.classList.contains("is-external-drop-target"),
    outline: getComputedStyle(node).outlineColor,
  }));
  tiles[1].dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await wait(25);
    const current = Array.from(document.querySelectorAll('[data-moments-preview-core="publish"] .publish-sortable-image')).map((node) => node.querySelector("img")?.dataset.morrowFullSrc || node.querySelector("img")?.src || "");
    if (current[1] !== before[1]) break;
  }
  const after = Array.from(document.querySelectorAll('[data-moments-preview-core="publish"] .publish-sortable-image')).map((node) => node.querySelector("img")?.dataset.morrowFullSrc || node.querySelector("img")?.src || "");
  const editor = Array.from(document.querySelectorAll(".planner-sortable-image img")).map((node) => node.src);
  const latest = window.__plannerSnapshots.at(-1);
  return {
    coreCount: document.querySelectorAll('[data-moments-preview-core="publish"]').length,
    targetStates,
    firstPreserved: after[0] === before[0],
    secondReplaced: after[1] !== before[1] && after[1].startsWith("data:image/svg+xml"),
    editorSecondMatches: editor[1] === after[1],
    persistedSecondMatches: latest?.posts?.[0]?.images?.[1] === after[1],
    persistedFirstPreserved: latest?.posts?.[0]?.images?.[0] === before[0],
    exportInputMatches: latest?.posts?.[0]?.images?.[1] === after[1],
    snapshotCount: window.__plannerSnapshots.length,
  };
}

function Fixture() {
  const [result, setResult] = useState(null);
  const [sessionData, setSessionData] = useState(initialData);
  const [sessionKey, setSessionKey] = useState(0);
  const captureData = useCallback((next) => {
    window.__plannerSnapshots.push(next);
  }, []);
  return <>
    <div style={{ position: "fixed", zIndex: 9999, right: 12, top: 12, display: "grid", gap: 6, padding: 8, border: "1px solid #ccc", background: "white" }}>
      <button type="button" onClick={async () => setResult(await runSecondTileReplacement())}>运行第二格拖入回归</button>
      <button type="button" onClick={() => {
        const saved = window.__plannerSnapshots.at(-1);
        if (!saved) return;
        setSessionData(saved);
        setSessionKey((current) => current + 1);
      }}>重新打开保存快照</button>
      <output data-testid="workbench-drop-result">{result ? JSON.stringify(result) : "等待运行"}</output>
    </div>
    <PlannerDemo
      page="workbench"
      profile={{ nickname: "MAX", avatar: "", cover: "", signature: "" }}
      theme="light"
      watermark={{ previewEnabled: false, presets: [] }}
      key={sessionKey}
      initialData={sessionData}
      onDataChange={captureData}
      onPageChange={() => {}}
    />
  </>;
}

window.__momentsWorkbenchPreviewRoot ||= createRoot(document.getElementById("root"));
window.__momentsWorkbenchPreviewRoot.render(<Fixture />);
