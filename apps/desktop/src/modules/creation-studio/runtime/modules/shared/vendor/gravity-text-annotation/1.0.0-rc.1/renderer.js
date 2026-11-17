export function clampTextPosition(position, {
  width = 430,
  height = 932,
} = {}) {
  return {
    x: Math.max(0, Math.min(width, Number(position?.x) || 0)),
    y: Math.max(0, Math.min(height, Number(position?.y) || 0)),
  };
}

export function textAnnotationShadow(annotation) {
  if (!annotation?.shadowEnabled) return "none";
  const radians = Number(annotation.shadowAngle || 0) * Math.PI / 180;
  const offset = Number(annotation.shadowOffset || 0);
  const x = Math.cos(radians) * offset;
  const y = Math.sin(radians) * offset;
  const color = annotation.shadowColor || "#000000";
  const opacity = Math.max(0, Math.min(1, Number(annotation.shadowOpacity ?? 0.45)));
  if (opacity <= 0) return "none";
  const blur = Number(annotation.shadowRadius || 0) / 4;
  const alphaColor = opacity >= 0.999
    ? color
    : `${color}${Math.round(opacity * 255).toString(16).padStart(2, "0")}`;
  // Opacity controls only the shadow color alpha. Blur must remain the sole
  // source of edge softness; adding an opaque zero-blur copy creates a sharp
  // duplicate glyph when the shadow is set to 100%.
  return `${x}px ${y}px ${blur}px ${alphaColor}`;
}

export function roundTextStrokeShadows(annotation) {
  const width = Math.max(0, Math.min(24, Number(annotation?.strokeWidth || 0)));
  if (!width || annotation?.strokeJoin !== "round") return [];
  const color = annotation?.strokeColor || "#000000";
  const radialStep = Math.max(0.8, width / 12);
  const shadows = [];
  for (let radius = radialStep; radius <= width + radialStep * 0.5; radius += radialStep) {
    const circumference = Math.PI * 2 * radius;
    const segments = Math.max(12, Math.min(48, Math.ceil(circumference / Math.max(1.2, radialStep * 1.2))));
    for (let index = 0; index < segments; index += 1) {
      const angle = index * Math.PI * 2 / segments;
      const x = Math.cos(angle) * Math.min(radius, width);
      const y = Math.sin(angle) * Math.min(radius, width);
      shadows.push(`${x.toFixed(2)}px ${y.toFixed(2)}px 0 ${color}`);
    }
  }
  return shadows;
}

export function textAnnotationCompositeShadow(annotation) {
  const shadows = roundTextStrokeShadows(annotation);
  const dropShadow = textAnnotationShadow(annotation);
  if (dropShadow !== "none") shadows.push(dropShadow);
  return shadows.length ? shadows.join(", ") : "none";
}

export function textAnnotationStyle(annotation) {
  const fontSize = Number(annotation?.fontSize || 24);
  return {
    color: annotation?.color || "#ffffff",
    opacity: Number(annotation?.opacity ?? 1),
    fontFamily: annotation?.fontFamily || "PingFang SC",
    fontSize,
    fontWeight: Number(annotation?.fontWeight || 400),
    fontStyle: annotation?.fontStyle || "normal",
    letterSpacing: `${fontSize * Number(annotation?.letterSpacing || 0)}px`,
    lineHeight: Number(annotation?.lineSpacing || 1.28),
    textAlign: annotation?.textAlign || "left",
    WebkitTextStroke: annotation?.strokeJoin === "round"
      ? "0 transparent"
      : `${Number(annotation?.strokeWidth || 0)}px ${annotation?.strokeColor || "#000000"}`,
    paintOrder: "stroke fill",
    textShadow: textAnnotationCompositeShadow(annotation),
  };
}

export function buildTextRenderRequest(annotation, canvasWidth) {
  const width = Math.max(1, Number(canvasWidth) || 1);
  const fontSize = Math.max(10, Number(annotation?.fontSize || Math.max(22, width * 0.04)));
  return {
    type: "text",
    text: String(annotation?.text || ""),
    scale: fontSize * 3 / width,
    fontFamily: annotation?.fontFamily || "Arial",
    fontFace: annotation?.fontFace || annotation?.fontFamily || "Arial",
    fontPostscriptName: annotation?.fontPostscriptName || "",
    fontPath: annotation?.fontPath || "",
    fontWeight: Number(annotation?.fontWeight || 400),
    fontStyle: annotation?.fontStyle || "normal",
    letterSpacing: Number(annotation?.letterSpacing || 0),
    lineSpacing: Number(annotation?.lineSpacing || 1.28),
    textAlign: annotation?.textAlign || "left",
    color: annotation?.color || "#ffffff",
    opacity: Math.max(0, Math.min(1, Number(annotation?.opacity ?? 1))),
    strokeColor: annotation?.strokeColor || "#000000",
    strokeWidth: Math.max(0, Math.min(24, Number(annotation?.strokeWidth || 0))),
    strokeJoin: annotation?.strokeJoin === "miter" ? "miter" : "round",
    shadowEnabled: annotation?.shadowEnabled === true,
    shadowColor: annotation?.shadowColor || "#000000",
    shadowOpacity: Math.max(0, Math.min(1, Number(annotation?.shadowOpacity ?? 0.45))),
    shadowOffset: Math.max(0, Math.min(40, Number(annotation?.shadowOffset || 0))),
    shadowRadius: Math.max(0, Math.min(100, Number(annotation?.shadowRadius || 0))),
    shadowAngle: Math.max(-180, Math.min(180, Number(annotation?.shadowAngle || 0))),
  };
}
