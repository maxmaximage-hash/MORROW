export const TEXT_ANNOTATION_VERSION = "1.0.0-rc.1";
export const TEXT_ALIGNMENTS = Object.freeze(["left", "center", "right"]);
export const TEXT_STROKE_JOINS = Object.freeze(["round", "miter"]);

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, min, max, fallback = min) {
  return Math.min(max, Math.max(min, finiteNumber(value, fallback)));
}

function string(value, fallback = "") {
  return value == null ? fallback : String(value);
}

export function createTextAnnotationId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `annotation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createTextAnnotation({
  width = 430,
  height = 932,
  ...value
} = {}) {
  // The empty placeholder is about 86×30 logical pixels. Offset its
  // top-left position so a newly created layer is visually centered without
  // changing the coordinate semantics of existing saved annotations.
  const centeredX = Math.round(width / 2 - 43);
  const centeredY = Math.round(height / 2 - 15);
  return normalizeTextAnnotation({
    id: createTextAnnotationId(),
    presetId: "",
    text: "",
    x: centeredX,
    y: centeredY,
    fontSize: Math.max(24, Math.round(width * 0.045)),
    fontFamily: "PingFang SC",
    fontFace: "PingFang SC",
    fontPostscriptName: "",
    fontPath: "",
    fontWeight: 400,
    fontStyle: "normal",
    letterSpacing: 0,
    lineSpacing: 1.28,
    textAlign: "left",
    color: "#ffffff",
    opacity: 1,
    strokeColor: "#000000",
    strokeWidth: 0,
    strokeJoin: "round",
    shadowEnabled: false,
    shadowColor: "#000000",
    shadowOpacity: 0.45,
    shadowOffset: 2,
    shadowRadius: 12,
    shadowAngle: 45,
    rotation: 0,
    order: 0,
    ...value,
  }, 0, { width, height });
}

export function normalizeTextAnnotation(value = {}, index = 0, {
  width = 430,
  height = 932,
} = {}) {
  return {
    id: string(value.id) || createTextAnnotationId(),
    presetId: string(value.presetId),
    text: string(value.text),
    x: clamp(value.x, 0, width, Math.round(width * 0.08)),
    y: clamp(value.y, 0, height, Math.round(height * 0.08)),
    fontSize: clamp(value.fontSize, 10, Math.max(10, width), Math.max(24, Math.round(width * 0.045))),
    fontFamily: string(value.fontFamily, "PingFang SC"),
    fontFace: string(value.fontFace, value.fontFamily || "PingFang SC"),
    fontPostscriptName: string(value.fontPostscriptName),
    fontPath: string(value.fontPath),
    fontWeight: clamp(value.fontWeight, 100, 1000, 400),
    fontStyle: value.fontStyle === "italic" ? "italic" : "normal",
    letterSpacing: clamp(value.letterSpacing, -0.2, 0.8, 0),
    lineSpacing: clamp(value.lineSpacing, 0.6, 3, 1.28),
    textAlign: TEXT_ALIGNMENTS.includes(value.textAlign) ? value.textAlign : "left",
    color: string(value.color, "#ffffff"),
    opacity: clamp(value.opacity, 0, 1, 1),
    strokeColor: string(value.strokeColor, "#000000"),
    strokeWidth: clamp(value.strokeWidth, 0, 24, 0),
    strokeJoin: TEXT_STROKE_JOINS.includes(value.strokeJoin) ? value.strokeJoin : "round",
    shadowEnabled: value.shadowEnabled === true,
    shadowColor: string(value.shadowColor, "#000000"),
    shadowOpacity: clamp(value.shadowOpacity, 0, 1, 0.45),
    shadowOffset: clamp(value.shadowOffset, 0, 40, 2),
    shadowRadius: clamp(value.shadowRadius, 0, 100, 12),
    shadowAngle: clamp(value.shadowAngle, -180, 180, 45),
    rotation: clamp(value.rotation, -180, 180, 0),
    order: Number.isFinite(Number(value.order)) ? Number(value.order) : index,
  };
}

export function createTextAnnotationLayer({
  previewVisible = true,
  items = [],
} = {}) {
  return {
    previewVisible: previewVisible !== false,
    items: Array.isArray(items) ? items : [],
  };
}

export function normalizeTextAnnotationLayer(value, options = {}) {
  if (!value || typeof value !== "object") return createTextAnnotationLayer();
  return {
    previewVisible: value.previewVisible !== false,
    items: Array.isArray(value.items)
      ? value.items
        .map((item, index) => normalizeTextAnnotation(item, index, options))
        .sort((left, right) => left.order - right.order)
      : [],
  };
}

export function patchTextAnnotationLayer(layer, patch, options = {}) {
  return normalizeTextAnnotationLayer({ ...(layer || {}), ...(patch || {}) }, options);
}

export function textAnnotationLayerHasContent(layer) {
  return Boolean(layer?.items?.some((item) => String(item?.text || "").length > 0));
}
