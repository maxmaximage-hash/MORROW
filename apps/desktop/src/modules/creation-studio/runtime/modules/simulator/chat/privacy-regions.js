export function mergeChatPrivacyRegions({
  manualRegions = [],
  smartRegions = [],
} = {}) {
  return [...manualRegions, ...smartRegions]
    .filter((region) => region?.rect)
    .map((region) => ({
      ...region,
      rect: { ...region.rect },
    }));
}
