import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DndContext, MeasuringStrategy, closestCenter } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus, Smiley, TextAa, X } from "@phosphor-icons/react";
import emojiData from "emoji.json";
import { createModuleVariant, defineModule } from "../../../platform/modules";
import { momentsDragItemIds } from "./drag-identity.mjs";
import { OriginalImageMarker } from "../moments-workspace/original-status.jsx";
import { isLivePhotoFile, isLivePhotoMedia, importLivePhotoFile } from "../media/live-photo-client.mjs";

export const momentsEditorModule = defineModule({
  id: "shared.moments-editor",
  name: "朋友圈编辑",
  scope: "shared",
  description: "统一承载文案、图片、位置、日期与提交行为，应用通过能力开关扩展。",
});

export const MOMENTS_EDITOR_GRID_COLUMNS = 3;
export const MOMENTS_VISIBILITY_OPTIONS = Object.freeze(["公开", "私密", "部分可见", "不给谁看"]);

export const baseEditorVariant = Object.freeze({
  id: "base",
  capabilities: {
    copy: true,
    imageSort: true,
    location: true,
    date: true,
    visibility: false,
    contentType: false,
    publishSlot: false,
    assetFolder: false,
    publishStatus: false,
  },
  slots: { beforeFields: null, afterFields: null, primaryAction: "submit" },
  tokens: { textMaxLength: 2000, textPlaceholder: "写下这一刻的想法…", locationPlaceholder: "不显示位置" },
});

export function createEditorVariant(overrides = {}) {
  return createModuleVariant(baseEditorVariant, overrides);
}

const SCRIPT_OVERRIDES = { B: "ℬ", E: "ℰ", F: "ℱ", H: "ℋ", I: "ℐ", L: "ℒ", M: "ℳ", R: "ℛ", e: "ℯ", g: "ℊ", o: "ℴ" };
const FRAKTUR_OVERRIDES = { C: "ℭ", H: "ℌ", I: "ℑ", R: "ℜ", Z: "ℨ" };
const DOUBLE_STRUCK_OVERRIDES = { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" };
const ITALIC_OVERRIDES = { h: "ℎ" };
const SMALL_CAPS_MAP = {
  a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ",
  n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", s: "ꜱ", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ",
};
const UPSIDE_DOWN_MAP = {
  a: "ɐ", b: "q", c: "ɔ", d: "p", e: "ǝ", f: "ɟ", g: "ƃ", h: "ɥ", i: "ᴉ", j: "ɾ", k: "ʞ", l: "ꞁ", m: "ɯ",
  n: "u", o: "o", p: "d", q: "b", r: "ɹ", s: "s", t: "ʇ", u: "n", v: "ʌ", w: "ʍ", x: "x", y: "ʎ", z: "z",
  A: "∀", B: "𐐒", C: "Ɔ", D: "ᗡ", E: "Ǝ", F: "Ⅎ", G: "⅁", H: "H", I: "I", J: "ſ", K: "Ʞ", L: "˥", M: "W",
  N: "N", O: "O", P: "Ԁ", Q: "Ό", R: "ᴚ", S: "S", T: "⊥", U: "∩", V: "Λ", W: "M", X: "X", Y: "⅄", Z: "Z",
  ".": "˙", ",": "'", "'": ",", "\"": "„", "!": "¡", "?": "¿", "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "&": "⅋",
};
export const MOMENTS_FANCY_TEXT_STYLES = [
  { id: "iamwawaItalic", name: "Wawa 斜体", sample: "𝐻𝑒𝑙𝑙𝑜 𝑊𝑜𝑟𝑙𝑑", upper: 0x1D434, lower: 0x1D44E },
  { id: "boldItalic", name: "粗斜体", sample: "𝑯𝒆𝒍𝒍𝒐 𝑾𝒐𝒓𝒍𝒅", upper: 0x1D468, lower: 0x1D482 },
  { id: "script", name: "花体", sample: "𝓜𝓸𝓻𝓻𝓸𝔀", upper: 0x1D49C, lower: 0x1D4B6, overrides: SCRIPT_OVERRIDES },
  { id: "boldScript", name: "粗花体", sample: "𝓜𝓸𝓻𝓻𝓸𝔀", upper: 0x1D4D0, lower: 0x1D4EA },
  { id: "fraktur", name: "哥特", sample: "𝔋𝔢𝔩𝔩𝔬 𝔚𝔬𝔯𝔩𝔡", upper: 0x1D504, lower: 0x1D51E, overrides: FRAKTUR_OVERRIDES },
  { id: "boldFraktur", name: "粗哥特", sample: "𝕳𝖊𝖑𝖑𝖔 𝖂𝖔𝖗𝖑𝖉", upper: 0x1D56C, lower: 0x1D586 },
  { id: "double", name: "双线", sample: "𝕄𝕠𝕣𝕣𝕠𝕨", upper: 0x1D538, lower: 0x1D552, digits: 0x1D7D8 },
  { id: "bold", name: "粗体", sample: "𝐌𝐨𝐫𝐫𝐨𝐰", upper: 0x1D400, lower: 0x1D41A, digits: 0x1D7CE },
  { id: "sans", name: "无衬线", sample: "𝖧𝖾𝗅𝗅𝗈 𝖶𝗈𝗋𝗅𝖽", upper: 0x1D5A0, lower: 0x1D5BA, digits: 0x1D7E2 },
  { id: "sansBold", name: "无衬线粗体", sample: "𝗛𝗲𝗹𝗹𝗼 𝗪𝗼𝗿𝗹𝗱", upper: 0x1D5D4, lower: 0x1D5EE, digits: 0x1D7EC },
  { id: "sansItalic", name: "无衬线斜体", sample: "𝘏𝘦𝘭𝘭𝘰 𝘞𝘰𝘳𝘭𝘥", upper: 0x1D608, lower: 0x1D622 },
  { id: "sansBoldItalic", name: "无衬线粗斜", sample: "𝙃𝙚𝙡𝙡𝙤 𝙒𝙤𝙧𝙡𝙙", upper: 0x1D63C, lower: 0x1D656 },
  { id: "monospace", name: "等宽", sample: "𝙼𝚘𝚛𝚛𝚘𝚠", upper: 0x1D670, lower: 0x1D68A, digits: 0x1D7F6 },
  { id: "fullwidth", name: "全角", sample: "Ｈｅｌｌｏ Ｗｏｒｌｄ", transform: "fullwidth" },
  { id: "smallCaps", name: "小型大写", sample: "ʜᴇʟʟᴏ ᴡᴏʀʟᴅ", transform: "smallCaps" },
  { id: "upsideDown", name: "倒置", sample: "pꞁɹoM oꞁꞁǝH", transform: "upsideDown" },
  { id: "circled", name: "圆圈", sample: "Ⓜⓞⓡⓡⓞⓦ", upper: 0x24B6, lower: 0x24D0, digitMap: ["⓪", "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"] },
  { id: "negativeCircled", name: "黑圈", sample: "🅗🅔🅛🅛🅞", upper: 0x1F150, lower: 0x1F150, digitMap: ["⓿", "➊", "➋", "➌", "➍", "➎", "➏", "➐", "➑", "➒"], lowerAsUpper: true },
  { id: "squared", name: "方框", sample: "🄷🄴🄻🄻🄾", upper: 0x1F130, lower: 0x1F130, lowerAsUpper: true },
  { id: "negativeSquared", name: "黑方框", sample: "🅷🅴🅻🅻🅾", upper: 0x1F170, lower: 0x1F170, lowerAsUpper: true },
  { id: "parenthesized", name: "括号", sample: "⒣⒠⒧⒧⒪", lower: 0x249C, digitMap: ["⓪", "⑴", "⑵", "⑶", "⑷", "⑸", "⑹", "⑺", "⑻", "⑼"], lowerAsOnly: true },
  { id: "strikethrough", name: "删除线", sample: "H̶e̶l̶l̶o̶", decoration: "\u0336" },
  { id: "underline", name: "下划线", sample: "H̲e̲l̲l̲o̲", decoration: "\u0332" },
  { id: "slash", name: "斜杠线", sample: "H̸e̸l̸l̸o̸", decoration: "\u0338" },
];

function convertFancyByTransform(text, transform) {
  if (transform === "fullwidth") return Array.from(text, (character) => { const code = character.charCodeAt(0); if (character === " ") return "　"; if (code >= 33 && code <= 126) return String.fromCharCode(code + 0xFEE0); return character; }).join("");
  if (transform === "smallCaps") return Array.from(text, (character) => SMALL_CAPS_MAP[character.toLowerCase()] || character).join("");
  if (transform === "upsideDown") return Array.from(text, (character) => UPSIDE_DOWN_MAP[character] || UPSIDE_DOWN_MAP[character.toLowerCase()] || character).reverse().join("");
  return text;
}

function convertFancyCharacter(character, style) {
  if (style.overrides?.[character]) return style.overrides[character];
  if (style.id === "double" && DOUBLE_STRUCK_OVERRIDES[character]) return DOUBLE_STRUCK_OVERRIDES[character];
  if (style.id === "iamwawaItalic" && ITALIC_OVERRIDES[character]) return ITALIC_OVERRIDES[character];
  if (style.digitMap && /\d/.test(character)) return style.digitMap[Number(character)];
  const code = character.charCodeAt(0);
  if (style.digits && code >= 48 && code <= 57) return String.fromCodePoint(style.digits + code - 48);
  const isUpper = code >= 65 && code <= 90;
  const isLower = code >= 97 && code <= 122;
  if (style.upper && isUpper) return String.fromCodePoint(style.upper + code - 65);
  if (style.lower && isLower) return String.fromCodePoint((style.lowerAsUpper ? style.upper : style.lower) + code - 97);
  return style.decoration && character.trim() ? `${character}${style.decoration}` : character;
}

export function convertMomentsFancyText(text, styleId) {
  const style = MOMENTS_FANCY_TEXT_STYLES.find((item) => item.id === styleId) || MOMENTS_FANCY_TEXT_STYLES[0];
  const source = String(text || "");
  if (style.transform) return convertFancyByTransform(source, style.transform);
  return Array.from(source, (character) => convertFancyCharacter(character, style)).join("");
}

const fancyDecodeMap = new Map();
for (const style of MOMENTS_FANCY_TEXT_STYLES.filter((item) => !item.decoration && !item.transform)) {
  for (const character of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789") {
    const converted = convertFancyCharacter(character, style);
    if (converted !== character && Array.from(converted).length === 1 && !fancyDecodeMap.has(converted)) fancyDecodeMap.set(converted, character);
  }
}
Object.entries(SMALL_CAPS_MAP).forEach(([plain, converted]) => { if (!fancyDecodeMap.has(converted)) fancyDecodeMap.set(converted, plain); });

export function normalizeMomentsFancyTextSource(text) {
  return Array.from(String(text || ""), (character) => {
    if (["\u0332", "\u0336", "\u0338"].includes(character)) return "";
    const code = character.charCodeAt(0);
    if (character === "　") return " ";
    if (code >= 0xFF01 && code <= 0xFF5E) return String.fromCharCode(code - 0xFEE0);
    return fancyDecodeMap.get(character) || character;
  }).join("");
}

export function MomentsFancyTextTool({ value = "", onChange, className = "" }) {
  const [open, setOpen] = useState(false);
  const [styleId, setStyleId] = useState(MOMENTS_FANCY_TEXT_STYLES[0].id);
  const source = value.trim() ? normalizeMomentsFancyTextSource(value) : "Hello World. www.iamwawa.cn";
  const preview = useMemo(() => convertMomentsFancyText(source, styleId), [source, styleId]);
  return <div className={`moments-fancy-text-tool ${className}`.trim()}>
    <button type="button" className="moments-fancy-trigger" onClick={() => setOpen((current) => !current)} aria-expanded={open} aria-label="打开花体字"><TextAa size={14} />花体字</button>
    {open && <section className="moments-fancy-panel">
      <header><span>花体字</span><button type="button" onClick={() => setOpen(false)} aria-label="关闭花体字"><X size={13} weight="bold" /></button></header>
      <div className="moments-fancy-styles">{MOMENTS_FANCY_TEXT_STYLES.map((style) => <button type="button" className={style.id === styleId ? "active" : ""} key={style.id} onClick={() => setStyleId(style.id)} aria-label={`选择${style.name}`}><span>{convertMomentsFancyText(source, style.id)}</span></button>)}</div>
      <p>{preview}</p>
      <footer><small>中文保留原样，英文和数字转换成可复制到微信的特殊字形。</small><button type="button" disabled={!value.trim()} onClick={() => { onChange?.(preview); setOpen(false); }}>替换文案</button></footer>
    </section>}
  </div>;
}

const MOMENTS_EMOJI_RECENT_KEY = "morrow-moments-recent-emoji";
const MOMENTS_EMOJI_GROUPS = Object.freeze([
  { id: "faces", label: "表情", icon: "😀", group: "Smileys & Emotion" },
  { id: "people", label: "人物与手势", icon: "👍", group: "People & Body" },
  { id: "animals", label: "动物与自然", icon: "🐶", group: "Animals & Nature" },
  { id: "food", label: "食物与饮料", icon: "🍎", group: "Food & Drink" },
  { id: "travel", label: "旅行与地点", icon: "✈️", group: "Travel & Places" },
  { id: "activity", label: "活动", icon: "⚽", group: "Activities" },
  { id: "objects", label: "物件", icon: "💡", group: "Objects" },
  { id: "symbols", label: "符号", icon: "❤️", group: "Symbols" },
  { id: "flags", label: "旗帜", icon: "🏳️", group: "Flags" },
]);
const MOMENTS_EMOJI_CATEGORIES = Object.freeze([
  { id: "recent", label: "最近使用", icon: "🕘", values: [] },
  ...MOMENTS_EMOJI_GROUPS.map(({ id, label, icon, group }) => ({
    id,
    label,
    icon,
    group,
    values: emojiData.filter((item) => item.group === group).map((item) => item.char),
  })),
]);
export const MOMENTS_EMOJI_TOTAL = emojiData.length;

export function MomentsEmojiPicker({ value = "", onChange, className = "" }) {
  const [open, setOpen] = useState(false);
  const [categoryId, setCategoryId] = useState("faces");
  const [recent, setRecent] = useState([]);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const [panelStyle, setPanelStyle] = useState({ top: 16, left: 16 });
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(MOMENTS_EMOJI_RECENT_KEY) || "[]");
      if (Array.isArray(saved)) setRecent(saved.filter(Boolean).slice(0, 24));
    } catch {
      setRecent([]);
    }
  }, []);
  const category = MOMENTS_EMOJI_CATEGORIES.find((item) => item.id === categoryId) || MOMENTS_EMOJI_CATEGORIES[1];
  const values = category.id === "recent" ? recent : category.values;
  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (event) => {
      const path = event.composedPath?.() || [];
      if (path.includes(triggerRef.current) || path.includes(panelRef.current)
        || triggerRef.current?.contains(event.target) || panelRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const reposition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const panelWidth = Math.min(420, Math.max(240, window.innerWidth - 32));
      const panelHeight = Math.min(520, Math.max(240, window.innerHeight - 32));
      const gap = 6;
      const margin = 16;
      let left = rect.right - panelWidth;
      left = Math.max(margin, Math.min(left, window.innerWidth - panelWidth - margin));
      let top = rect.bottom + gap;
      if (top + panelHeight > window.innerHeight - margin) top = Math.max(margin, rect.top - gap - panelHeight);
      setPanelStyle({ top, left, width: panelWidth });
    };
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);
  function insert(emoji) {
    const next = `${value || ""}${emoji}`;
    onChange?.(next);
    const nextRecent = [emoji, ...recent.filter((item) => item !== emoji)].slice(0, 24);
    setRecent(nextRecent);
    try { window.localStorage.setItem(MOMENTS_EMOJI_RECENT_KEY, JSON.stringify(nextRecent)); } catch { /* storage is optional */ }
  }
  const panel = open && <section ref={panelRef} className="moments-emoji-panel moments-emoji-panel-portal" style={panelStyle}>
      <header><span>emoji 表情</span><button type="button" onClick={() => setOpen(false)} aria-label="关闭 emoji 表情"><X size={13} weight="bold" /></button></header>
      <nav aria-label="emoji 分类">{MOMENTS_EMOJI_CATEGORIES.map((item) => <button type="button" key={item.id} className={item.id === categoryId ? "active" : ""} onClick={() => setCategoryId(item.id)} title={item.label}>{item.icon}</button>)}</nav>
      <div className="moments-emoji-grid">{values.length ? values.map((emoji, index) => <button type="button" key={`${emoji}-${index}`} onClick={() => insert(emoji)} aria-label={`插入${emoji}`}>{emoji}</button>) : <small>还没有最近使用的 emoji</small>}</div>
    </section>;
  return <div className={`moments-emoji-picker ${className}`.trim()}>
    <button ref={triggerRef} type="button" className="moments-emoji-trigger" onClick={() => setOpen((current) => !current)} aria-expanded={open} aria-label="打开 emoji 表情"><Smiley size={14} />emoji</button>
    {panel && (typeof document === "undefined" ? panel : createPortal(panel, document.body))}
  </div>;
}

export function isMomentsImageFile(file) {
  return isLivePhotoFile(file) || String(file?.type || "").startsWith("image/")
    || /\.(?:avif|gif|heic|heif|jpe?g|png|webp)$/i.test(String(file?.name || ""));
}

export function isMomentsVideoFile(file) {
  return String(file?.type || "").startsWith("video/")
    || /\.(?:mp4|mov|m4v|webm|ogv)$/i.test(String(file?.name || ""));
}

export function isMomentsMediaFile(file) {
  return isMomentsImageFile(file) || isMomentsVideoFile(file);
}

export function momentsMediaSource(value) {
  return typeof value === "string" ? value : String(value?.src || value?.thumbSrc || "");
}

export function isMomentsVideoMedia(value) {
  const type = String(value?.mediaType || value?.mimeType || "").toLowerCase();
  const source = momentsMediaSource(value);
  return type === "video" || type.startsWith("video/") || /^data:video\//i.test(source) || /\.(?:mp4|mov|m4v|webm|ogv)(?:[?#].*)?$/i.test(source);
}

export function normalizeMomentsMedia(value) {
  const src = momentsMediaSource(value);
  const video = isMomentsVideoMedia(value);
  if (value && typeof value === "object") return { ...value, src, ...(video ? { mediaType: "video", mimeType: String(value?.mimeType || "video/mp4") } : {}) };
  return video ? { src, mediaType: "video", mimeType: String(value?.mimeType || "video/mp4") } : src;
}

export function readMomentsMediaFiles(files, { acceptMedia = false } = {}) {
  const filter = acceptMedia ? isMomentsMediaFile : isMomentsImageFile;
  const selected = Array.from(files || []).filter(filter);
  return Promise.all(selected.map((file) => isLivePhotoFile(file) ? importLivePhotoFile(file) : new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result || "");
      if (!src) return resolve(null);
      resolve(isMomentsVideoFile(file) ? { src, mediaType: "video", mimeType: file.type || "video/mp4" } : src);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  }))).then((items) => items.filter(Boolean));
}

function useMomentsExternalDrop(onFiles, fileFilter, disabled = false) {
  const [isExternalDragActive, setExternalDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  useEffect(() => {
    if (!disabled) return;
    dragDepthRef.current = 0;
    setExternalDragActive(false);
  }, [disabled]);
  const isFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes("Files")
    || Array.from(event.dataTransfer?.items || []).some((item) => item?.kind === "file");
  const onDragEnter = (event) => {
    if (disabled || !isFileDrag(event)) return;
    event.preventDefault(); event.stopPropagation(); dragDepthRef.current += 1; setExternalDragActive(true);
  };
  const onDragOver = (event) => {
    if (disabled || !isFileDrag(event)) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (event) => {
    if (disabled) return;
    event.preventDefault(); event.stopPropagation(); dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (!dragDepthRef.current) setExternalDragActive(false);
  };
  const onDrop = (event) => {
    if (disabled || !isFileDrag(event)) return;
    event.preventDefault(); event.stopPropagation(); dragDepthRef.current = 0; setExternalDragActive(false);
    const files = Array.from(event.dataTransfer?.files || []).filter(fileFilter);
    if (files.length) onFiles?.(files);
  };
  return { isExternalDragActive, dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}

export function useMomentsExternalMediaDrop(onFiles, disabled = false) {
  return useMomentsExternalDrop(onFiles, isMomentsMediaFile, disabled);
}

export function useMomentsExternalImageDrop(onFiles, disabled = false) {
  return useMomentsExternalDrop(onFiles, isMomentsImageFile, disabled);
}

export function reorderMomentsImages(images, from, to) {
  if (from < 0 || to < 0 || from >= images.length || to >= images.length || from === to) return images;
  const next = [...images];
  const [image] = next.splice(from, 1);
  next.splice(to, 0, image);
  return next;
}

export function replaceMomentsImage(images, index, replacement) {
  if (index < 0 || index >= images.length || !replacement) return images;
  const next = [...images];
  next[index] = replacement;
  return next;
}

const MomentsMediaContent = memo(function MomentsMediaContent({ item, index, itemId, renderMedia }) {
  return renderMedia({ item, index, id: itemId });
});

const MomentsSortableMediaTile = memo(function MomentsSortableMediaTile({ item, index, itemId, className, draggingClassName, externalTargetClassName, removeButtonClassName, onOpen, onRemove, onReplace, renderMedia, acceptMedia, disabled }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: itemId, disabled });
  const externalDrop = useMomentsExternalMediaDrop((files) => onReplace?.(index, files), !onReplace || !acceptMedia);
  const imageDrop = useMomentsExternalImageDrop((files) => onReplace?.(index, files), !onReplace || acceptMedia);
  const drop = acceptMedia ? externalDrop : imageDrop;
  return (
    <div
      ref={setNodeRef}
      className={`${className} ${isDragging ? draggingClassName : ""} ${drop.isExternalDragActive ? externalTargetClassName : ""}`.trim()}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-moments-editor-image-index={index}
      onClick={() => { if (!isDragging) onOpen?.(item, index); }}
      {...drop.dropProps}
      {...attributes}
      {...listeners}
      {...(disabled && onOpen ? { role: "button", tabIndex: 0, "aria-disabled": undefined, "aria-label": `查看第 ${index + 1} 张原图`, onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(item, index); } } } : {})}
    >
      <MomentsMediaContent item={item} index={index} itemId={itemId} renderMedia={renderMedia} />
      {isLivePhotoMedia(item) && <span className="moments-live-photo-badge" data-morrow-export-exclude aria-label="Live Photo">LIVE</span>}
      <OriginalImageMarker image={item} />
      {onRemove && <button type="button" className={removeButtonClassName} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onRemove(index, item); }} aria-label={`删除第 ${index + 1} 张图片`}><X size={12} weight="bold" /></button>}
    </div>
  );
}, (previous, next) => previous.item === next.item
  && previous.index === next.index
  && previous.itemId === next.itemId
  && previous.className === next.className
  && previous.draggingClassName === next.draggingClassName
  && previous.externalTargetClassName === next.externalTargetClassName
  && previous.removeButtonClassName === next.removeButtonClassName
  && previous.onOpen === next.onOpen
  && previous.onRemove === next.onRemove
  && previous.onReplace === next.onReplace
  && previous.renderMedia === next.renderMedia
  && previous.disabled === next.disabled
  && previous.acceptMedia === next.acceptMedia);

export function MomentsImageGridEditor({
  images = [],
  itemIds,
  sensors,
  onReorder,
  onAdd,
  onReplace,
  onRemove,
  onOpen,
  onPick,
  renderMedia,
  maxItems = 9,
  acceptMedia = false,
  disabled = false,
  busy = false,
  className = "moments-editor-image-field",
  gridClassName = "moments-editor-image-grid",
  gridStyle,
  tileClassName = "moments-editor-image-tile",
  addClassName = "moments-editor-image-add",
  removeButtonClassName = "moments-editor-image-remove",
  draggingClassName = "is-dragging",
  externalTargetClassName = "is-external-drop-target",
  externalActiveClassName = "is-external-drag",
  label = "朋友圈图片",
  hint,
  addLabel = "添加图片",
  busyLabel = "正在打开访达…",
  showLabel = true,
  dropOnContainer = true,
}) {
  const ids = itemIds || momentsDragItemIds(images, { prefix: "moments-editor-image" });
  const remaining = Math.max(0, maxItems - images.length);
  const mediaDrop = useMomentsExternalMediaDrop(onAdd, disabled || !remaining || !acceptMedia);
  const imageDrop = useMomentsExternalImageDrop(onAdd, disabled || !remaining || acceptMedia);
  const drop = acceptMedia ? mediaDrop : imageDrop;
  const handleDragEnd = ({ active, over }) => {
    if (disabled || !over || active.id === over.id) return;
    const from = ids.indexOf(active.id);
    const to = ids.indexOf(over.id);
    if (from >= 0 && to >= 0) onReorder?.(from, to);
  };
  const grid = (
    <SortableContext items={ids} strategy={rectSortingStrategy}>
      <div className={gridClassName} style={{ "--moments-editor-grid-columns": MOMENTS_EDITOR_GRID_COLUMNS, ...gridStyle }}>
        {images.map((item, index) => <MomentsSortableMediaTile key={ids[index]} item={item} index={index} itemId={ids[index]} className={tileClassName} draggingClassName={draggingClassName} externalTargetClassName={externalTargetClassName} removeButtonClassName={removeButtonClassName} onOpen={onOpen} onRemove={disabled ? null : onRemove} onReplace={disabled ? null : onReplace} renderMedia={renderMedia} acceptMedia={acceptMedia} disabled={disabled} />)}
        {!disabled && remaining > 0 && <button type="button" className={`${addClassName} ${drop.isExternalDragActive ? externalActiveClassName : ""}`.trim()} onClick={onPick} disabled={busy} aria-label="添加朋友圈图片" {...drop.dropProps}><Plus size={22} /><span>{busy ? busyLabel : addLabel}</span></button>}
      </div>
    </SortableContext>
  );
  return (
    <div className={`${className} ${drop.isExternalDragActive ? externalActiveClassName : ""}`.trim()} {...(dropOnContainer ? drop.dropProps : {})}>
      {showLabel && <span>{label}<small>{hint ?? `${images.length}/${maxItems} · 拖动排序 · 可直接拖入；拖到已有图片可原位替换`}</small></span>}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        autoScroll={false}
        measuring={{ droppable: { strategy: MeasuringStrategy.BeforeDragging } }}
        onDragEnd={handleDragEnd}
      >{grid}</DndContext>
    </div>
  );
}

export function EditorField({ label, hint, actions, children, className = "field" }) {
  return (
    <label className={className || undefined}>
      <span>{label}{actions ? <em>{actions}</em> : hint !== undefined && hint !== "" && <small>{hint}</small>}</span>
      {children}
    </label>
  );
}

export function MomentsTextField({ value = "", onChange, rows = 5, label = "朋友圈配文", className = "field", variant = baseEditorVariant, actions }) {
  const tokens = { ...baseEditorVariant.tokens, ...(variant.tokens || {}) };
  const maxLength = tokens.textMaxLength;
  return (
    <EditorField label={label} hint={`${value.length}/${maxLength}`} actions={actions} className={className}>
      <textarea rows={rows} placeholder={tokens.textPlaceholder} maxLength={maxLength} value={value} onChange={(event) => onChange(event.target.value)} />
    </EditorField>
  );
}

export function MomentsLocationField({ value = "", onChange, icon, className = "field", wrapperClassName = "", variant = baseEditorVariant }) {
  const tokens = { ...baseEditorVariant.tokens, ...(variant.tokens || {}) };
  const input = <input placeholder={tokens.locationPlaceholder} value={value} onChange={(event) => onChange(event.target.value)} />;
  return <EditorField label="所在位置" className={className}>{wrapperClassName ? <div className={wrapperClassName}>{icon}{input}</div> : input}</EditorField>;
}

export function MomentsDateField({ value, onChange, label = "发布日期", className = "field", renderInput }) {
  return <EditorField label={label} className={className}>{renderInput ? renderInput({ value, onChange }) : <input type="date" value={value} onChange={(event) => onChange(event.target.value)} />}</EditorField>;
}

export function MomentsSelectField({ label, value, onChange, options, className = "field", formatOption = (option) => option.label }) {
  return (
    <EditorField label={label} className={className}>
      <select value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option.value} value={option.value}>{formatOption(option)}</option>)}</select>
    </EditorField>
  );
}

export function validateMomentsContent(post, variant = baseEditorVariant) {
  const errors = [];
  if (variant.capabilities?.timelineSeries && post?.layoutMode === "single-series") {
    if (String(post.text || "").trim()) errors.push("连续单图排版不能配文");
    if ((post.images || []).length !== 1) errors.push("连续单图排版每次必须发布 1 张图片");
  }
  if (!String(post?.text || "").trim() && !(post?.images || []).length) errors.push("请先添加图片或填写配文");
  return errors;
}
