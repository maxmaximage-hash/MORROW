import React, { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { PlannerDemo } from "/src/planner/PlannerDemo.jsx";
import "/src/modules/shared/moments-preview/phone-top.css";
import "/src/styles.css";
import "/src/planner/planner.css";

const image = "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#8759c7"/></svg>');
window.__manualScheduleSnapshots = [];

const initialData = {
  assets: [{
    id: "manual-ad",
    contentType: "ad",
    adStatus: "active",
    text: "固定时间广告",
    images: [image],
    tags: [],
    copyVariants: [
      { id: "copy-a", label: "版本 A", text: "版本 A" },
      { id: "copy-b", label: "版本 B", text: "版本 B" },
    ],
  }],
  posts: [{
    id: "existing-collision",
    assetId: "manual-ad",
    date: "2026-08-28",
    slot: "afternoon",
    order: 0,
    status: "pending",
    scheduleSnapshot: { date: "2026-08-28", slot: "afternoon", order: 0, status: "pending" },
  }],
  tags: [], templates: [], publishEvents: [],
  selectedId: "existing-collision", selectedDate: "2026-08-28", managerMonth: "2026-08", planningEndDate: "2026-08-28",
};

function Fixture() {
  const recordSnapshot = useCallback((snapshot) => {
    window.__manualScheduleSnapshots.push(structuredClone(snapshot));
  }, []);
  return <PlannerDemo
    page="library"
    initialData={initialData}
    profile={{ nickname: "MAX", avatar: "", cover: "", signature: "" }}
    theme="light"
    watermark={{ previewEnabled: false, presets: [] }}
    onDataChange={recordSnapshot}
    onPageChange={() => {}}
  />;
}

createRoot(document.getElementById("root")).render(<Fixture />);
