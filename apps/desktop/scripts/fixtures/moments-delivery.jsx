import React from "react";
import { createRoot } from "react-dom/client";
import { CreationStudio } from "/src/modules/creation-studio/index.jsx";
import "/src/styles.css";
import "/src/morrow/ui-theme.css";

// This fixture supplies only the application shell. Data, source imports,
// persistence, capture and delivery use production Host / preload / IPC code.
document.documentElement.style.cssText = "height:100%;margin:0";
document.body.style.cssText = "height:100%;margin:0;overflow:hidden";
document.getElementById("root").style.cssText = "height:100%;width:100%";
createRoot(document.getElementById("root")).render(<CreationStudio entryWorkspace="moments" lockWorkspace uiTheme="dark" />);
