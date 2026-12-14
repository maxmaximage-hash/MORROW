import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPrivacyId } from "../../creation-studio/runtime/modules/shared/privacy-editor/index.jsx";
import {
  TextAnnotationCanvas,
  TextAnnotationControlPanel,
  createTextAnnotation,
  normalizeTextAnnotationLayer,
  useTextAnnotationFonts,
} from "../../creation-studio/runtime/modules/shared/text-annotation/index.jsx";
import { mediaTextLayerForSize, normalizeMediaAnnotationRecipe } from "./index.mjs";
import { renderQuadPrivacyOverlay, normalizeQuadPoints, quadBounds, rectangleQuad } from "./quad-renderer.js";
import { privacyRasterSize } from "./privacy-raster.mjs";

export { MEDIA_ANNOTATION_VERSION, mediaAnnotationFor, mediaAnnotationLayerOrder, mediaSource, normalizeMediaAnnotationMap, normalizeMediaAnnotationRecipe, patchMediaAnnotationMap, pruneMediaAnnotationMap, stableMediaIdentity } from "./index.mjs";

function pointsFromItem(item, width, height) {
  if (Array.isArray(item?.points) && item.points.length === 4) return item.points.map((point) => ({ x: Number(point.x), y: Number(point.y) }));
  return rectangleQuad(Number(item?.x || 0), Number(item?.y || 0), Number(item?.width || 0.2), Number(item?.height || 0.2)).map((point) => ({ x: point.x * width, y: point.y * height }));
}

function imagePrivacyLayer(recipe, width, height) {
  const normalized = normalizeMediaAnnotationRecipe(recipe);
  return normalizeQuadLayer({
    previewVisible: normalized.privacy.enabled !== false,
    manualEnabled: true,
    effectType: normalized.privacy.effect === "pixelate" ? "pixelate" : "blur",
    intensity: normalized.privacy.intensity,
    items: normalized.privacy.regions.map((item) => ({
      id: item.id,
      points: normalizeQuadPoints(item.points, rectangleQuad(item.x, item.y, item.width, item.height)).map((point) => ({ x: point.x * width, y: point.y * height })),
      order: item.order,
    })),
  }, { width, height });
}

function normalizeQuadLayer(value = {}, { width = 1000, height = 1000 } = {}) {
  const source = value && typeof value === "object" ? value : {};
  return {
    previewVisible: source.previewVisible !== false,
    effectType: source.effectType === "pixelate" ? "pixelate" : "blur",
    intensity: Math.max(2, Math.min(24, Number(source.intensity) || 12)),
    manualEnabled: source.manualEnabled !== false,
    items: Array.isArray(source.items) ? source.items.map((item, index) => ({
      id: item.id || `quad-${index + 1}`,
      points: pointsFromItem(item, width, height).map((point) => ({ x: Math.max(0, Math.min(width, Number(point.x) || 0)), y: Math.max(0, Math.min(height, Number(point.y) || 0)) })),
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : index,
    })).sort((left, right) => left.order - right.order) : [],
  };
}

function recipeFromLayers(recipe, privacyLayer, textLayer, width, height) {
  const normalized = normalizeMediaAnnotationRecipe(recipe);
  return normalizeMediaAnnotationRecipe({
    ...normalized,
    width,
    height,
    privacy: {
      ...normalized.privacy,
      enabled: privacyLayer.previewVisible !== false,
      effect: privacyLayer.effectType === "pixelate" ? "pixelate" : "blur",
      intensity: privacyLayer.intensity,
      regions: (privacyLayer.items || []).map((item) => {
        const points = pointsFromItem(item, width, height).map((point) => ({ x: point.x / width, y: point.y / height }));
        const bounds = quadBounds(points);
        return { ...item, points, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      }),
    },
    textVisible: textLayer.previewVisible !== false,
    text: (textLayer.items || []).map((item) => ({ ...item })),
    updatedAt: new Date().toISOString(),
  }, { mediaId: normalized.mediaId, sourceRef: normalized.sourceRef });
}

async function captureImageSource({ target, width, height }) {
  const rect = target?.getBoundingClientRect?.();
  if (!rect || rect.width < 1 || rect.height < 1) throw new Error("图片预览当前不可见");
  const image = target.querySelector("img");
  if (!image) throw new Error("图片预览当前不可见");
  if (!image.complete) await new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true });
    image.addEventListener("error", () => reject(new Error("图片读取失败")), { once: true });
  });
  await image.decode?.().catch(() => {});
  if (!image.naturalWidth || !image.naturalHeight) throw new Error("图片原像素读取失败");
  return image;
}

function logicalPoint(event, node, width, height) {
  const rect = node.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(width, (event.clientX - rect.left) * width / Math.max(1, rect.width))),
    y: Math.max(0, Math.min(height, (event.clientY - rect.top) * height / Math.max(1, rect.height))),
  };
}

function QuadPrivacyCanvas({ source, layer, width, height, style }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const size = privacyRasterSize(source?.naturalWidth || width, source?.naturalHeight || height);
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!source || layer.previewVisible === false) return;
    if (!(layer.items || []).length) return;
    const overlay = renderQuadPrivacyOverlay(source, {
      regions: layer.items.map((item) => ({ points: pointsFromItem(item, width, height).map((point) => ({ x: point.x / width, y: point.y / height })) })),
      effectType: layer.effectType,
      intensity: layer.intensity,
    });
    // Privacy pixels use the shared raster size; annotation/text coordinates
    // retain their existing logical dimensions and font sizing behavior.
    canvas.width = overlay.width;
    canvas.height = overlay.height;
    context.imageSmoothingEnabled = layer.effectType !== "pixelate";
    context.drawImage(overlay, 0, 0);
  }, [height, layer, source, width]);
  return <canvas ref={canvasRef} className="media-quad-privacy-canvas" style={{ ...style, imageRendering: layer.effectType === "pixelate" ? "pixelated" : "auto" }} aria-hidden="true" />;
}

function QuadPrivacyEditor({ layer, width, height, selectedId, onSelect, onAdd, onUpdate, style }) {
  const editorRef = useRef(null);
  const interactionRef = useRef(null);
  const drawingRef = useRef(null);
  const updateRef = useRef(onUpdate);
  const [draft, setDraft] = useState(null);

  useEffect(() => {
    updateRef.current = onUpdate;
  }, [onUpdate]);

  useEffect(() => {
    const move = (event) => {
      const session = interactionRef.current;
      if (!session) return;
      if ((session.input === "pointer" && event.type === "mousemove") || (session.input === "mouse" && event.type === "pointermove")) return;
      const point = logicalPoint(event, editorRef.current, width, height);
      const dx = point.x - session.start.x;
      const dy = point.y - session.start.y;
      const next = session.points.map((item) => ({ x: item.x, y: item.y }));
      if (session.mode === "corner") next[session.index] = point;
      else next.forEach((item) => { item.x = Math.max(0, Math.min(width, item.x + dx)); item.y = Math.max(0, Math.min(height, item.y + dy)); });
      updateRef.current(session.id, { points: next });
      session.points = next;
      session.start = point;
    };
    const finish = (event) => {
      const session = interactionRef.current;
      if (session && ((session.input === "pointer" && event.type === "mouseup") || (session.input === "mouse" && event.type === "pointerup"))) return;
      interactionRef.current = null;
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("mousemove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("mouseup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("mouseup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
    };
  }, [height, width]);

  const beginDraw = (event) => {
    // Polygon/handle handlers stop propagation before this callback, so the
    // draw surface can accept events from the underlying image, SVG, or the
    // editor root without depending on a particular hit-test target.
    if (event.button !== 0 || drawingRef.current) return;
    const input = event.type === "mousedown" ? "mouse" : "pointer";
    drawingRef.current = input;
    const start = logicalPoint(event, editorRef.current, width, height);
    setDraft({ start, current: start });
    const move = (moveEvent) => setDraft((current) => current ? { ...current, current: logicalPoint(moveEvent, editorRef.current, width, height) } : current);
    const finish = (upEvent) => {
      if ((input === "pointer" && upEvent.type === "mouseup") || (input === "mouse" && upEvent.type === "pointerup")) return;
      const point = logicalPoint(upEvent, editorRef.current, width, height);
      const x = Math.min(start.x, point.x);
      const y = Math.min(start.y, point.y);
      const w = Math.abs(point.x - start.x);
      const h = Math.abs(point.y - start.y);
      if (w >= 12 && h >= 12) onAdd({ points: rectangleQuad(x / width, y / height, w / width, h / height) });
      setDraft(null);
      drawingRef.current = null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("mouseup", finish, true);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("mousemove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("mouseup", finish, true);
  };

  const beginMove = (event, item, mode = "move", index = 0) => {
    event.stopPropagation();
    event.preventDefault();
    if (event.button !== 0 || interactionRef.current) return;
    onSelect(item.id);
    interactionRef.current = {
      id: item.id,
      mode,
      index,
      points: pointsFromItem(item, width, height),
      start: logicalPoint(event, editorRef.current, width, height),
      input: event.type === "mousedown" ? "mouse" : "pointer",
    };
  };

  const draftPoints = draft ? rectangleQuad(
    Math.min(draft.start.x, draft.current.x) / width,
    Math.min(draft.start.y, draft.current.y) / height,
    Math.abs(draft.current.x - draft.start.x) / width,
    Math.abs(draft.current.y - draft.start.y) / height,
  ) : null;
  return <div ref={editorRef} className="media-quad-privacy-editor" style={style} onPointerDown={beginDraw} onMouseDown={beginDraw}>
    <svg className="media-quad-privacy-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {(layer.items || []).map((item) => {
        const points = pointsFromItem(item, width, height);
        return <polygon key={item.id} points={points.map((point) => `${point.x},${point.y}`).join(" ")} className={item.id === selectedId ? "is-selected" : ""} onPointerDown={(event) => beginMove(event, item)} onMouseDown={(event) => beginMove(event, item)} />;
      })}
      {draftPoints && <polygon points={draftPoints.map((point) => `${point.x * width},${point.y * height}`).join(" ")} className="is-draft" />}
    </svg>
    {(layer.items || []).map((item) => pointsFromItem(item, width, height).map((point, index) => <button key={`${item.id}-${index}`} type="button" className={`media-quad-handle${item.id === selectedId ? " is-selected" : ""}`} style={{ left: `${point.x / width * 100}%`, top: `${point.y / height * 100}%` }} aria-label={`调整打码区域${index + 1}号角`} onPointerDown={(event) => beginMove(event, item, "corner", index)} onMouseDown={(event) => beginMove(event, item, "corner", index)} />))}
  </div>;
}

function QuadPrivacyPanel({ layer, selectedId, mode, onModeChange, onClose, onChange, onDelete, onClear }) {
  return <div className="media-annotation-panel-inner">
    <div className="media-annotation-panel-heading"><span><strong>图片打码</strong><small>四角自由变形 · 预览即导出</small></span><button type="button" aria-label="关闭图片打码" onClick={onClose}>×</button></div>
    <div className="media-annotation-mode-tabs"><button type="button" className={mode === "privacy" ? "is-active" : ""} onClick={() => onModeChange("privacy")}>打码</button><button type="button" className={mode === "text" ? "is-active" : ""} onClick={() => onModeChange("text")}>文字</button></div>
    {mode === "privacy" && <>
      <section className="media-annotation-panel-section"><label>打码总开关</label><button type="button" className={`media-annotation-toggle ${layer.previewVisible ? "is-active" : ""}`} onClick={() => onChange({ previewVisible: !layer.previewVisible })}>{layer.previewVisible ? "预览显示" : "预览隐藏"}</button></section>
      <section className="media-annotation-panel-section"><label>显示效果</label><div className="media-annotation-effect-tabs"><button type="button" className={layer.effectType === "blur" ? "is-active" : ""} onClick={() => onChange({ effectType: "blur" })}>模糊</button><button type="button" className={layer.effectType === "pixelate" ? "is-active" : ""} onClick={() => onChange({ effectType: "pixelate" })}>马赛克</button></div><label className="media-annotation-intensity"><span>强度</span><b>{layer.intensity}</b><input type="range" min="2" max="24" value={layer.intensity} onInput={(event) => onChange({ intensity: Number(event.currentTarget.value) })} /></label></section>
      <section className="media-annotation-panel-section"><label>操作提示</label><p className="media-annotation-help">在图片上拖出初始矩形，再拖动四个蓝色角点，把区域变成任意四边形。移动、调整和删除都会立即保存，点击右上角关闭即可退出。</p><button type="button" disabled={!selectedId} onClick={() => onDelete(selectedId)}>删除所选区域</button><button type="button" className="danger" disabled={!layer.items.length} onClick={onClear}>清除全部区域</button></section>
    </>}
  </div>;
}

export function MediaAnnotationEditor({ src, recipe, onChange, onClose }) {
  const normalized = useMemo(() => normalizeMediaAnnotationRecipe(recipe), [recipe]);
  const [dimensions, setDimensions] = useState({ width: 1000, height: 1000 });
  const [source, setSource] = useState({ src: "", image: null });
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [selectedTextId, setSelectedTextId] = useState("");
  const [mode, setMode] = useState("privacy");
  const [privacyLayer, setPrivacyLayer] = useState(() => imagePrivacyLayer(normalized, 1000, 1000));
  const [textLayer, setTextLayer] = useState(() => normalizeTextAnnotationLayer(mediaTextLayerForSize(normalized, 1000, 1000), { width: 1000, height: 1000 }));
  const [fitBox, setFitBox] = useState({ left: 0, top: 0, width: 1000, height: 1000 });
  const targetRef = useRef(null);
  const textFonts = useTextAnnotationFonts();

  const changeMode = (nextMode) => {
    setSelectedId("");
    setSelectedTextId("");
    setMode(nextMode);
    if (nextMode === "text" && textLayer.previewVisible === false) {
      commit(privacyLayer, { ...textLayer, previewVisible: true });
    }
  };

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const width = Math.max(1, Math.min(1600, image.naturalWidth || 1000));
      const height = Math.max(1, Math.round(width * (image.naturalHeight || 1000) / Math.max(1, image.naturalWidth || 1000)));
      setDimensions({ width, height });
      setPrivacyLayer(imagePrivacyLayer(normalized, width, height));
      setTextLayer(normalizeTextAnnotationLayer(mediaTextLayerForSize(normalized, width, height), { width, height }));
      setSelectedId("");
      setSelectedTextId("");
    };
    image.onerror = () => setError("图片读取失败");
    image.src = src;
  }, [normalized.mediaId, src]);

  useEffect(() => {
    let cancelled = false;
    if (!targetRef.current) return undefined;
    setSource(null);
    captureImageSource({ target: targetRef.current, width: dimensions.width, height: dimensions.height })
      .then((image) => {
        if (!cancelled) setSource({ src, image });
      })
      .catch((nextError) => { if (!cancelled) setError(nextError.message || "图片原像素捕获失败"); });
    return () => { cancelled = true; };
  }, [dimensions.height, dimensions.width, src]);

  useLayoutEffect(() => {
    const target = targetRef.current;
    if (!target) return undefined;
    const update = () => {
      const targetWidth = Math.max(1, target.clientWidth);
      const targetHeight = Math.max(1, target.clientHeight);
      const scale = Math.min(targetWidth / Math.max(1, dimensions.width), targetHeight / Math.max(1, dimensions.height));
      const contentWidth = dimensions.width * scale;
      const contentHeight = dimensions.height * scale;
      setFitBox({
        left: (targetWidth - contentWidth) / 2,
        top: (targetHeight - contentHeight) / 2,
        width: contentWidth,
        height: contentHeight,
      });
    };
    update();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    observer?.observe(target);
    return () => observer?.disconnect();
  }, [dimensions]);

  const commit = (nextPrivacy = privacyLayer, nextText = textLayer) => {
    setPrivacyLayer(nextPrivacy);
    setTextLayer(nextText);
    onChange?.(recipeFromLayers(normalized, nextPrivacy, nextText, dimensions.width, dimensions.height));
  };
  const updatePrivacy = (patch) => commit(normalizeQuadLayer({ ...privacyLayer, ...patch }, { width: dimensions.width, height: dimensions.height }), textLayer);
  const addPrivacy = (item) => {
    const nextItem = {
      ...item,
      id: createPrivacyId(),
      order: privacyLayer.items.length,
      points: Array.isArray(item?.points)
        ? item.points.map((point) => ({ x: Number(point.x) * dimensions.width, y: Number(point.y) * dimensions.height }))
        : item.points,
    };
    commit({ ...privacyLayer, previewVisible: true, items: [...privacyLayer.items, nextItem] }, textLayer);
    setSelectedId(nextItem.id);
  };
  const updatePrivacyItem = (itemId, patch) => {
    if (!patch) {
      commit({ ...privacyLayer, items: privacyLayer.items.filter((item) => item.id !== itemId) }, textLayer);
      return;
    }
    commit(normalizeQuadLayer({ ...privacyLayer, items: privacyLayer.items.map((item) => item.id === itemId ? { ...item, ...patch } : item) }, { width: dimensions.width, height: dimensions.height }), textLayer);
  };
  const updateText = (itemId, patch) => commit(privacyLayer, normalizeTextAnnotationLayer({ ...textLayer, items: textLayer.items.map((item) => item.id === itemId ? { ...item, ...patch } : item) }, { width: dimensions.width, height: dimensions.height }));
  const addText = () => {
    const base = createTextAnnotation({ width: dimensions.width, height: dimensions.height, order: textLayer.items.length });
    const next = { ...base, ...textFonts.patchForFamily(base.fontFamily) };
    commit(privacyLayer, normalizeTextAnnotationLayer({ ...textLayer, previewVisible: true, items: [...textLayer.items, next] }, { width: dimensions.width, height: dimensions.height }));
    setSelectedTextId(next.id);
  };
  const deleteText = (itemId) => {
    commit(privacyLayer, normalizeTextAnnotationLayer({ ...textLayer, items: textLayer.items.filter((item) => item.id !== itemId) }, dimensions));
    if (selectedTextId === itemId) setSelectedTextId("");
  };
  const displayScale = fitBox.width / Math.max(1, dimensions.width);
  return <div className="media-annotation-editor" role="dialog" aria-label="图片打码编辑">
    <div className="media-annotation-workspace">
      <div ref={targetRef} className="media-annotation-preview" onClick={(event) => event.stopPropagation()}>
        <div className="media-annotation-image-stage" style={{ width: fitBox.width, height: fitBox.height }}>
          <img src={src} alt="打码预览" />
          <QuadPrivacyCanvas source={source?.src === src ? source.image : null} layer={privacyLayer} width={dimensions.width} height={dimensions.height} style={{ left: 0, top: 0, width: "100%", height: "100%" }} />
          {mode === "privacy" && <QuadPrivacyEditor layer={privacyLayer} width={dimensions.width} height={dimensions.height} selectedId={selectedId} onSelect={setSelectedId} onAdd={addPrivacy} onUpdate={updatePrivacyItem} style={{ left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "auto" }} />}
          <div className="media-text-layer-frame" style={{ left: 0, top: 0, width: dimensions.width, height: dimensions.height, transform: `scale(${displayScale})` }}>
            <TextAnnotationCanvas
              layer={textLayer}
              selectedId={mode === "text" ? selectedTextId : ""}
              width={dimensions.width}
              height={dimensions.height}
              displayScale={displayScale}
              classNames={{
                layer: `gravity-text-layer media-text-layer${mode === "text" ? " is-editing" : ""}`,
                item: "gravity-text-annotation",
                selected: "is-selected",
                placeholder: "gravity-text-placeholder media-text-placeholder",
              }}
              onSelect={mode === "text" ? setSelectedTextId : undefined}
              onUpdate={mode === "text" ? updateText : undefined}
              applyFontPreview={textFonts.applyPreview}
            />
          </div>
        </div>
      </div>
      {mode === "privacy" ? <QuadPrivacyPanel
        layer={privacyLayer}
        selectedId={selectedId}
        mode={mode}
        onModeChange={changeMode}
        onClose={onClose}
        onChange={updatePrivacy}
        onDelete={(itemId) => { updatePrivacyItem(itemId, null); setSelectedId(""); }}
        onClear={() => { updatePrivacy({ items: [] }); setSelectedId(""); }}
      /> : <div className="media-annotation-text-panel">
        <button className="chat-text-panel-close" type="button" aria-label="关闭图片标注" onClick={onClose}>×</button>
        <div className="media-annotation-mode-tabs">
          <button type="button" onClick={() => changeMode("privacy")}>打码</button>
          <button type="button" className="is-active">文字</button>
        </div>
        <TextAnnotationControlPanel
          layer={textLayer}
          selectedId={selectedTextId}
          width={dimensions.width}
          fontGroups={textFonts.fontGroups}
          favoriteFonts={textFonts.favoriteFonts}
          recentColors={textFonts.recentColors}
          textPresets={textFonts.textPresets}
          applyFontPreview={textFonts.applyPreview}
          fontFaces={textFonts.facesFor(textLayer.items.find((item) => item.id === selectedTextId)?.fontFamily)}
          onAdd={addText}
          onUpdate={updateText}
          onDelete={deleteText}
          onClear={() => { commit(privacyLayer, { ...textLayer, items: [] }); setSelectedTextId(""); }}
          onPreviewToggle={() => commit(privacyLayer, { ...textLayer, previewVisible: !textLayer.previewVisible })}
          onToggleFontFavorite={textFonts.toggleFavorite}
          onRememberColor={textFonts.rememberColor}
          onApplyPreset={(itemId, presetId) => updateText(itemId, textFonts.patchForPreset(presetId))}
          onCreatePreset={(itemId, name) => {
            const annotation = textLayer.items.find((item) => item.id === itemId);
            if (!annotation) return;
            const preset = textFonts.saveAsPreset(annotation, name);
            if (preset) updateText(itemId, { presetId: preset.id });
          }}
          onUpdatePreset={(itemId, presetId) => {
            const annotation = textLayer.items.find((item) => item.id === itemId);
            if (annotation) textFonts.savePreset(presetId, annotation);
          }}
          onRenamePreset={(_itemId, presetId, name) => textFonts.renamePreset(presetId, name)}
          onDeletePreset={(itemId, presetId) => {
            textFonts.removePreset(presetId);
            updateText(itemId, { presetId: "" });
          }}
          onFontFamilyChange={(itemId, fontFamily) => updateText(itemId, textFonts.patchForFamily(fontFamily))}
          onFontFaceChange={(itemId, face) => {
            const annotation = textLayer.items.find((item) => item.id === itemId);
            updateText(itemId, textFonts.patchForFace(annotation?.fontFamily, face));
          }}
        />
      </div>}
    </div>
    {error ? <small className="media-annotation-error">{error}</small> : <small>每张 JPG 独立保存四边形打码和文字图层，发布归集会使用当前画面。</small>}
  </div>;
}
