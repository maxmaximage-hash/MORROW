import { useCallback, useMemo, useState } from "react";
import { defineModule } from "../../../platform/modules";
import {
  applyGravityFontPreview,
  createGravityFontLibrary,
  defaultGravityFontFace,
  gravityFontFacePatch,
} from "../vendor/gravity-font-manager/1.2.0-rc.1/core.mjs";
import { GravityFontPicker } from "../vendor/gravity-font-manager/1.2.0-rc.1/react.jsx";
import {
  TextAnnotationControlPanel as SharedTextAnnotationControlPanel,
  createTextPreset,
  deleteTextPreset,
  normalizeTextPresets,
  renameTextPreset,
  textPresetPatch,
  updateTextPreset,
} from "../vendor/gravity-text-annotation/1.0.0-rc.1/index.js";

export {
  TEXT_ANNOTATION_VERSION,
  TEXT_ALIGNMENTS,
  TEXT_STROKE_JOINS,
  TextAnnotationCanvas,
  buildTextRenderRequest,
  clampTextPosition,
  createTextAnnotation,
  createTextAnnotationId,
  createTextAnnotationLayer,
  normalizeTextAnnotation,
  normalizeTextAnnotationLayer,
  patchTextAnnotationLayer,
  textAnnotationLayerHasContent,
  textAnnotationShadow,
  textAnnotationStyle,
} from "../vendor/gravity-text-annotation/1.0.0-rc.1/index.js";

export const TEXT_ANNOTATION_AVAILABLE = true;

const TEXT_PREFERENCES_KEY = "moment-studio.text-annotation-preferences.v1";

function loadTextPreferences() {
  try {
    const value = JSON.parse(window.localStorage.getItem(TEXT_PREFERENCES_KEY) || "{}");
    return {
      favorites: Array.isArray(value.favorites) ? [...new Set(value.favorites.map(String).filter(Boolean))] : [],
      savedTextColors: Array.isArray(value.savedTextColors)
        ? [...new Set(value.savedTextColors.map((color) => String(color).toLowerCase()).filter((color) => /^#[0-9a-f]{6}$/.test(color)))].slice(0, 8)
        : [],
      textPresets: normalizeTextPresets(value.textPresets),
    };
  } catch {
    return { favorites: [], savedTextColors: [], textPresets: [] };
  }
}

function saveTextPreferences(value) {
  try {
    window.localStorage.setItem(TEXT_PREFERENCES_KEY, JSON.stringify(value));
  } catch {
    // The editor continues to work when storage is unavailable.
  }
}

export function TextAnnotationControlPanel(props) {
  return <SharedTextAnnotationControlPanel {...props} FontPickerComponent={GravityFontPicker} />;
}

export function useTextAnnotationFonts() {
  const [preferences, setPreferences] = useState(loadTextPreferences);
  const library = useMemo(() => createGravityFontLibrary({ favorites: preferences.favorites }), [preferences.favorites]);
  const updatePreferences = useCallback((update) => {
    setPreferences((current) => {
      const next = update(current);
      saveTextPreferences(next);
      return next;
    });
  }, []);
  const toggleFavorite = useCallback((fontFamily) => {
    updatePreferences((current) => ({
      ...current,
      favorites: current.favorites.includes(fontFamily)
        ? current.favorites.filter((font) => font !== fontFamily)
        : [...current.favorites, fontFamily],
    }));
  }, [updatePreferences]);
  const rememberColor = useCallback((color) => {
    const normalized = String(color || "").toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return;
    updatePreferences((current) => ({
      ...current,
      savedTextColors: [
        normalized,
        ...(Array.isArray(current.savedTextColors) ? current.savedTextColors : []).filter((item) => item !== normalized),
      ].slice(0, 8),
    }));
  }, [updatePreferences]);
  const saveAsPreset = useCallback((annotation, name) => {
    const result = createTextPreset(preferences.textPresets, annotation, name, () => crypto.randomUUID());
    updatePreferences((current) => ({
      ...current,
      textPresets: normalizeTextPresets([...current.textPresets, result.preset]),
    }));
    return result.preset;
  }, [preferences.textPresets, updatePreferences]);
  const savePreset = useCallback((presetId, annotation) => {
    updatePreferences((current) => ({
      ...current,
      textPresets: updateTextPreset(current.textPresets, presetId, annotation),
    }));
  }, [updatePreferences]);
  const renamePreset = useCallback((presetId, name) => {
    updatePreferences((current) => ({
      ...current,
      textPresets: renameTextPreset(current.textPresets, presetId, name),
    }));
  }, [updatePreferences]);
  const removePreset = useCallback((presetId) => {
    updatePreferences((current) => ({
      ...current,
      textPresets: deleteTextPreset(current.textPresets, presetId),
    }));
  }, [updatePreferences]);
  return useMemo(() => ({
    version: library.version,
    fontGroups: library.groups,
    favoriteFonts: library.favorites,
    recentColors: preferences.savedTextColors,
    textPresets: preferences.textPresets,
    toggleFavorite,
    rememberColor,
    saveAsPreset,
    savePreset,
    renamePreset,
    removePreset,
    patchForPreset: (presetId) => textPresetPatch(preferences.textPresets, presetId),
    facesFor: (fontFamily) => library.entry(fontFamily)?.faces || [],
    patchForFamily: (fontFamily) => {
      const entry = library.entry(fontFamily);
      return gravityFontFacePatch(defaultGravityFontFace(entry), entry?.family || fontFamily);
    },
    patchForFace: (fontFamily, postscriptName) => {
      const entry = library.entry(fontFamily);
      const face = entry?.faces?.find((item) => item.postscriptName === postscriptName)
        || defaultGravityFontFace(entry);
      return gravityFontFacePatch(face, entry?.family || fontFamily);
    },
    applyPreview: (element, annotation) => applyGravityFontPreview(element, annotation, library),
  }), [
    library,
    preferences.savedTextColors,
    preferences.textPresets,
    rememberColor,
    removePreset,
    renamePreset,
    saveAsPreset,
    savePreset,
    toggleFavorite,
  ]);
}

export const textAnnotationCompatibilityModule = defineModule({
  id: "shared.text-annotation-compatibility",
  name: "文字标注编辑器",
  scope: "shared",
  description: "朋友圈模拟器正式安装的文字图层、预设、颜色与版本化字体库宿主适配。",
});
