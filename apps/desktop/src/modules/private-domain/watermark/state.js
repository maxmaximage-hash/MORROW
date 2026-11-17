import watermarkSchemaSource from "../../shared/vendor/gravity-watermark-editor/1.1.2/schema.js?raw";
import watermarkPresetsSource from "../../shared/vendor/gravity-watermark-editor/1.1.2/presets.js?raw";
import { shouldApplyPublishWatermark } from "./publish-watermark-policy.mjs";

const sharedScope = {};
new Function("globalThis", watermarkSchemaSource)(sharedScope);
new Function("globalThis", watermarkPresetsSource)(sharedScope);
const watermarkSchema = sharedScope.GravityWatermarkSchema;
const watermarkPresets = sharedScope.GravityWatermarkPresets;

const EMPTY_FONT_CLASSIFICATION = Object.freeze({
  version: 1,
  overrides: {},
  excluded: [],
  favorites: [],
});

export const DEFAULT_WATERMARK_EXPORT_SETTINGS = Object.freeze({
  directory: "",
  format: "jpg",
  maxWidth: 0,
  compressionMode: "quality",
  quality: 100,
  maxFileSizeMb: "",
  collisionMode: "rename",
  suffix: "-watermarked",
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function normalizeWatermarkExportSettings(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const maxWidth = Number(source.maxWidth);
  const quality = Number(source.quality);
  const maxFileSizeMb = Number(source.maxFileSizeMb);
  return {
    directory: String(source.directory || ""),
    format: ["jpg", "png", "webp"].includes(source.format) ? source.format : DEFAULT_WATERMARK_EXPORT_SETTINGS.format,
    maxWidth: Number.isFinite(maxWidth) && maxWidth > 0 ? Math.max(320, Math.round(maxWidth)) : 0,
    compressionMode: source.compressionMode === "size" ? "size" : "quality",
    quality: Number.isFinite(quality) ? Math.max(40, Math.min(100, Math.round(quality))) : DEFAULT_WATERMARK_EXPORT_SETTINGS.quality,
    maxFileSizeMb: Number.isFinite(maxFileSizeMb) && maxFileSizeMb > 0 ? Math.max(0.1, Math.round(maxFileSizeMb * 10) / 10) : "",
    collisionMode: source.collisionMode === "overwrite" ? "overwrite" : "rename",
    suffix: String(source.suffix || DEFAULT_WATERMARK_EXPORT_SETTINGS.suffix),
  };
}

function normalizedFontClassification(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    version: Number(source.version) || 1,
    overrides: source.overrides && typeof source.overrides === "object" && !Array.isArray(source.overrides) ? { ...source.overrides } : {},
    excluded: [...new Set((Array.isArray(source.excluded) ? source.excluded : []).map(String).map((item) => item.trim()).filter(Boolean))],
    favorites: [...new Set((Array.isArray(source.favorites) ? source.favorites : []).map(String).map((item) => item.trim()).filter(Boolean))],
  };
}

function isLegacyMaxDefault(value = {}) {
  return value.id === "morrow-default";
}

function migrateLegacyPresets(value = {}) {
  if (!Array.isArray(value.presets)) return [];
  return value.presets
    .filter((preset) => !isLegacyMaxDefault(preset))
    .map((preset) => {
      if (preset?.watermark) return preset;
      if (!preset?.id || !preset?.name) return null;
      const { id, name, ...watermark } = preset;
      return { id, name, watermark };
    })
    .filter(Boolean);
}

export function normalizeWatermarkState(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const presets = watermarkPresets.normalizePresets(migrateLegacyPresets(source));
  const requestedPresetId = String(source.settings?.presetId || source.activePresetId || source.currentPreset?.id || "");
  const activePreset = watermarkPresets.findPreset(presets, requestedPresetId);
  const legacyDraft = source.currentPreset && !isLegacyMaxDefault(source.currentPreset)
    ? source.currentPreset
    : null;
  const settingsSource = activePreset?.watermark || source.settings || legacyDraft || watermarkSchema.emptyWatermark();
  const settings = {
    ...watermarkSchema.normalizeWatermark(settingsSource),
    presetId: activePreset?.id || "",
  };
  return {
    schemaVersion: watermarkSchema.VERSION,
    previewEnabled: source.previewEnabled !== false,
    settings,
    presets,
    fontClassification: normalizedFontClassification(source.fontClassification),
    exportSettings: normalizeWatermarkExportSettings(
      source.exportSettings || source.localExport || DEFAULT_WATERMARK_EXPORT_SETTINGS,
    ),
  };
}

export const DEFAULT_WATERMARK_STATE = Object.freeze(normalizeWatermarkState({
  previewEnabled: true,
  settings: watermarkSchema.emptyWatermark(),
  presets: [],
  fontClassification: EMPTY_FONT_CLASSIFICATION,
  exportSettings: DEFAULT_WATERMARK_EXPORT_SETTINGS,
}));

export function savedWatermark(state) {
  const normalized = normalizeWatermarkState(state);
  const preset = watermarkPresets.findPreset(normalized.presets, normalized.settings.presetId);
  return preset
    ? { ...preset.watermark, presetId: preset.id }
    : { ...watermarkSchema.emptyWatermark(), presetId: "" };
}

export function activeWatermarkPreset(state) {
  const settings = savedWatermark(state);
  return settings.enabled !== false && watermarkSchema.hasWatermarkContent(settings) ? settings : null;
}

// The workbench uses one visible switch for preview and preparation.  The
// settings dialog's standalone export remains independent and sends its own
// saved watermark directly to the host.
export function publishWatermarkPreset(state) {
  const normalized = normalizeWatermarkState(state);
  const settings = savedWatermark(normalized);
  return shouldApplyPublishWatermark({ previewEnabled: normalized.previewEnabled, watermark: settings })
    && watermarkSchema.hasWatermarkContent(settings)
    ? settings
    : null;
}

export function hasWatermarkContent(stateOrSettings) {
  const settings = stateOrSettings?.settings
    ? savedWatermark(stateOrSettings)
    : watermarkSchema.normalizeWatermark(stateOrSettings || {});
  return watermarkSchema.hasWatermarkContent(settings);
}

export function watermarkHostConfig(state) {
  const normalized = normalizeWatermarkState(state);
  const settings = savedWatermark(normalized);
  const exportSettings = normalizeWatermarkExportSettings(normalized.exportSettings);
  return {
    watermarkPresets: clone(normalized.presets),
    fontClassification: clone(normalized.fontClassification),
    localExport: { ...clone(exportSettings), watermark: clone(settings) },
    online: { ...clone(exportSettings), watermark: clone(settings) },
  };
}

export function watermarkStateFromHostConfig(config, previewEnabled = true) {
  const presets = watermarkPresets.normalizePresets(config?.watermarkPresets);
  const draft = watermarkSchema.normalizeWatermark(config?.localExport?.watermark || {});
  const preset = watermarkPresets.findPreset(presets, config?.localExport?.watermark?.presetId);
  return normalizeWatermarkState({
    previewEnabled,
    presets,
    settings: {
      ...(preset?.watermark || draft),
      presetId: preset?.id || "",
    },
    fontClassification: normalizedFontClassification(config?.fontClassification),
    exportSettings: normalizeWatermarkExportSettings(config?.localExport),
  });
}

export function watermarkExportOptions(state) {
  const settings = normalizeWatermarkState(state).exportSettings;
  return clone({
    format: settings.format,
    maxWidth: settings.maxWidth,
    compressionMode: settings.compressionMode,
    quality: settings.quality,
    maxFileSizeMb: settings.compressionMode === "size" ? Number(settings.maxFileSizeMb || 0) : 0,
  });
}

export { watermarkSchema, watermarkPresets };
