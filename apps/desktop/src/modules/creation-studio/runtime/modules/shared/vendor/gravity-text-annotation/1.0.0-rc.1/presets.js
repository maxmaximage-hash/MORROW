import { normalizeTextAnnotation } from "./schema.js";

export const TEXT_PRESET_STYLE_KEYS = Object.freeze([
  "fontFamily",
  "fontFace",
  "fontPostscriptName",
  "fontPath",
  "fontWeight",
  "fontStyle",
  "fontSize",
  "letterSpacing",
  "lineSpacing",
  "textAlign",
  "color",
  "opacity",
  "strokeColor",
  "strokeWidth",
  "strokeJoin",
  "shadowEnabled",
  "shadowColor",
  "shadowOpacity",
  "shadowOffset",
  "shadowRadius",
  "shadowAngle",
  "rotation",
]);

export function canonicalTextPresetStyle(value = {}) {
  const normalized = normalizeTextAnnotation({ ...value, id: "text-preset-style" });
  return Object.fromEntries(TEXT_PRESET_STYLE_KEYS.map((key) => [key, normalized[key]]));
}

export function normalizeTextPreset(value) {
  if (!value?.id || !value?.name || !value?.style) return null;
  return {
    id: String(value.id),
    name: String(value.name).trim(),
    style: canonicalTextPresetStyle(value.style),
  };
}

export function normalizeTextPresets(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).map(normalizeTextPreset).filter((preset) => {
    if (!preset?.name || seen.has(preset.id)) return false;
    seen.add(preset.id);
    return true;
  });
}

export function findTextPreset(values, presetId) {
  if (!presetId) return null;
  return normalizeTextPresets(values).find((preset) => preset.id === presetId) || null;
}

export function uniqueTextPresetName(values, requestedName, exceptId = "") {
  const base = String(requestedName || "我的文字").trim() || "我的文字";
  const names = new Set(normalizeTextPresets(values)
    .filter((preset) => preset.id !== exceptId)
    .map((preset) => preset.name));
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

export function createTextPreset(values, annotation, name, idFactory = () => `text-preset-${Date.now()}`) {
  const presets = normalizeTextPresets(values);
  const preset = {
    id: String(idFactory()),
    name: uniqueTextPresetName(presets, name),
    style: canonicalTextPresetStyle(annotation),
  };
  return { presets: [...presets, preset], preset };
}

export function updateTextPreset(values, presetId, annotation) {
  return normalizeTextPresets(values).map((preset) => (
    preset.id === presetId ? { ...preset, style: canonicalTextPresetStyle(annotation) } : preset
  ));
}

export function renameTextPreset(values, presetId, name) {
  const presets = normalizeTextPresets(values);
  const nextName = uniqueTextPresetName(presets, name, presetId);
  return presets.map((preset) => preset.id === presetId ? { ...preset, name: nextName } : preset);
}

export function deleteTextPreset(values, presetId) {
  return normalizeTextPresets(values).filter((preset) => preset.id !== presetId);
}

export function textPresetPatch(values, presetId) {
  const preset = findTextPreset(values, presetId);
  return preset ? { ...preset.style, presetId: preset.id } : { presetId: "" };
}
