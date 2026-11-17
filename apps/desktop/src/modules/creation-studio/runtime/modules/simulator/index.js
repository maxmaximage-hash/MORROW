import { defineModule } from "../../platform/modules";

export const simulatorContentModule = defineModule({ id: "simulator.content-builder", name: "朋友圈内容", scope: "application", appId: "simulator" });
export const simulatorProjectModule = defineModule({ id: "simulator.project-management", name: "项目管理", scope: "application", appId: "simulator" });
export const simulatorSocialModule = defineModule({ id: "simulator.social-interaction", name: "社交互动", scope: "application", appId: "simulator" });
export const simulatorExportModule = defineModule({ id: "simulator.export", name: "导出中心", scope: "application", appId: "simulator" });
export { simulatorChatModule } from "./chat/index.jsx";
