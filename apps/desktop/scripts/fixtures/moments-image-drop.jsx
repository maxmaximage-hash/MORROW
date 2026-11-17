import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "/src/modules/creation-studio/runtime/App.jsx";
import "/src/modules/creation-studio/runtime/styles.css";
import "/src/modules/creation-studio/runtime/modules/simulator/chat/chat.css";
import "/src/modules/creation-studio/runtime/modules/shared/workspace-layout/workspace-layout.css";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-people-library/1.0.0/people-library.css";

window.__morrowCreationRequests = [];

window.__momentsImageDropRoot ||= createRoot(document.getElementById("root"));
window.__momentsImageDropRoot.render(
  <App
    embedded
    onCreateAsset={async (request) => {
      window.__morrowCreationRequests.push(request);
    }}
  />,
);
