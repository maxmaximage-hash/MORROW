import { defineModule } from "../../../platform/modules";

export const assetFolderModule = defineModule({
  id: "shared.asset-folder",
  name: "素材文件夹",
  scope: "shared",
  description: "统一管理单条内容的文案、图片与真实文件夹关联。",
});

export function createAssetFolderDescriptor({ postId, date, folderName, directory = "", text = "", images = [], metadata = {} }) {
  const normalizedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? String(date) : "未排期";
  return {
    postId,
    date: normalizedDate,
    yearFolderName: normalizedDate.slice(0, 4) || "未排期",
    monthFolderName: normalizedDate.slice(5, 7) || "未排期",
    dateFolderName: normalizedDate,
    folderName,
    directory,
    text,
    images,
    metadata,
  };
}
