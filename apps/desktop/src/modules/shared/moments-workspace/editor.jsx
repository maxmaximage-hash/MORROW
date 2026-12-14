import { MOMENTS_IMAGE_ACCEPT, MOMENTS_MEDIA_ACCEPT } from "../media/live-photo-client.mjs";
import { useRef, useState } from "react";
import { BookOpenText } from "@phosphor-icons/react";
import { CaptionLibraryDialog } from "../caption-library/index.jsx";
import "./editor.css";
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import {
  baseEditorVariant,
  MOMENTS_VISIBILITY_OPTIONS,
  MomentsDateField,
  MomentsEmojiPicker,
  MomentsFancyTextTool,
  MomentsImageGridEditor,
  MomentsLocationField,
  MomentsSelectField,
  MomentsTextField,
  reorderMomentsImages,
} from "../moments-editor/index.jsx";

// Every host uses the same click tolerance and keyboard sorting behavior.
export function useMomentsMediaSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
}

/**
 * Complete content editing surface. Hosts supply persistence/media adapters and
 * business slots; they do not rebuild the text, images or metadata controls.
 */
export function MomentsContentEditor({
  value = {},
  onChange,
  onSelectCaption,
  variant = baseEditorVariant,
  readOnly = false,
  mediaBusy = false,
  media = {},
  date,
  slots = {},
  textLabel = "朋友圈配文",
  maxItems = 9,
  className = "",
  children,
}) {
  const sensors = useMomentsMediaSensors();
  const fileInputRef = useRef(null);
  const [captionLibraryOpen, setCaptionLibraryOpen] = useState(false);
  const images = Array.isArray(value.images) ? value.images : [];
  const text = String(value.text || "");
  const capabilities = { ...baseEditorVariant.capabilities, ...variant?.capabilities };
  const editorVariant = { ...baseEditorVariant, ...variant, capabilities };
  const textLimit = variant?.tokens?.textMaxLength || baseEditorVariant.tokens.textMaxLength;
  const change = (patch) => {
    if (!readOnly) return onChange?.(patch);
    return undefined;
  };
  const addImages = (files) => {
    if (!readOnly && !mediaBusy && images.length < maxItems) return media.onAdd?.(files);
    return undefined;
  };
  const pickImages = () => {
    if (readOnly || mediaBusy) return;
    if (media.onPick) return media.onPick();
    fileInputRef.current?.click();
  };
  const dateReadOnly = date?.readOnly ?? readOnly;
  const slot = (name) => slots[name] ? <div className={`moments-content-slot is-${name}`}>{slots[name]}</div> : null;

  return <section className={`moments-content-editor ${readOnly ? "is-read-only" : ""} ${className}`.trim()} data-moments-editor-core="content">
    {slot("beforeFields")}
    {capabilities.copy && <fieldset className="moments-content-fields" data-moments-content-field="text" disabled={readOnly}>
      <MomentsTextField
        className="moments-content-field"
        rows={5}
        label={textLabel}
        value={text}
        variant={editorVariant}
        onChange={(nextText) => change({ text: nextText })}
        actions={<span className="moments-content-copy-tools">
          <small>{text.length}/{textLimit}</small>
          <MomentsEmojiPicker value={text} onChange={(nextText) => change({ text: nextText })} />
          <button type="button" className="moments-caption-library-trigger" data-testid="caption-library-open" onClick={() => { if (!readOnly) setCaptionLibraryOpen(true); }} aria-haspopup="dialog"><BookOpenText size={14} />文案库</button>
          <MomentsFancyTextTool value={text} onChange={(nextText) => change({ text: nextText })} />
        </span>}
      />
    </fieldset>}
    {slot("afterText")}
    <MomentsImageGridEditor
      images={images}
      itemIds={media.itemIds}
      sensors={sensors}
      onReorder={(from, to) => {
        if (readOnly) return;
        if (media.onReorder) return media.onReorder(from, to);
        return change({ images: reorderMomentsImages(images, from, to) });
      }}
      onAdd={addImages}
      onReplace={readOnly ? undefined : media.onReplace}
      onRemove={(index) => {
        if (readOnly) return;
        if (media.onRemove) return media.onRemove(index);
        return change({ images: images.filter((_, itemIndex) => itemIndex !== index) });
      }}
      onOpen={media.onOpen}
      onPick={pickImages}
      renderMedia={media.renderMedia}
      maxItems={maxItems}
      acceptMedia={Boolean(media.acceptMedia)}
      disabled={readOnly}
      busy={mediaBusy}
      hint={readOnly ? `${images.length}/${maxItems} · 点击查看原图` : undefined}
      className="moments-content-images editor-image-drop-zone"
      gridClassName="moments-content-image-grid upload-grid"
      tileClassName="moments-content-image-tile upload-thumb"
      addClassName="moments-content-image-add"
      removeButtonClassName="moments-content-image-remove"
    />
    <input ref={fileInputRef} type="file" accept={media.acceptMedia ? MOMENTS_MEDIA_ACCEPT : MOMENTS_IMAGE_ACCEPT} multiple={maxItems > 1} hidden disabled={readOnly || mediaBusy} onChange={(event) => { addImages(event.target.files); event.target.value = ""; }} />
    {slot("afterImages")}
    {slot("beforeMeta")}
    <div className="moments-content-metadata">
      {capabilities.location && <fieldset className="moments-content-fields" data-moments-content-field="location" disabled={readOnly}>
        <MomentsLocationField className="moments-content-field" value={value.location || ""} onChange={(location) => change({ location })} variant={editorVariant} />
      </fieldset>}
      {date && capabilities.date && <fieldset className="moments-content-fields" data-moments-content-field="date" disabled={dateReadOnly}>
        <MomentsDateField className="moments-content-field" label={date.label || "发布日期"} value={date.value ?? value.datetime ?? value.date ?? ""} onChange={(nextDate) => { if (!dateReadOnly) date.onChange?.(nextDate); }} renderInput={date.renderInput} />
      </fieldset>}
      {capabilities.visibility && <fieldset className="moments-content-fields" data-moments-content-field="visibility" disabled={readOnly}>
        <MomentsSelectField className="moments-content-field" label="谁可以看" value={value.visibility || "公开"} onChange={(visibility) => change({ visibility })} options={MOMENTS_VISIBILITY_OPTIONS.map((item) => ({ value: item, label: item }))} />
      </fieldset>}
    </div>
    {slot("afterMeta")}
    {children}
    {slot("footer")}
    {captionLibraryOpen && !readOnly && <CaptionLibraryDialog maxLength={textLimit} onClose={() => setCaptionLibraryOpen(false)} onSelect={async (nextText) => {
      if (readOnly || !onSelectCaption) throw new Error("当前内容暂时无法保存，请稍后再选用文案");
      return onSelectCaption(nextText);
    }} />}
  </section>;
}
