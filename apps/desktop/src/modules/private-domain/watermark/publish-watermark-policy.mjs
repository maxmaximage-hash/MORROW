// This policy is intentionally dependency-free so the publish boundary can be
// tested outside the browser and outside the watermark-editor UI runtime.
// `previewEnabled` is the user's single on/off switch in the workbench.
export function shouldApplyPublishWatermark({ previewEnabled, watermark } = {}) {
  if (previewEnabled !== true || watermark?.enabled === false || watermark?.opacity === 0) return false;
  if (watermark?.type === "image") return Boolean(String(watermark.imagePath || "").trim());
  return Boolean(String(watermark?.text || "").trim());
}
