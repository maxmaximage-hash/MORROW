import React from "react";
import { createRoot } from "react-dom/client";
import { MomentsContentEditor } from "/src/modules/shared/moments-workspace/editor.jsx";
import "/src/styles.css";
import "/src/morrow/ui-theme.css";

// The production shared editor, with a published/read-only value. A callback
// counter makes accidental write attempts observable without touching a project.
window.captionReadOnlyChanges = 0;
createRoot(document.getElementById("root")).render(
  <main style={{ width: 640, maxWidth: "100%", margin: "40px auto" }}>
    <MomentsContentEditor readOnly value={{ text: "已发布的原文 🧩", images: [] }} onChange={() => { window.captionReadOnlyChanges += 1; }} />
  </main>,
);
