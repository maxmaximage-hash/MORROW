export const ASSET_TRASH_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export function assetTrashPurgeAt(deletedAt = new Date().toISOString()) {
  const deletedTime = Date.parse(deletedAt);
  const baseTime = Number.isFinite(deletedTime) ? deletedTime : Date.now();
  return new Date(baseTime + ASSET_TRASH_RETENTION_DAYS * DAY_MS).toISOString();
}

export function isAssetTrashExpired(asset, now = Date.now()) {
  if (!asset?.deletedAt) return false;
  const purgeTime = Date.parse(asset.purgeAt || assetTrashPurgeAt(asset.deletedAt));
  return Number.isFinite(purgeTime) && purgeTime <= Number(now);
}

export function daysUntilAssetPurge(asset, now = Date.now()) {
  if (!asset?.deletedAt) return ASSET_TRASH_RETENTION_DAYS;
  const purgeTime = Date.parse(asset.purgeAt || assetTrashPurgeAt(asset.deletedAt));
  if (!Number.isFinite(purgeTime)) return ASSET_TRASH_RETENTION_DAYS;
  return Math.max(0, Math.ceil((purgeTime - Number(now)) / DAY_MS));
}

export function purgeExpiredAssetRecords(assets = [], now = Date.now()) {
  const purgedIds = new Set();
  const retainedAssets = [];
  for (const asset of assets) {
    if (isAssetTrashExpired(asset, now)) purgedIds.add(asset.id);
    else retainedAssets.push(asset);
  }
  return { retainedAssets, purgedIds };
}
