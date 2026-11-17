import { useEffect, useRef, useState } from "react";
import {
  TEXT_ALIGNMENTS,
  TEXT_STROKE_JOINS,
  textAnnotationLayerHasContent,
} from "./schema.js";
import {
  clampTextPosition,
  textAnnotationStyle,
} from "./renderer.js";

const DEFAULT_CANVAS_CLASSES = Object.freeze({
  layer: "gravity-text-layer",
  item: "gravity-text-annotation",
  selected: "is-selected",
  placeholder: "gravity-text-placeholder",
});

export function TextAnnotationCanvas({
  layer,
  selectedId,
  width = 430,
  height = 932,
  displayScale = 1,
  classNames = DEFAULT_CANVAS_CLASSES,
  applyFontPreview,
  onSelect,
  onUpdate,
}) {
  const classes = { ...DEFAULT_CANVAS_CLASSES, ...(classNames || {}) };
  if (layer?.previewVisible === false) return null;
  return (
    <div className={classes.layer}>
      {(layer?.items || []).map((annotation) => (
        <TextAnnotationItem
          key={annotation.id}
          annotation={annotation}
          selected={annotation.id === selectedId}
          width={width}
          height={height}
          displayScale={displayScale}
          classes={classes}
          applyFontPreview={applyFontPreview}
          onSelect={onSelect}
          onUpdate={onUpdate}
        />
      ))}
    </div>
  );
}

function TextAnnotationItem({
  annotation,
  selected,
  width,
  height,
  displayScale,
  classes,
  applyFontPreview,
  onSelect,
  onUpdate,
}) {
  const textRef = useRef(null);

  useEffect(() => {
    applyFontPreview?.(textRef.current, annotation);
  }, [
    annotation,
    applyFontPreview,
  ]);

  const beginMove = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect?.(annotation.id);
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = annotation.x;
    const originY = annotation.y;
    const target = event.currentTarget;
    target.focus({ preventScroll: true });
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      const next = clampTextPosition({
        x: originX + (moveEvent.clientX - startX) / Math.max(0.01, displayScale),
        y: originY + (moveEvent.clientY - startY) / Math.max(0.01, displayScale),
      }, { width, height });
      onUpdate?.(annotation.id, next);
    };
    const finish = (upEvent) => {
      if (target.hasPointerCapture(upEvent.pointerId)) target.releasePointerCapture(upEvent.pointerId);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
  };

  return (
    <div
      className={`${classes.item} ${selected ? classes.selected : ""}`}
      tabIndex={selected ? 0 : -1}
      aria-label={`文字图层：${annotation.text || "输入文字"}`}
      style={{
        left: annotation.x,
        top: annotation.y,
        transform: `rotate(${Number(annotation.rotation || 0)}deg)`,
        "--gravity-text-selection-offset": `${7 / Math.max(0.05, displayScale)}px`,
        "--gravity-text-selection-border": `${2 / Math.max(0.05, displayScale)}px`,
        outline: "none",
      }}
      onPointerDown={beginMove}
      onClick={(event) => event.stopPropagation()}
    >
      <span ref={textRef} style={textAnnotationStyle(annotation)}>
        {annotation.text || <em className={classes.placeholder}>输入文字</em>}
      </span>
    </div>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  onChange,
}) {
  return (
    <label className="gravity-text-range">
      <span>{label}</span><b>{value}{suffix}</b>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onInput={(event) => onChange?.(Number(event.currentTarget.value))}
      />
    </label>
  );
}

export function TextAnnotationControlPanel({
  layer,
  selectedId,
  width = 430,
  fontGroups = [],
  favoriteFonts = [],
  fontFaces = [],
  FontPickerComponent,
  applyFontPreview,
  recentColors = [],
  textPresets = [],
  onAdd,
  onUpdate,
  onDelete,
  onClear,
  onPreviewToggle,
  onFontFamilyChange,
  onFontFaceChange,
  onToggleFontFavorite,
  onRememberColor,
  onApplyPreset,
  onCreatePreset,
  onUpdatePreset,
  onRenamePreset,
  onDeletePreset,
}) {
  const selected = layer?.items?.find((item) => item.id === selectedId) || null;
  const [presetDialog, setPresetDialog] = useState(null);
  const [activeColorTarget, setActiveColorTarget] = useState("");
  useEffect(() => {
    setPresetDialog(null);
    setActiveColorTarget("");
  }, [selectedId]);
  useEffect(() => {
    if (!selectedId) return undefined;
    const handleDeleteKey = (event) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      const tagName = String(target?.tagName || "").toLowerCase();
      const isEditingText = tagName === "input"
        || tagName === "textarea"
        || tagName === "select"
        || target?.isContentEditable
        || target?.closest?.("[contenteditable='true']");
      if (isEditingText) return;
      event.preventDefault();
      event.stopPropagation();
      onDelete?.(selectedId);
    };
    window.addEventListener("keydown", handleDeleteKey, true);
    return () => window.removeEventListener("keydown", handleDeleteKey, true);
  }, [onDelete, selectedId]);
  const patch = (value) => selected && onUpdate?.(selected.id, value);
  const activePresetId = selected && textPresets.some((preset) => preset.id === selected.presetId)
    ? selected.presetId
    : "";
  const activeColor = activeColorTarget === "text"
    ? selected?.color
    : activeColorTarget === "stroke"
      ? selected?.strokeColor
      : "";
  const submitPresetDialog = () => {
    if (!selected || !presetDialog) return;
    const name = String(presetDialog.name || "").trim();
    if (!name) return;
    if (presetDialog.mode === "rename") onRenamePreset?.(selected.id, activePresetId, name);
    else onCreatePreset?.(selected.id, name);
    setPresetDialog(null);
  };
  return (
    <div
      className="gravity-text-panel"
      onPointerDownCapture={(event) => {
        if (!event.target.closest?.(".gravity-text-color-field, .gravity-text-recent-colors")) {
          setActiveColorTarget("");
        }
      }}
    >
      <div className="gravity-text-panel-heading">
        <strong>文字标注</strong>
        <button type="button" onClick={onAdd}>＋ 添加文字</button>
      </div>

      {!selected && <p>添加或选择一个文字图层后进行编辑。</p>}
      {selected && (
        <div className="gravity-text-controls">
          <section className="gravity-text-presets gravity-text-full" aria-label="文字预设">
            <label>文字预设
              <select
                value={activePresetId}
                onChange={(event) => onApplyPreset?.(selected.id, event.target.value)}
              >
                <option value="">未保存预设</option>
                {textPresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
              </select>
            </label>
            <div className="gravity-text-preset-actions">
              <button type="button" onClick={() => setPresetDialog({ mode: "create", name: "我的文字" })}>另存为</button>
              <button
                type="button"
                onClick={() => activePresetId
                  ? onUpdatePreset?.(selected.id, activePresetId)
                  : setPresetDialog({ mode: "create", name: "我的文字" })}
              >保存</button>
              <button
                type="button"
                disabled={!activePresetId}
                onClick={() => setPresetDialog({
                  mode: "rename",
                  name: textPresets.find((preset) => preset.id === activePresetId)?.name || "",
                })}
              >重命名</button>
              <button type="button" disabled={!activePresetId} onClick={() => onDeletePreset?.(selected.id, activePresetId)}>删除</button>
            </div>
            {presetDialog && (
              <div className="gravity-text-preset-dialog">
                <input
                  autoFocus
                  aria-label="文字预设名称"
                  value={presetDialog.name}
                  onChange={(event) => setPresetDialog({ ...presetDialog, name: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") submitPresetDialog();
                    if (event.key === "Escape") setPresetDialog(null);
                  }}
                />
                <button type="button" onClick={() => setPresetDialog(null)}>取消</button>
                <button type="button" disabled={!presetDialog.name.trim()} onClick={submitPresetDialog}>
                  {presetDialog.mode === "rename" ? "确认重命名" : "确认保存"}
                </button>
              </div>
            )}
          </section>
          <section className="gravity-text-section gravity-text-content-section gravity-text-full">
            <label>文字内容
              <textarea rows="3" value={selected.text} onChange={(event) => patch({ text: event.target.value })} />
            </label>
            <div className="gravity-text-segmented">
              {TEXT_ALIGNMENTS.map((alignment) => (
                <button
                  key={alignment}
                  className={selected.textAlign === alignment ? "is-active" : ""}
                  type="button"
                  onClick={() => patch({ textAlign: alignment })}
                >
                  {alignment === "left" ? "左对齐" : alignment === "center" ? "居中" : "右对齐"}
                </button>
              ))}
            </div>
          </section>

          <section className="gravity-text-section gravity-text-full">
            <h3>字体排版</h3>
            <div className="gravity-text-section-grid">
              <label className="gravity-text-full">字体
                {FontPickerComponent ? (
                  <FontPickerComponent
                    value={selected.fontFamily}
                    groups={fontGroups}
                    favorites={favoriteFonts}
                    applyPreview={applyFontPreview}
                    onChange={(fontFamily) => onFontFamilyChange?.(selected.id, fontFamily)}
                    onToggleFavorite={onToggleFontFavorite}
                  />
                ) : (
                  <select value={selected.fontFamily} onChange={(event) => onFontFamilyChange?.(selected.id, event.target.value)}>
                    {favoriteFonts.length > 0 && (
                      <optgroup label="收藏">
                        {favoriteFonts.map((font) => <option key={`favorite-${font}`} value={font}>{font}</option>)}
                      </optgroup>
                    )}
                    {fontGroups.map((group) => (
                      <optgroup key={group.id || group.label} label={group.label}>
                        {(group.fonts || []).map((font) => <option key={`${group.id || group.label}-${font}`} value={font}>{font}</option>)}
                      </optgroup>
                    ))}
                  </select>
                )}
              </label>
              <label className="gravity-text-full">字重
                <select
                  value={selected.fontPostscriptName || selected.fontFace}
                  onChange={(event) => onFontFaceChange?.(selected.id, event.target.value)}
                >
                  {fontFaces.map((face) => (
                    <option key={face.postscriptName || face.fullName} value={face.postscriptName || face.fullName}>
                      {face.label || face.fullName}
                    </option>
                  ))}
                </select>
              </label>
              <RangeField label="大小" value={Math.round(selected.fontSize)} min={10} max={Math.max(120, Math.round(width * 0.2))} onChange={(value) => patch({ fontSize: value })} />
              <RangeField label="不透明度" value={Math.round(selected.opacity * 100)} min={0} max={100} suffix="%" onChange={(value) => patch({ opacity: value / 100 })} />
              <RangeField label="字间距" value={selected.letterSpacing} min={-0.2} max={0.8} step={0.01} onChange={(value) => patch({ letterSpacing: value })} />
              <RangeField label="行间距" value={selected.lineSpacing} min={0.6} max={3} step={0.02} onChange={(value) => patch({ lineSpacing: value })} />
              <RangeField label="旋转" value={selected.rotation} min={-180} max={180} onChange={(value) => patch({ rotation: value })} />
            </div>
          </section>

          <section className="gravity-text-section gravity-text-full">
            <h3>颜色与描边</h3>
            <div className="gravity-text-section-grid">
              <label className={`gravity-text-color-field${activeColorTarget === "text" ? " is-active" : ""}`}>文字颜色
                <input
                  type="color"
                  value={selected.color}
                  onFocus={() => setActiveColorTarget("text")}
                  onClick={() => setActiveColorTarget("text")}
                  onChange={(event) => patch({ color: event.target.value })}
                />
              </label>
              <label className={`gravity-text-color-field${activeColorTarget === "stroke" ? " is-active" : ""}`}>描边颜色
                <input
                  type="color"
                  value={selected.strokeColor}
                  onFocus={() => setActiveColorTarget("stroke")}
                  onClick={() => setActiveColorTarget("stroke")}
                  onChange={(event) => patch({ strokeColor: event.target.value })}
                />
              </label>
              <div className="gravity-text-recent-colors gravity-text-full">
                <span>常用颜色</span>
                <div>
                  <button
                    type="button"
                    className="gravity-text-add-color"
                    aria-label="添加当前颜色"
                    title={activeColorTarget ? `收藏当前${activeColorTarget === "text" ? "文字" : "描边"}颜色` : "请先选择文字颜色或描边颜色"}
                    disabled={!activeColorTarget}
                    onClick={() => activeColor && onRememberColor?.(activeColor)}
                  >+</button>
                  {recentColors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`使用常用颜色 ${color}`}
                      title={color}
                      className={activeColor && activeColor.toLowerCase() === color.toLowerCase() ? "is-active" : ""}
                      style={{ backgroundColor: color }}
                      onClick={() => {
                        if (activeColorTarget === "text") patch({ color });
                        if (activeColorTarget === "stroke") patch({ strokeColor: color });
                      }}
                    />
                  ))}
                </div>
              </div>
              <RangeField label="描边宽度" value={selected.strokeWidth} min={0} max={16} step={0.5} onChange={(value) => patch({ strokeWidth: value })} />
              <div className="gravity-text-stroke-join gravity-text-full">
                <span>描边转角</span>
                <div>
                  {TEXT_STROKE_JOINS.map((join) => (
                    <button
                      key={join}
                      className={selected.strokeJoin === join ? "is-active" : ""}
                      type="button"
                      onClick={() => patch({ strokeJoin: join })}
                    >
                      {join === "round" ? "圆角" : "尖角"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="gravity-text-section gravity-text-shadow-section gravity-text-full">
            <label className="gravity-text-switch gravity-text-section-heading">
              <input type="checkbox" checked={selected.shadowEnabled} onChange={(event) => patch({ shadowEnabled: event.target.checked })} />
              阴影
            </label>
            {selected.shadowEnabled && (
              <div className="gravity-text-section-grid">
                <label>阴影颜色<input type="color" value={selected.shadowColor} onChange={(event) => patch({ shadowColor: event.target.value })} /></label>
                <RangeField label="不透明度" value={Math.round(selected.shadowOpacity * 100)} min={0} max={100} suffix="%" onChange={(value) => patch({ shadowOpacity: value / 100 })} />
                <RangeField label="距离" value={selected.shadowOffset} min={0} max={40} onChange={(value) => patch({ shadowOffset: value })} />
                <RangeField label="扩散" value={selected.shadowRadius} min={0} max={100} onChange={(value) => patch({ shadowRadius: value })} />
                <RangeField label="角度" value={selected.shadowAngle} min={-180} max={180} onChange={(value) => patch({ shadowAngle: value })} />
              </div>
            )}
          </section>
          <button className="gravity-text-delete gravity-text-full" type="button" onClick={() => onDelete?.(selected.id)}>删除文字图层</button>
        </div>
      )}

      <div className="gravity-text-layer-actions">
        <button type="button" onClick={onPreviewToggle}>{layer?.previewVisible === false ? "显示文字" : "隐藏文字"}</button>
        <button type="button" disabled={!textAnnotationLayerHasContent(layer)} onClick={onClear}>清除全部文字</button>
      </div>
    </div>
  );
}
