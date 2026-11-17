export {
  TEXT_ANNOTATION_VERSION,
  TEXT_ALIGNMENTS,
  TEXT_STROKE_JOINS,
  createTextAnnotation,
  createTextAnnotationId,
  createTextAnnotationLayer,
  normalizeTextAnnotation,
  normalizeTextAnnotationLayer,
  patchTextAnnotationLayer,
  textAnnotationLayerHasContent,
} from "./schema.js";
export {
  buildTextRenderRequest,
  clampTextPosition,
  roundTextStrokeShadows,
  textAnnotationCompositeShadow,
  textAnnotationShadow,
  textAnnotationStyle,
} from "./renderer.js";
export {
  TEXT_PRESET_STYLE_KEYS,
  canonicalTextPresetStyle,
  createTextPreset,
  deleteTextPreset,
  findTextPreset,
  normalizeTextPreset,
  normalizeTextPresets,
  renameTextPreset,
  textPresetPatch,
  uniqueTextPresetName,
  updateTextPreset,
} from "./presets.js";
export {
  TextAnnotationCanvas,
  TextAnnotationControlPanel,
} from "./react.jsx";
