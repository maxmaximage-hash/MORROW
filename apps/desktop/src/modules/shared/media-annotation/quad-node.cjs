'use strict';

let sharpRuntime = null;
let textFontRuntime = null;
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

function polygonSvg(points, width, height) {
  const value = points.map((point) => `${Math.round(point.x)} ${Math.round(point.y)}`).join(' ');
  return Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><path d="M ${value} Z" fill="#fff"/></svg>`);
}

function quadPixels(points, width, height) {
  return normalizePoints(points).map((point) => ({ x: point.x * width, y: point.y * height }));
}

function bounds(points) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.max(left + 1, Math.ceil(Math.max(...xs)));
  const bottom = Math.max(top + 1, Math.ceil(Math.max(...ys)));
  return { left, top, width: right - left, height: bottom - top };
}

function mosaicGrid(width, height, intensity) {
  const strength = Math.max(2, Math.min(24, Math.round(Number(intensity) || 12)));
  const block = Math.max(4, strength);
  return {
    width: Math.max(1, Math.ceil(width / block)),
    height: Math.max(1, Math.ceil(height / block)),
  };
}

function normalizedRegions(recipe) {
  const privacy = recipe && typeof recipe === 'object' ? recipe.privacy : null;
  return privacy && privacy.enabled !== false && Array.isArray(privacy.regions) ? privacy.regions : [];
}

async function privacyPatch(base, region, effect, intensity, imageWidth, imageHeight) {
  const points = quadPixels(region.points, imageWidth, imageHeight);
  const box = bounds(points);
  const source = sharp(base).extract({ left: box.left, top: box.top, width: box.width, height: box.height }).ensureAlpha();
  let patch;
  if (effect === 'pixelate') {
    const grid = mosaicGrid(box.width, box.height, intensity);
    const reduced = await source.png().resize({ width: grid.width, height: grid.height, kernel: sharp().kernel.cubic }).png().toBuffer();
    patch = await sharp(reduced).resize({ width: box.width, height: box.height, kernel: sharp().kernel.nearest }).png().toBuffer();
  } else if (Number(intensity) >= 22) {
    patch = await source.resize({ width: 1, height: 1, kernel: sharp().kernel.cubic }).resize({ width: box.width, height: box.height, kernel: sharp().kernel.nearest }).png().toBuffer();
  } else {
    patch = await source.blur(Math.max(0.6, Number(intensity || 12) * 0.34)).png().toBuffer();
  }
  const localPoints = points.map((point) => ({ x: point.x - box.left, y: point.y - box.top }));
  const mask = await sharp(await sharp(polygonSvg(localPoints, box.width, box.height)).png().toBuffer())
    .resize({ width: box.width, height: box.height })
    .png()
    .toBuffer();
  const masked = await sharp(patch).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  return { input: masked, left: box.left, top: box.top };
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
  const baseImage = sharp(input).rotate().ensureAlpha();
  const metadata = await baseImage.metadata();
  const width = Number(metadata.width || 1);
  const height = Number(metadata.height || 1);
  const baseBuffer = await baseImage.png().toBuffer();
  const effect = normalized.privacy?.effect === 'pixelate' ? 'pixelate' : 'blur';
  const intensity = Number(normalized.privacy?.intensity || 12);
  const overlays = [];
  for (const region of normalizedRegions(normalized)) overlays.push(await privacyPatch(baseBuffer, region, effect, intensity, width, height));
  const textLayer = normalized.textVisible !== false ? await textSvg(mappedTextAnnotations(normalized, width, height), width, height) : null;
  if (textLayer) overlays.push({ input: textLayer, left: 0, top: 0 });
  let output = sharp(baseBuffer);
  if (overlays.length) output = output.composite(overlays);
  return { buffer: await output.png().toBuffer(), width, height };
}

module.exports = Object.freeze({ renderMediaAnnotationBuffer });
