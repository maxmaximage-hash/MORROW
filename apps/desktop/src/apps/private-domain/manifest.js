import { defineAppManifest } from "../../platform/modules";
import { contentLibraryModule, publishManagerModule } from "../../modules/private-domain";
import { accountProfileModule } from "../../modules/shared/account-profile/index.jsx";
import { assetFolderModule } from "../../modules/shared/asset-folder";
import { createEditorVariant, momentsEditorModule } from "../../modules/shared/moments-editor";
import { createPreviewVariant, momentsPreviewModule } from "../../modules/shared/moments-preview/index.jsx";
import { createWorkspaceLayout, workspaceLayoutModule } from "../../modules/shared/workspace-layout/index.jsx";
import { watermarkModule } from "../../modules/private-domain/watermark/index.jsx";
import { licenseModule } from "../../modules/private-domain/license/index.jsx";
import { morrowLocalHostModule } from "../../host";
import { creationStudioModule } from "../../modules/creation-studio/index.jsx";

export const privateDomainWorkspaceLayout = createWorkspaceLayout({
  modules: [
    { id: "manager", label: "发布时间轴", moduleId: publishManagerModule.id, width: "var(--planner-manager-column)" },
    { id: "preview", label: "预览页", moduleId: momentsPreviewModule.id, width: "var(--planner-preview-column)" },
    { id: "editor", label: "朋友圈编辑页", moduleId: momentsEditorModule.id, width: "var(--planner-editor-column)" },
  ],
  defaultOrder: ["manager", "preview", "editor"],
  storageKey: "private-domain-panel-order-v2",
});

export const privateDomainAppManifest = defineAppManifest({
  id: "planner",
  name: "MORROW",
  product: {
    chineseName: "朋友圈内容工作系统",
    pages: [
      { id: "home", label: "工作流入口" },
      { id: "create", label: "创作中心" },
      { id: "workbench", label: "发布工作台" },
      { id: "library", label: "朋友圈内容库" },
    ],
  },
  role: "consumer",
  modules: [workspaceLayoutModule, momentsPreviewModule, momentsEditorModule, accountProfileModule, assetFolderModule, publishManagerModule, contentLibraryModule, creationStudioModule, watermarkModule, licenseModule, morrowLocalHostModule],
  adapters: {
    preview: createPreviewVariant({
      id: "private-domain",
      capabilities: { export: false, scheduleSync: true, timelineSeries: false },
      tokens: { statusSource: "system", timelineItemClass: "planner-timeline-item" },
    }),
    editor: createEditorVariant({ id: "private-domain", capabilities: { visibility: true, contentType: true, publishSlot: true, assetFolder: true, publishStatus: true }, slots: { primaryAction: "submit" } }),
  },
  workspaceLayout: privateDomainWorkspaceLayout,
});
