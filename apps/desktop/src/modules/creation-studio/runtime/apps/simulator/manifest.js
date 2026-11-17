import { defineAppManifest } from "../../platform/modules";
import { accountProfileModule } from "../../modules/shared/account-profile/index.jsx";
import { assetFolderModule } from "../../modules/shared/asset-folder";
import { createEditorVariant, momentsEditorModule } from "../../modules/shared/moments-editor";
import { createPreviewVariant, momentsPreviewModule } from "../../modules/shared/moments-preview/index.jsx";
import { peopleLibraryModule } from "../../modules/shared/people-library/index.jsx";
import { privacyEditorModule } from "../../modules/shared/privacy-editor/index.jsx";
import { textAnnotationCompatibilityModule } from "../../modules/shared/text-annotation/index.jsx";
import { createWorkspaceLayout, workspaceLayoutModule } from "../../modules/shared/workspace-layout/index.jsx";
import { simulatorChatModule, simulatorContentModule, simulatorExportModule, simulatorProjectModule, simulatorSocialModule } from "../../modules/simulator";

export const simulatorEditorTabs = Object.freeze([
  { id: "content", label: "朋友圈内容", moduleId: simulatorContentModule.id },
  { id: "profile", label: "个人资料", moduleId: accountProfileModule.id },
  { id: "social", label: "社交互动", moduleId: simulatorSocialModule.id },
]);

export const simulatorWorkspaceLayout = createWorkspaceLayout({
  modules: [
    { id: "editor", label: "朋友圈编辑模块", moduleId: simulatorContentModule.id, width: "var(--simulator-editor-column)" },
    { id: "publish", label: "发布页预览模块", moduleId: simulatorExportModule.id, width: "var(--simulator-publish-column)" },
    { id: "timeline", label: "个人主页与详情预览模块", moduleId: momentsPreviewModule.id, width: "var(--simulator-timeline-column)" },
  ],
  defaultOrder: ["editor", "publish", "timeline"],
  storageKey: "simulator-panel-order-v1",
});

export const simulatorAppManifest = defineAppManifest({
  id: "simulator",
  name: "GRAVITYGLOBAL MOMENT STUDIO",
  role: "consumer",
  modules: [workspaceLayoutModule, momentsPreviewModule, momentsEditorModule, accountProfileModule, assetFolderModule, peopleLibraryModule, privacyEditorModule, textAnnotationCompatibilityModule, simulatorContentModule, simulatorProjectModule, simulatorSocialModule, simulatorExportModule, simulatorChatModule],
  adapters: {
    preview: createPreviewVariant({ id: "simulator", capabilities: { export: true, social: true, timelineSeries: true }, tokens: { statusSource: "system" } }),
    editor: createEditorVariant({ id: "simulator", capabilities: { visibility: true, timelineSeries: true }, slots: { primaryAction: "publish" } }),
  },
  navigation: simulatorEditorTabs,
  workspaceLayout: simulatorWorkspaceLayout,
});
