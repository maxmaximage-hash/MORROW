import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { defineModule } from "../../platform/modules.js";
import { App as CreationRuntimeApp } from "./runtime/App.jsx";
import phoneTopStyles from "../shared/moments-preview/phone-top.css?inline";
import momentsPreviewStyles from "../shared/moments-preview/styles.css?inline";
import baseStyles from "./runtime/styles.css?inline";
import chatStyles from "./runtime/modules/simulator/chat/chat.css?inline";
import workspaceStyles from "./runtime/modules/shared/workspace-layout/workspace-layout.css?inline";
import fontPickerStyles from "./runtime/modules/shared/vendor/gravity-font-manager/1.2.0-rc.1/font-picker.css?inline";
import privacyStyles from "./runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/privacy-editor.css?inline";
import textAnnotationHostStyles from "./runtime/modules/shared/text-annotation/styles.css?inline";
import textAnnotationStyles from "./runtime/modules/shared/vendor/gravity-text-annotation/1.0.0-rc.1/text-annotation.css?inline";
import peopleLibraryStyles from "./runtime/modules/shared/vendor/gravity-people-library/1.0.0/people-library.css?inline";
import momentsEditorStyles from "../shared/moments-workspace/editor.css?inline";
import originalStatusStyles from "../shared/moments-workspace/original-status.css?inline";
import uiThemeStyles from "./ui-theme.css?inline";

const creationStyles = [
  baseStyles.replaceAll(":root", ":host"),
  phoneTopStyles,
  momentsPreviewStyles,
  workspaceStyles,
  textAnnotationHostStyles,
  chatStyles,
  fontPickerStyles,
  privacyStyles,
  textAnnotationStyles,
  peopleLibraryStyles,
  uiThemeStyles,
  momentsEditorStyles,
  originalStatusStyles,
].join("\n");

export const creationStudioModule = defineModule({
  id: "morrow.creation-studio",
  name: "创作中心",
  scope: "application",
  appId: "planner",
  description: "朋友圈与聊天创作工具，以及生成图片进入 MORROW 根资产编辑器的交接能力。",
});

export function CreationStudio({ onCreateAsset, canonicalAsset, onCanonicalChange, entryWorkspace, lockWorkspace = false, uiTheme = "light" }) {
  const hostRef = useRef(null);
  const onCreateAssetRef = useRef(onCreateAsset);
  const [mountNode, setMountNode] = useState(null);

  useEffect(() => {
    onCreateAssetRef.current = onCreateAsset;
  }, [onCreateAsset]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const shadowRoot = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadowRoot.replaceChildren();

    const style = document.createElement("style");
    style.textContent = `
      :host { width: 100%; height: 100%; min-height: 0; display: block; color: #1d1d1b; background: #ecebe7; }
      .creation-shadow-mount { width: 100%; height: 100%; min-height: 0; }
      .creation-shadow-mount > .app-shell { height: 100%; }
      .header-actions .morrow-import-action { border-color: #181817; color: #fff; background: #181817; font-weight: 700; }
      .header-actions .morrow-import-action:hover { border-color: #181817; background: #30302d; }
      ${creationStyles}
    `;
    const mount = document.createElement("div");
    mount.className = "creation-shadow-mount";
    shadowRoot.append(style, mount);

    setMountNode(mount);
    return () => {
      shadowRoot.replaceChildren();
    };
  }, []);

  return (
    <div className="morrow-creation-runtime" data-ui-theme={uiTheme === "dark" ? "dark" : "light"} ref={hostRef}>
      {mountNode && createPortal(
        <CreationRuntimeApp
          embedded
          onCreateAsset={(request) => onCreateAssetRef.current?.(request)}
          canonicalAsset={canonicalAsset}
          onCanonicalChange={onCanonicalChange}
          entryWorkspace={entryWorkspace}
          lockWorkspace={lockWorkspace}
        />,
        mountNode,
      )}
    </div>
  );
}
