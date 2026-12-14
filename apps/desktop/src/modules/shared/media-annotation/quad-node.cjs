'use strict';

let sharpRuntime = null;
let textFontRuntime = null;
let privacyRasterRuntime = null;
function sharp(input, options) {
  if (!sharpRuntime) sharpRuntime = require('sharp');
  return arguments.length ? sharpRuntime(input, options) : sharpRuntime;
}

function exactTextFont(annotation) {
  if (!textFontRuntime) textFontRuntime = require('@gravity/watermark-editor');
  try {
    return textFontRuntime.exactFontForSettings(annotation);
  } catch {
    return null;
  }
}

function clamp(value, min, max, fallback = min) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function rectangleQuad() {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

function normalizePoints(points) {
  const source = Array.isArray(points) && points.length === 4 ? points : rectangleQuad();
  return source.map((point, index) => ({
    x: clamp(point && point.x, 0, 1, rectangleQuad()[index].x),
    y: clamp(point && point.y, 0, 1, rectangleQuad()[index].y),
  }));
}

function privacyMaskSvg(regions, width, height) {
  // Separate opaque paths form one union. Overlapping regions must not apply
  // a second blur or compound partially transparent edge pixels.
  const seen = new Set();
  const paths = regions.map((region) => {
    const value = quadPixels(region.points, width, height).map((point) => `${point.x} ${point.y}`).join(' ');
    if (seen.has(value)) return '';
    seen.add(value);
    return `<path d="M ${value} Z" fill="#fff" fill-rule="evenodd"/>`;
  }).join('');
  return Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`);
}

function quadPixels(points, width, height) {
  return normalizePoints(points).map((point) => ({ x: point.x * width, y: point.y * height }));
}

function normalizedRegions(recipe) {
  const privacy = recipe && typeof recipe === 'object' ? recipe.privacy : null;
  return privacy && privacy.enabled !== false && Array.isArray(privacy.regions) ? privacy.regions : [];
}

async function privacyOverlay(source, regions, effect, intensity) {
  if (!privacyRasterRuntime) privacyRasterRuntime = import('./privacy-raster.mjs');
  const { createPrivacyRaster } = await privacyRasterRuntime;
  // The browser and export share the same full-image effect pixels. Region
  // dimensions only choose where that image is visible, never the strength.
  const raster = createPrivacyRaster(source, { effect, intensity });
  const effectBuffer = await sharp(Buffer.from(raster.data), {
    raw: { width: raster.width, height: raster.height, channels: 4 },
  }).resize({
    width: source.width,
    height: source.height,
    kernel: effect === 'pixelate' ? sharp().kernel.nearest : sharp().kernel.cubic,
  }).png().toBuffer();
  const mask = await sharp(privacyMaskSvg(regions, source.width, source.height)).png().toBuffer();
  const masked = await sharp(effectBuffer).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  return { input: masked, left: 0, top: 0 };
}

function escapeXml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));
}

function mappedTextAnnotations(recipe, width, height) {
  const recipeWidth = Math.max(1, Number(recipe.width) || width);
  const recipeHeight = Math.max(1, Number(recipe.height) || height);
  const scaleX = width / recipeWidth;
  const scaleY = height / recipeHeight;
  return (recipe.text || []).map((annotation) => ({
    ...annotation,
    x: !recipe.width && Number(annotation.x || 0) <= 1 ? Number(annotation.x || 0) * width : Number(annotation.x || 0) * scaleX,
    y: !recipe.height && Number(annotation.y || 0) <= 1 ? Number(annotation.y || 0) * height : Number(annotation.y || 0) * scaleY,
    fontSize: Math.max(1, Number(annotation.fontSize || recipeWidth * 0.045) * scaleX),
    strokeWidth: Math.max(0, Number(annotation.strokeWidth || 0) * scaleX),
    shadowOffset: Math.max(0, Number(annotation.shadowOffset || 0) * scaleX),
    shadowRadius: Math.max(0, Number(annotation.shadowRadius || 0) * scaleX),
  }));
}

async function textLineLayout(annotation, line, font, fontSize) {
  const letterSpacing = Number(annotation.letterSpacing || 0) * fontSize;
  if (font) {
    const run = font.layout(line);
    const scale = fontSize / font.unitsPerEm;
    let cursor = 0;
    const syntheticItalic = annotation.fontStyle === 'italic' && !font.italicAngle && !/italic|oblique/i.test(font.fullName || '');
    const glyphs = run.glyphs.map((glyph, index) => {
      const position = run.positions[index];
      const x = cursor + Number(position.xOffset || 0) * scale;
      const y = Number(position.yOffset || 0) * scale;
      cursor += Number(position.xAdvance || 0) * scale + letterSpacing;
      return `<g transform="translate(${x} ${-y}) scale(${scale} ${-scale})${syntheticItalic ? ' skewX(12)' : ''}"><path vector-effect="non-scaling-stroke" d="${glyph.path.toSVG()}"/></g>`;
    }).join('');
    return { width: Math.max(0, cursor), glyphs };
  }
  if (!line.trim()) return { width: line.length * (fontSize * .33 + letterSpacing), glyphs: null };
  const fontDescription = [annotation.fontFamily || 'Arial', annotation.fontStyle === 'italic' ? 'Italic' : '', Number(annotation.fontWeight || 400) >= 600 ? 'Bold' : '', fontSize].filter(Boolean).join(' ');
  const measured = await sharp({ text: {
    text: `<span letter_spacing="${Math.round(letterSpacing * 1024)}">${escapeXml(line)}</span>`,
    font: fontDescription,
    ...(annotation.fontPath ? { fontfile: annotation.fontPath } : {}),
    dpi: 72,
    rgba: true,
  } }).metadata();
  return { width: Number(measured.width || 0), glyphs: null };
}

async function textSvg(annotations, width, height) {
  const items = [];
  for (const [index, annotation] of (annotations || []).entries()) {
    if (!String(annotation?.text || '').trim()) continue;
    const fontSize = Math.max(1, Number(annotation.fontSize || width * 0.045));
    const lineHeight = fontSize * Math.max(.6, Number(annotation.lineSpacing || 1.28));
    const lines = String(annotation.text).replace(/\r\n?/g, '\n').split('\n');
    const requestedFont = exactTextFont(annotation);
    const hasEveryGlyph = requestedFont && [...annotation.text].every((character) => /\s/.test(character) || requestedFont.hasGlyphForCodePoint(character.codePointAt(0)));
    const font = hasEveryGlyph ? requestedFont : null;
    const layouts = await Promise.all(lines.map((line) => textLineLayout(annotation, line, font, fontSize)));
    const boxWidth = Math.max(0, ...layouts.map((layout) => layout.width));
    const boxHeight = lines.length * lineHeight;
    const ascent = font ? font.ascent / font.unitsPerEm * fontSize : fontSize * .8;
    const descent = font ? Math.abs(font.descent / font.unitsPerEm * fontSize) : fontSize * .2;
    const baseline = (lineHeight - ascent - descent) / 2 + ascent;
    const x = Number(annotation.x || 0);
    const y = Number(annotation.y || 0);
    const centerX = x + boxWidth / 2;
    const centerY = y + boxHeight / 2;
    const fontNames = [annotation.fontPostscriptName, annotation.fontFace, annotation.fontFamily, 'Arial'].filter(Boolean).map((name) => `'${String(name).replace(/'/g, "\\'")}'`).join(', ');
    const content = layouts.map((layout, lineIndex) => {
      const lineX = annotation.textAlign === 'center' ? (boxWidth - layout.width) / 2 : annotation.textAlign === 'right' ? boxWidth - layout.width : 0;
      const lineY = baseline + lineIndex * lineHeight;
      if (font) return `<g transform="translate(${lineX} ${lineY})">${layout.glyphs}</g>`;
      return `<text x="${lineX}" y="${lineY}" font-family="${escapeXml(fontNames)}" font-size="${fontSize}" font-weight="${Number(annotation.fontWeight || 400)}" font-style="${escapeXml(annotation.fontStyle || 'normal')}" letter-spacing="${Number(annotation.letterSpacing || 0) * fontSize}">${escapeXml(lines[lineIndex])}</text>`;
    }).join('');
    const filterId = `text-shadow-${index}`;
    const shadowOpacity = clamp(annotation.shadowOpacity, 0, 1, .45);
    const radians = Number(annotation.shadowAngle ?? 45) * Math.PI / 180;
    const distance = Number(annotation.shadowOffset || 0);
    const shadow = annotation.shadowEnabled === true && shadowOpacity > 0
      ? `<filter id="${filterId}" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur in="SourceAlpha" stdDeviation="${Number(annotation.shadowRadius || 0) / 8}" result="blur"/><feOffset in="blur" dx="${Math.cos(radians) * distance}" dy="${Math.sin(radians) * distance}" result="shadow-mask"/><feFlood flood-color="${escapeXml(annotation.shadowColor || '#000000')}" flood-opacity="${shadowOpacity}"/><feComposite operator="in" in2="shadow-mask"/></filter>`
      : '';
    const transform = `translate(${centerX} ${centerY}) rotate(${Number(annotation.rotation || 0)}) translate(${-boxWidth / 2} ${-boxHeight / 2})`;
    const strokeWidth = Math.max(0, Number(annotation.strokeWidth || 0)) * (annotation.strokeJoin === 'miter' ? 1 : 2);
    const shape = `<g fill="${escapeXml(annotation.color || '#ffffff')}" stroke="${escapeXml(annotation.strokeColor || '#000000')}" stroke-width="${strokeWidth}" stroke-linejoin="${annotation.strokeJoin === 'miter' ? 'miter' : 'round'}" paint-order="stroke fill">${content}</g>`;
    items.push(`<defs>${shadow}</defs><g transform="${transform}" opacity="${clamp(annotation.opacity, 0, 1, 1)}">${shadow ? `<g filter="url(#${filterId})">${shape}</g>` : ''}${shape}</g>`);
  }
  return items.length ? Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${items.join('')}</svg>`) : null;
}

async function renderMediaAnnotationBuffer(input, recipe = {}) {
  const normalized = recipe && typeof recipe === 'object' ? recipe : {};
  // Resolve dimensions after EXIF rotation has actually run. metadata() on a
  // pending rotate() still reports the encoded image's unrotated dimensions.
  const { data, info } = await sharp(input).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const baseBuffer = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const effect = normalized.privacy?.effect === 'pixelate' ? 'pixelate' : 'blur';
  const intensity = Number(normalized.privacy?.intensity || 12);
  const overlays = [];
  const regions = normalizedRegions(normalized);
  if (regions.length) overlays.push(await privacyOverlay({ data, width, height }, regions, effect, intensity));
  const textLayer = normalized.textVisible !== false ? await textSvg(mappedTextAnnotations(normalized, width, height), width, height) : null;
  if (textLayer) overlays.push({ input: textLayer, left: 0, top: 0 });
  let output = sharp(baseBuffer);
  if (overlays.length) output = output.composite(overlays);
  return { buffer: await output.png().toBuffer(), width, height };
}

module.exports = Object.freeze({ renderMediaAnnotationBuffer });
