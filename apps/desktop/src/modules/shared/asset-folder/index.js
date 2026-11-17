import { defineModule } from "../../../platform/modules";

export const assetFolderModule = defineModule({
  id: "shared.asset-folder",
  name: "发布暂存区",
  scope: "shared",
  description: "将当前内容原子归集到唯一发布文件夹，下一条内容会整体替换上一条。",
});

export function createPublishStagingDescriptor({ postId, date, text = "", images = [], metadata = {} }) {
  const normalizedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? String(date) : "未排期";
  return {
    postId,
    date: normalizedDate,
    text,
    images,
    metadata,
  };
}
