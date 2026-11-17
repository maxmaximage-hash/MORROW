import React from "react";
import { createRoot } from "react-dom/client";
import { MorrowApp } from "./morrow/MorrowApp.jsx";
import "./modules/shared/moments-preview/phone-top.css";
import "./styles.css";
import "./planner/planner.css";
import "./modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/privacy-editor.css";
import "./modules/creation-studio/runtime/modules/shared/vendor/gravity-text-annotation/1.0.0-rc.1/text-annotation.css";
import "./modules/creation-studio/runtime/modules/shared/vendor/gravity-font-manager/1.2.0-rc.1/font-picker.css";
import "./modules/creation-studio/runtime/modules/shared/text-annotation/styles.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <MorrowApp />
  </React.StrictMode>,
);
