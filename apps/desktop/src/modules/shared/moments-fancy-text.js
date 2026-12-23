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
