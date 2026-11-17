'use strict';

function clamp(value, min, max, fallback = min) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function buildTextRenderRequest(annotation, canvasWidth) {
  const source = annotation && typeof annotation === 'object' ? annotation : {};
  const width = Math.max(1, Number(canvasWidth) || 1);
  const fontSize = clamp(source.fontSize, 10, Math.max(10, width), Math.max(22, width * 0.04));
  return {
    type: 'text',
    text: String(source.text != null ? source.text : ''),
    scale: fontSize * 3 / width,
    fontFamily: source.fontFamily || 'Arial',
    fontFace: source.fontFace || source.fontFamily || 'Arial',
    fontPostscriptName: source.fontPostscriptName || '',
    fontPath: source.fontPath || '',
    fontWeight: Number(source.fontWeight || 400),
    fontStyle: source.fontStyle || 'normal',
    letterSpacing: Number(source.letterSpacing || 0),
    lineSpacing: Number(source.lineSpacing || 1.28),
    textAlign: source.textAlign || 'left',
    color: source.color || '#ffffff',
    opacity: clamp(source.opacity, 0, 1, 1),
    strokeColor: source.strokeColor || '#000000',
    strokeWidth: clamp(source.strokeWidth, 0, 24, 0),
    strokeJoin: source.strokeJoin === 'miter' ? 'miter' : 'round',
    shadowEnabled: source.shadowEnabled === true,
    shadowColor: source.shadowColor || '#000000',
    shadowOpacity: clamp(source.shadowOpacity, 0, 1, 0.45),
    shadowOffset: clamp(source.shadowOffset, 0, 40, 2),
    shadowRadius: clamp(source.shadowRadius, 0, 100, 12),
    shadowAngle: clamp(source.shadowAngle, -180, 180, 45)
  };
}

async function renderTextAnnotationOverlays(annotations, {
  canvasWidth,
  canvasHeight,
  renderText,
  transformRenderedText
} = {}) {
  if (typeof renderText !== 'function') throw new Error('renderText adapter is required');
  const overlays = [];
  for (const annotation of annotations || []) {
    const request = buildTextRenderRequest(annotation, canvasWidth);
    if (!request.text) continue;
    let input = await renderText(request, canvasWidth);
    if (typeof transformRenderedText === 'function') {
      input = await transformRenderedText(input, {
        annotation,
        canvasWidth,
        canvasHeight
      });
    }
    overlays.push({
      input,
      left: Number(annotation.x || 0),
      top: Number(annotation.y || 0),
      rotation: Number(annotation.rotation || 0),
      annotation
    });
  }
  return overlays;
}

module.exports = Object.freeze({
  version: '1.0.0-rc.1',
  buildTextRenderRequest,
  renderTextAnnotationOverlays
});
