import { buildMomentsExportItems } from "./moments-export-order.js";

// The first five folders are a fixed hand-off template. Profile pictures
// belong in the fourth folder, the fifth folder is reserved for customer
// supplied person originals, and post groups start at folder six.
export const MOMENTS_DELIVERY_FOLDERS = ["1-发布排版", "2-人像精修汇总", "3-环境图汇总", "4-头像背景图", "5-人物原图"];

export function momentsDeliveryFolderOptions(plan = {}) {
  return [
    { folder: MOMENTS_DELIVERY_FOLDERS[0], kind: "previews", title: "发布排版", detail: `${Array.isArray(plan.previews) ? plan.previews.length : 0} 张预览图 + 主页长图` },
    { folder: MOMENTS_DELIVERY_FOLDERS[1], kind: "placeholder", title: "人像精修汇总", detail: "空文件夹模板" },
    { folder: MOMENTS_DELIVERY_FOLDERS[2], kind: "placeholder", title: "环境图汇总", detail: "空文件夹模板" },
    { folder: MOMENTS_DELIVERY_FOLDERS[3], kind: "profile", title: "头像背景图", detail: `${Array.isArray(plan.profileAssets) ? plan.profileAssets.length : 0} 张原图` },
    { folder: MOMENTS_DELIVERY_FOLDERS[4], kind: "placeholder", title: "人物原图", detail: "空文件夹模板" },
    ...(Array.isArray(plan.groups) ? plan.groups.map((group) => ({
      folder: group.directory,
      kind: "group",
      groupIndex: group.index,
      title: group.name,
      detail: `${group.images.length} 张原图 + 对应预览图`,
    })) : []),
  ];
}

export function normalizeMomentsDeliverySelection(plan = {}, selectedFolders) {
  const options = momentsDeliveryFolderOptions(plan);
  const allFolders = options.map((option) => option.folder);
  const requested = Array.isArray(selectedFolders) && selectedFolders.length
    ? new Set(selectedFolders.map((folder) => String(folder || "").trim()))
    : new Set(allFolders);
  const folders = allFolders.filter((folder) => requested.has(folder));
  return {
    folders,
    publishFolder: folders.includes(MOMENTS_DELIVERY_FOLDERS[0]),
    profileFolder: folders.includes(MOMENTS_DELIVERY_FOLDERS[3]),
    groupDirectories: folders.filter((folder) => options.find((option) => option.folder === folder)?.kind === "group"),
  };
}

function profileAssetReference(profile, key) {
  const originalField = `${key}OriginalAsset`;
  const assetField = `${key}Asset`;
  const reference = profile?.[originalField] || profile?.[assetField];
  const hash = String(reference?.hash || "").trim();
  const assetId = String(reference?.assetId || "").trim();
  if (!/^[a-f0-9]{64}$/.test(hash) || assetId !== `sha256:${hash}`) return null;
  // The same still preview can refer to different Live containers. Preserve
  // the explicit original chosen for this profile slot through delivery.
  return { assetId, hash, ...(reference.original ? { original: reference.original } : {}) };
}

export function chineseGroupNumber(value) {
  const number = Math.trunc(Number(value));
  if (number < 1 || number > 9999) throw new Error("交付组数必须在 1 至 9999 之间");
  const digits = "零一二三四五六七八九";
  let result = "";
  let zero = false;
  for (const [unit, label] of [[1000, "千"], [100, "百"], [10, "十"], [1, ""]]) {
    const digit = Math.floor(number / unit) % 10;
    if (digit) {
      if (zero) result += "零";
      result += `${digits[digit]}${label}`;
      zero = false;
    } else if (result) zero = true;
  }
  return result.replace(/^一十/, "十");
}

function exportFilePart(value, fallback) {
  return (String(value || "").trim() || fallback)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 50);
}

export function buildMomentsDeliveryPlan(project = {}) {
  const items = buildMomentsExportItems(project.posts || []).sort((left, right) => left.mainIndex - right.mainIndex || (left.subIndex || 0) - (right.subIndex || 0));
  const groups = [];
  const previews = [];
  const usedPreviewNames = new Set();
  for (const item of items) {
    const name = `第${chineseGroupNumber(item.mainIndex)}组`;
    let group = groups.find((entry) => entry.index === item.mainIndex);
    if (!group) {
      group = { index: item.mainIndex, name, directory: `${item.mainIndex + 5}-${name}`, images: [] };
      groups.push(group);
    }
    for (const [imageIndex, image] of (item.post.images || []).entries()) {
      group.images.push({ image, postId: item.post.id, imageIndex, sequence: group.images.length + 1 });
    }
    const copyName = item.subIndex ? `${item.subIndex}-单图排版无配文` : exportFilePart(item.post.text, "无配文");
    const baseName = `${item.mainIndex}-${name}-${copyName}`;
    let previewName = `${baseName}.jpg`;
    for (let suffix = 2; usedPreviewNames.has(previewName); suffix += 1) previewName = `${baseName}-${suffix}.jpg`;
    usedPreviewNames.add(previewName);
    previews.push({ ...item, name: previewName });
  }
  const profileAssets = [
    ["avatar", "头像"],
    ["cover", "背景图"],
  ].map(([key, name]) => {
    const asset = profileAssetReference(project.profile, key);
    return asset ? { key, name, asset, profileAsset: true } : null;
  }).filter(Boolean);
  return { groups, profileAssets, previews, timelineName: "0-朋友圈主页完整长图.jpg" };
}
