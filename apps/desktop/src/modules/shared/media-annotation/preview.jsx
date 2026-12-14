import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { mediaSource, mediaTextLayerForSize, normalizeMediaAnnotationRecipe } from "./index.mjs";
import { TextAnnotationCanvas, useTextAnnotationFonts } from "../../creation-studio/runtime/modules/shared/text-annotation/index.jsx";
import { renderQuadPrivacyOverlay } from "./quad-renderer.js";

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
  if (showPrivacy && normalized.privacy.enabled !== false && normalized.privacy.regions.length) {
    // Filter the complete source image before applying viewport fitting. This
    // keeps the kernel/grid identical in the editor, lightbox and thumbnails,
    // and prevents contain letterboxing from becoming translucent blur input.
    const overlay = renderQuadPrivacyOverlay(image, {
      regions: normalized.privacy.regions,
      effectType: normalized.privacy.effect,
      intensity: normalized.privacy.intensity,
    });
    context.imageSmoothingEnabled = normalized.privacy.effect !== "pixelate";
    if (overlay) context.drawImage(overlay, offsetX, offsetY, fittedWidth, fittedHeight);
  }
}

export function PrivacyPreviewImage({ image, src, fallbackSrc = "", alt = "", className = "", style, fit = "cover", renderBase, showPrivacy = true, onContextMenu, children }) {
  const wrapperRef = useRef(null);
  const imageRef = useRef(null);
  const canvasRef = useRef(null);
  const [loaded, setLoaded] = useState(0);
  const [textBox, setTextBox] = useState(null);
  const textFonts = useTextAnnotationFonts();
  const recipe = image?.annotation;
  // Thumbnails are only display derivatives. Privacy sampling must always use
  // the same original pixels as the full-size editor, including after reload.
  const sourceSrc = recipe?.privacy?.regions?.length ? mediaSource(image) || fallbackSrc || src : src;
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
  }, [sourceSrc, fit, recipeKey, loaded, showPrivacy]);
  const textLayer = useMemo(() => {
    const layer = mediaTextLayerForSize(recipe, textBox?.width || 1, textBox?.height || 1);
    return { ...layer, items: layer.items.filter((item) => item.text.trim()) };
  }, [recipeKey, textBox?.width, textBox?.height]);
  const baseProps = { src: sourceSrc, fallbackSrc, alt, className: "privacy-preview-image-base" };
  return <span ref={wrapperRef} className={`morrow-privacy-preview-image ${className}`.trim()} style={{ ...style, "--morrow-image-fit": fit }} onContextMenu={onContextMenu}>
    {renderBase ? renderBase(baseProps) : <img ref={imageRef} src={sourceSrc} alt={alt} decoding="async" onLoad={(event) => { imageRef.current = event.currentTarget; setLoaded((value) => value + 1); }} onError={(event) => { if (fallbackSrc && fallbackSrc !== sourceSrc) event.currentTarget.src = fallbackSrc; }} />}
    {renderBase && <img ref={imageRef} src={sourceSrc} alt={alt} decoding="async" onLoad={(event) => { imageRef.current = event.currentTarget; setLoaded((value) => value + 1); }} onError={(event) => { if (fallbackSrc && fallbackSrc !== sourceSrc) event.currentTarget.src = fallbackSrc; }} aria-hidden="true" className="privacy-preview-image-measure" />}
    <canvas ref={canvasRef} className="morrow-privacy-preview-overlay" aria-hidden="true" />
    {textBox && <span className="media-preview-text-frame" style={{ left: textBox.left, top: textBox.top, width: textBox.width, height: textBox.height, transform: `scale(${textBox.scale})` }}>
      <TextAnnotationCanvas layer={textLayer} width={textBox.width} height={textBox.height} displayScale={textBox.scale} applyFontPreview={textFonts.applyPreview} />
    </span>}
    {children}
  </span>;
}
