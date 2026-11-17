import { defineModule } from "../../platform/modules";

export const publishManagerModule = defineModule({ id: "private-domain.publish-manager", name: "连续发布时间轴", scope: "application", appId: "planner" });
export const contentLibraryModule = defineModule({ id: "private-domain.content-library", name: "朋友圈内容库", scope: "application", appId: "planner" });
