import "./classifier.js";
import "./classification.js";
import "./catalog.js";
import "./metadata.js";

export const GRAVITY_FONT_MANAGER_VERSION = "1.2.0-rc.1";

const classifier = globalThis.MAX_FONT_CLASSIFIER;
const baseClassification = globalThis.MAX_FONT_CLASSIFICATION;
const metadata = globalThis.MAX_FONT_METADATA;
const bundledCatalog = globalThis.MAX_FONT_CATALOG;
const FALLBACK_FONTS = [
  "PingFang SC",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "Helvetica Neue",
  "Helvetica",
  "Arial",
  "Hiragino Sans GB",
  "Songti SC",
  "Kaiti SC",
  "STSong",
  "STHeiti",
  "STFangsong",
  "Times New Roman",
  "Georgia",
];
const fallbackCatalog = FALLBACK_FONTS.map((family) => ({
  family,
  faces: [{ label: "常规体", fullName: family, postscriptName: family, fontPath: "", weight: 400, style: "normal" }],
}));

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value)));
}

function inferFaceTraits(face = {}) {
  const text = `${face.style || ""} ${face.fullName || face.fullname || ""} ${face._name || ""}`.toLowerCase();
  let weight = 400;
  if (/thin|hairline|ultralight|extra ?light|极细|特细|纤细/.test(text)) weight = 100;
  else if (/light|细体|细/.test(text)) weight = 300;
  else if (/medium|中等|中黑|中粗/.test(text)) weight = 500;
  else if (/semi ?bold|demi ?bold|半粗/.test(text)) weight = 600;
  else if (/extra ?bold|ultra ?bold|特粗|超粗/.test(text)) weight = 800;
  else if (/black|heavy|bold|粗体|粗|黑体|黑/.test(text)) weight = 700;
  if (/extra ?black|ultra ?black|特黑/.test(text)) weight = 900;
  return {
    weight,
    style: /italic|oblique|斜/.test(text) ? "italic" : "normal",
  };
}

function styleSortValue(face) {
  return (face.style === "italic" ? 10000 : 0) + Number(face.weight || 400);
}

export function normalizeGravityFontCatalog(catalog = bundledCatalog) {
  const byFamily = new Map();
  for (const item of catalog || []) {
    const sourceFamily = String(item.family || "").trim();
    if (!sourceFamily) continue;
    const familyVariant = classifier.fontFamilyVariant(sourceFamily);
    const family = familyVariant.family;
    if (!byFamily.has(family)) byFamily.set(family, { family, faces: [], sourceFamilies: [] });
    const target = byFamily.get(family);
    if (!target.sourceFamilies.includes(sourceFamily)) target.sourceFamilies.push(sourceFamily);
    for (const rawFace of item.faces || []) {
      const traits = inferFaceTraits(rawFace);
      const variant = classifier.fontFamilyVariant(sourceFamily, rawFace);
      const label = variant.label || String(rawFace.label || rawFace.styleName || rawFace.style || rawFace.fullName || rawFace.fullname || rawFace.name || "常规体").trim();
      const face = {
        label,
        fullName: String(rawFace.fullName || rawFace.fullname || rawFace.name || sourceFamily).trim(),
        postscriptName: String(rawFace.postscriptName || rawFace.postscript || rawFace._name || rawFace.name || rawFace.fullName || sourceFamily).trim(),
        fontPath: String(rawFace.fontPath || rawFace.path || "").trim(),
        weight: Number(variant.weight || rawFace.weight || traits.weight),
        style: variant.style || rawFace.fontStyle || rawFace.cssStyle || rawFace.styleValue || traits.style,
      };
      const signature = face.postscriptName || `${face.fullName}|${face.label}`;
      const existing = target.faces.find((candidate) => (
        candidate.postscriptName || `${candidate.fullName}|${candidate.label}`
      ) === signature);
      if (existing) {
        if (!existing.fontPath && face.fontPath) existing.fontPath = face.fontPath;
      } else {
        target.faces.push(face);
      }
    }
    if (!target.faces.length) {
      target.faces.push({ label: "常规体", fullName: family, postscriptName: family, fontPath: "", weight: 400, style: "normal" });
    }
  }
  for (const font of byFamily.values()) {
    const hasInstalledFace = font.faces.some((face) => face.fontPath);
    if (hasInstalledFace) {
      font.faces = font.faces.filter((face) => (
        face.fontPath || face.fullName !== font.family || face.postscriptName !== font.family
      ));
    }
    font.faces.sort((left, right) => styleSortValue(left) - styleSortValue(right)
      || left.label.localeCompare(right.label, "zh-Hans-CN"));
  }
  return [...byFamily.values()].sort((left, right) => left.family.localeCompare(right.family, "zh-Hans-CN"));
}

export function createGravityFontLibrary({
  favorites = [],
  overrides = {},
  excluded = [],
  catalog = bundledCatalog,
} = {}) {
  const normalizedCatalog = normalizeGravityFontCatalog([...fallbackCatalog, ...(catalog || [])]);
  const classification = classifier.mergeClassification(baseClassification, {
    version: 1,
    overrides,
    excluded,
    favorites,
  });
  const groups = classifier.buildFontGroups(normalizedCatalog, { metadata, classification });
  const available = new Set(groups.flatMap((group) => group.fonts));
  const normalizedFavorites = [...new Set(favorites.map((family) => String(family || "").trim()).filter(Boolean))]
    .filter((family) => available.has(family));
  const entry = (family) => {
    const exact = normalizedCatalog.find((font) => font.family === family);
    const canonicalFamily = classifier.fontFamilyVariant(String(family || "")).family;
    return exact || normalizedCatalog.find((font) => (
      font.family === canonicalFamily || font.sourceFamilies.includes(family)
    )) || null;
  };
  return {
    version: GRAVITY_FONT_MANAGER_VERSION,
    catalog: normalizedCatalog,
    groups,
    favorites: normalizedFavorites,
    entry,
  };
}

export function defaultGravityFontFace(entry) {
  if (!entry?.faces?.length) return null;
  const regularPattern = /(?:^|\b)(regular|roman|book|normal|常规|標準|标准|普通|预设|預設)(?:\b|$)/i;
  const variantPattern = /thin|hairline|light|medium|semibold|demibold|bold|black|heavy|condensed|extended|narrow|wide|italic|oblique|细|粗|黑|窄|宽|斜/i;
  return entry.faces.find((face) => Number(face.weight || 400) === 400
      && (face.style || "normal") === "normal"
      && regularPattern.test(`${face.label || ""} ${face.fullName || ""}`)
      && !variantPattern.test(`${face.label || ""} ${face.postscriptName || ""}`))
    || entry.faces.find((face) => Number(face.weight || 400) === 400
      && (face.style || "normal") === "normal"
      && !variantPattern.test(`${face.label || ""} ${face.postscriptName || ""}`))
    || entry.faces.find((face) => Number(face.weight || 400) === 400 && (face.style || "normal") === "normal")
    || entry.faces.find((face) => (face.style || "normal") === "normal")
    || entry.faces[0];
}

export function gravityFontFacePatch(face, family = "") {
  if (!face) return { fontFamily: family };
  return {
    fontFamily: family,
    fontFace: face.fullName || face.postscriptName || family,
    fontPostscriptName: face.postscriptName || "",
    fontPath: face.fontPath || "",
    fontWeight: clamp(face.weight || 400, 100, 1000),
    fontStyle: face.style === "italic" ? "italic" : "normal",
  };
}

export function applyGravityFontPreview(element, annotation, library) {
  if (!element || !annotation) return;
  const entry = library?.entry?.(annotation.fontFamily);
  const face = entry?.faces?.find((item) => item.postscriptName === annotation.fontPostscriptName)
    || entry?.faces?.find((item) => item.fullName === annotation.fontFace)
    || defaultGravityFontFace(entry);
  const families = [face?.fullName, face?.postscriptName, entry?.family, annotation.fontFamily, "Arial", "sans-serif"]
    .filter(Boolean)
    .filter((value, index, values) => values.indexOf(value) === index)
    .map((value) => value === "sans-serif" ? value : `"${String(value).replace(/"/g, "\\\"")}"`);
  element.style.fontFamily = families.join(", ");
  element.style.fontWeight = String(face?.weight || annotation.fontWeight || 400);
  element.style.fontStyle = face?.style || annotation.fontStyle || "normal";
  element.style.fontSynthesis = "none";
}
