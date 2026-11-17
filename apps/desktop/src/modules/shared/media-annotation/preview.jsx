import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { mediaTextLayerForSize, normalizeMediaAnnotationRecipe } from "./index.mjs";
import { TextAnnotationCanvas, useTextAnnotationFonts } from "../../creation-studio/runtime/modules/shared/text-annotation/index.jsx";
import { drawQuadPrivacyEffect, normalizeQuadPoints, rectangleQuad } from "./quad-renderer.js";

function pointsForRegion(region, width, height) {
  const fallback = rectangleQuad(region.x || 0, region.y || 0, region.width || .2, region.height || .2);
  return normalizeQuadPoints(region.points, fallback).map((point) => ({ x: point.x * width, y: point.y * height }));
}

function drawRecipe(canvas, image, recipe, fit = "cover", showPrivacy = true) {
  const width = Math.max(1, canvas.clientWidth || canvas.width || 1);
  const height = Math.max(1, canvas.clientHeight || canvas.height || 1);
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  const normalized = normalizeMediaAnnotationRecipe(recipe);
  if (!image?.naturalWidth || !image?.naturalHeight) return;
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const scale = fit === "contain" ? Math.min(width / sourceWidth, height / sourceHeight) : Math.max(width / sourceWidth, height / sourceHeight);
  const fittedWidth = sourceWidth * scale;
  const fittedHeight = sourceHeight * scale;
  const offsetX = (width - fittedWidth) / 2;
  const offsetY = (height - fittedHeight) / 2;
  const sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = width;
  sourceCanvas.height = height;
  const sourceContext = sourceCanvas.getContext("2d");
  if (!sourceContext) return;
  sourceContext.drawImage(image, offsetX, offsetY, fittedWidth, fittedHeight);
  if (showPrivacy && normalized.privacy.enabled !== false) {
    normalized.privacy.regions.forEach((region) => {
      const renderedPoints = pointsForRegion(region, sourceWidth, sourceHeight).map((point) => ({ x: offsetX + point.x * scale, y: offsetY + point.y * scale }));
      drawQuadPrivacyEffect(context, sourceCanvas, {
        sourceWidth: width,
        sourceHeight: height,
        destinationWidth: width,
        destinationHeight: height,
        points: renderedPoints.map((point) => ({ x: point.x / width, y: point.y / height })),
        effectType: normalized.privacy.effect,
        intensity: normalized.privacy.intensity,
      });
    });
  }
}

export function PrivacyPreviewImage({ image, src, fallbackSrc = "", alt = "", className = "", style, fit = "cover", renderBase, showPrivacy = true }) {
  const wrapperRef = useRef(null);
  const imageRef = useRef(null);
  const canvasRef = useRef(null);
  const [loaded, setLoaded] = useState(0);
  const [textBox, setTextBox] = useState(null);
  const textFonts = useTextAnnotationFonts();
  const recipe = image?.annotation;
  const recipeKey = JSON.stringify(recipe || {});
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return undefined;
    const redraw = () => {
      if (canvasRef.current) drawRecipe(canvasRef.current, imageRef.current, recipe, fit, showPrivacy);
      const source = imageRef.current;
      if (!source?.complete || !source.naturalWidth || !source.naturalHeight) return;
      const width = wrapper.clientWidth;
      const height = wrapper.clientHeight;
      const fittedScale = fit === "contain"
        ? Math.min(width / source.naturalWidth, height / source.naturalHeight)
        : Math.max(width / source.naturalWidth, height / source.naturalHeight);
      const logicalWidth = recipe?.width || source.naturalWidth;
      const logicalHeight = recipe?.height || source.naturalHeight;
      const fittedWidth = source.naturalWidth * fittedScale;
      const fittedHeight = source.naturalHeight * fittedScale;
      setTextBox({
        width: logicalWidth,
        height: logicalHeight,
        left: (width - fittedWidth) / 2,
        top: (height - fittedHeight) / 2,
        scale: fittedWidth / logicalWidth,
      });
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [src, fit, recipeKey, loaded, showPrivacy]);
  const textLayer = useMemo(() => {
    const layer = mediaTextLayerForSize(recipe, textBox?.width || 1, textBox?.height || 1);
    return { ...layer, items: layer.items.filter((item) => item.text.trim()) };
  }, [recipeKey, textBox?.width, textBox?.height]);
  const baseProps = { src, fallbackSrc, alt, className: "privacy-preview-image-base" };
  return <span ref={wrapperRef} className={`morrow-privacy-preview-image ${className}`.trim()} style={{ ...style, "--morrow-image-fit": fit }}>
    {renderBase ? renderBase(baseProps) : <img ref={imageRef} src={src} alt={alt} decoding="async" onLoad={(event) => { imageRef.current = event.currentTarget; setLoaded((value) => value + 1); }} onError={(event) => { if (fallbackSrc && fallbackSrc !== src) event.currentTarget.src = fallbackSrc; }} />}
    {renderBase && <img ref={imageRef} src={src} alt={alt} decoding="async" onLoad={(event) => { imageRef.current = event.currentTarget; setLoaded((value) => value + 1); }} onError={(event) => { if (fallbackSrc && fallbackSrc !== src) event.currentTarget.src = fallbackSrc; }} aria-hidden="true" className="privacy-preview-image-measure" />}
    <canvas ref={canvasRef} className="morrow-privacy-preview-overlay" aria-hidden="true" />
    {textBox && <span className="media-preview-text-frame" style={{ left: textBox.left, top: textBox.top, width: textBox.width, height: textBox.height, transform: `scale(${textBox.scale})` }}>
      <TextAnnotationCanvas layer={textLayer} width={textBox.width} height={textBox.height} displayScale={textBox.scale} applyFontPreview={textFonts.applyPreview} />
    </span>}
  </span>;
}
