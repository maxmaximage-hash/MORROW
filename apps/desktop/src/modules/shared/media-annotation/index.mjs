export const MEDIA_ANNOTATION_VERSION = "1.0.0";

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max, fallback = min) => Math.max(min, Math.min(max, finite(value, fallback)));
const string = (value, fallback = "") => value == null ? fallback : String(value);

function hashSource(source = "") {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function mediaSource(media) {
  return typeof media === "string" ? media : string(media?.src || media?.url || media?.relativePath);
}

/** Stable identity deliberately ignores array position so recipes survive sorting. */
export function stableMediaIdentity(media, index = 0, assetId = "asset") {
  if (media && typeof media === "object") {
    const persisted = media.id || media.mediaId || media.sha256 || media.hash;
    if (persisted) return string(persisted);
  }
  const source = mediaSource(media);
  if (source) return `media-${hashSource(source)}`;
  return `legacy-${assetId}-${index}`;
}

function normalizeRect(value = {}, index = 0) {
  const x = clamp(value.x, 0, 1, 0);
  const y = clamp(value.y, 0, 1, 0);
  const width = clamp(value.width, 0, 1, 0.2);
  const height = clamp(value.height, 0, 1, 0.2);
  const fallbackPoints = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
  const points = Array.isArray(value.points) && value.points.length === 4 ? value.points : fallbackPoints;
  return {
    id: string(value.id) || `rect-${index + 1}`,
    x,
    y,
    width,
    height,
    points: points.map((point, pointIndex) => ({
      x: clamp(point?.x, 0, 1, fallbackPoints[pointIndex].x),
      y: clamp(point?.y, 0, 1, fallbackPoints[pointIndex].y),
    })),
    shape: value.shape === "ellipse" ? "ellipse" : "rect",
    borderColor: string(value.borderColor, "#ffffff"),
    borderWidth: clamp(value.borderWidth, 0, 24, 2),
    rotation: clamp(value.rotation, -180, 180, 0),
    order: finite(value.order, index),
  };
}

function normalizePrivacy(value = {}) {
  const source = value && typeof value === "object" ? value : {};
  return {
    enabled: source.enabled !== false,
    effect: source.effect === "pixelate" ? "pixelate" : "blur",
    intensity: clamp(source.intensity, 2, 24, 12),
    regions: Array.isArray(source.regions) ? source.regions.map(normalizeRect) : [],
  };
}

function normalizeText(value = {}, index = 0, { width = 0, height = 0 } = {}) {
  const rawX = Number(value.x);
  const rawY = Number(value.y);
  const x = Math.max(0, finite(rawX, 0));
  const y = Math.max(0, finite(rawY, 0));
  return {
    id: string(value.id) || `text-${index + 1}`,
    presetId: string(value.presetId),
    text: string(value.text),
    x,
    y,
    width: clamp(value.width, 0, 1, 0.84),
    fontSize: clamp(value.fontSize, 8, Math.max(240, width), 32),
    fontFamily: string(value.fontFamily, "PingFang SC"),
    fontFace: string(value.fontFace, value.fontFamily || "PingFang SC"),
    fontPostscriptName: string(value.fontPostscriptName),
    fontPath: string(value.fontPath),
    fontWeight: clamp(value.fontWeight, 100, 1000, 400),
    fontStyle: value.fontStyle === "italic" ? "italic" : "normal",
    letterSpacing: clamp(value.letterSpacing, -0.2, 0.8, 0),
    lineSpacing: clamp(value.lineSpacing, 0.6, 3, 1.28),
    textAlign: ["left", "center", "right"].includes(value.textAlign) ? value.textAlign : "left",
    color: string(value.color, "#ffffff"),
    opacity: clamp(value.opacity, 0, 1, 1),
    strokeColor: string(value.strokeColor, "#000000"),
    strokeWidth: clamp(value.strokeWidth, 0, 24, 0),
    strokeJoin: value.strokeJoin === "miter" ? "miter" : "round",
    shadowEnabled: value.shadowEnabled === true,
    shadowColor: string(value.shadowColor, "#000000"),
    shadowOpacity: clamp(value.shadowOpacity, 0, 1, 0.45),
    shadowOffset: clamp(value.shadowOffset, 0, 40, 2),
    shadowRadius: clamp(value.shadowRadius, 0, 100, 12),
    shadowAngle: clamp(value.shadowAngle, -180, 180, 45),
    rotation: clamp(value.rotation, -180, 180, 0),
    order: finite(value.order, index),
  };
}

export function normalizeMediaAnnotationRecipe(value = {}, { mediaId = "", sourceRef = "" } = {}) {
  const source = value && typeof value === "object" ? value : {};
  return {
    mediaId: string(source.mediaId || mediaId),
    sourceRef: string(source.sourceRef || sourceRef),
    recipeVersion: 1,
    width: Math.max(0, finite(source.width)),
    height: Math.max(0, finite(source.height)),
    privacy: normalizePrivacy(source.privacy),
    highlights: Array.isArray(source.highlights) ? source.highlights.map(normalizeRect) : [],
    textVisible: source.textVisible !== false,
    text: Array.isArray(source.text) ? source.text.map((item, index) => normalizeText(item, index, { width: source.width, height: source.height })) : [],
    updatedAt: string(source.updatedAt),
  };
}

export function mediaTextLayerForSize(recipe, width, height) {
  const normalized = normalizeMediaAnnotationRecipe(recipe);
  const scaleX = width / (normalized.width || width);
  const scaleY = height / (normalized.height || height);
  return {
    previewVisible: normalized.textVisible,
    items: normalized.text.map((item) => ({
      ...item,
      x: !normalized.width && item.x <= 1 ? item.x * width : item.x * scaleX,
      y: !normalized.height && item.y <= 1 ? item.y * height : item.y * scaleY,
      fontSize: item.fontSize * scaleX,
      strokeWidth: item.strokeWidth * scaleX,
      shadowOffset: item.shadowOffset * scaleX,
      shadowRadius: item.shadowRadius * scaleX,
    })),
  };
}

export function normalizeMediaAnnotationMap(value, images = [], assetId = "asset") {
  const source = value && typeof value === "object" ? value : {};
  const byMediaId = source.byMediaId && typeof source.byMediaId === "object" ? source.byMediaId : source;
  const identityByLegacyKey = new Map(images.map((media, index) => [`${assetId}-${index}`, stableMediaIdentity(media, index, assetId)]));
  const next = {};
  Object.entries(byMediaId).forEach(([key, recipe]) => {
    const mediaId = recipe?.mediaId || identityByLegacyKey.get(key) || key;
    if (mediaId) next[mediaId] = normalizeMediaAnnotationRecipe({ ...recipe, mediaId }, { mediaId, sourceRef: mediaSource(images.find((item, index) => stableMediaIdentity(item, index, assetId) === mediaId)) });
  });
  images.forEach((media, index) => {
    const mediaId = stableMediaIdentity(media, index, assetId);
    if (!next[mediaId]) next[mediaId] = normalizeMediaAnnotationRecipe({}, { mediaId, sourceRef: mediaSource(media) });
  });
  return { version: MEDIA_ANNOTATION_VERSION, byMediaId: next };
}

export function patchMediaAnnotationMap(current, mediaId, patch, images = [], assetId = "asset") {
  const normalized = normalizeMediaAnnotationMap(current, images, assetId);
  const existing = normalized.byMediaId[mediaId] || normalizeMediaAnnotationRecipe({}, { mediaId });
  return {
    ...normalized,
    byMediaId: {
      ...normalized.byMediaId,
      [mediaId]: normalizeMediaAnnotationRecipe({ ...existing, ...(patch || {}), mediaId, updatedAt: new Date().toISOString() }, { mediaId }),
    },
  };
}

export function mediaAnnotationFor(map, media, index = 0, assetId = "asset") {
  const mediaId = stableMediaIdentity(media, index, assetId);
  return normalizeMediaAnnotationMap(map, [media], assetId).byMediaId[mediaId]
    || normalizeMediaAnnotationRecipe({}, { mediaId, sourceRef: mediaSource(media) });
}

export function pruneMediaAnnotationMap(map, images = [], assetId = "asset") {
  const normalized = normalizeMediaAnnotationMap(map, images, assetId);
  const allowed = new Set(images.map((media, index) => stableMediaIdentity(media, index, assetId)));
  return { ...normalized, byMediaId: Object.fromEntries(Object.entries(normalized.byMediaId).filter(([id]) => allowed.has(id))) };
}

export function mediaAnnotationLayerOrder(recipe) {
  return ["original", "darkness", "privacy", "highlight", "text"].filter((layer) => {
    if (layer === "privacy") return recipe?.privacy?.enabled && recipe.privacy.regions.length;
    if (layer === "highlight") return recipe?.highlights?.length;
    if (layer === "text") return recipe?.textVisible !== false && recipe?.text?.some((item) => item.text);
    return true;
  });
}
