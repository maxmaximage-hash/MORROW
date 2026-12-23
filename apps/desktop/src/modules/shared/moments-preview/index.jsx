import { MOMENTS_IMAGE_ACCEPT, isLivePhotoEnabled, isLivePhotoMedia, livePhotoMotionSource } from "../media/live-photo-client.mjs";
import { forwardRef, memo, useEffect, useRef, useState } from "react";
import "./phone-top.css";
import "./styles.css";
import { CSS } from "@dnd-kit/utilities";
import { At, CaretLeft, CaretRight, ImageSquare, MapPin, Plus, User, X } from "@phosphor-icons/react";
import { iosComment, iosCommentDark, iosLike, iosLikeDark, iosTrash, iosTrashDark } from "../../../assets/iosNativeStatus";
import { createModuleVariant, defineModule } from "../../../platform/modules";
import { profileValueOrPlaceholder } from "../account-profile/profile.js";
import { momentsDragItemId, momentsDragItemIds } from "../moments-editor/drag-identity.mjs";
import { isMomentsVideoMedia, MomentsImageGridEditor, useMomentsExternalMediaDrop, useMomentsExternalImageDrop } from "../moments-editor/index.jsx";
import { resolveUniqueLikedPeople } from "../social-interactions/likes.js";
import { sortMomentsPosts } from "../moments-order.js";
import { MediaAnnotationEditor } from "../media-annotation/index.jsx";
import { PrivacyPreviewImage } from "../media-annotation/preview.jsx";
import { useMomentsMediaSensors } from "../moments-workspace/editor.jsx";
import { OriginalImageMarker } from "../moments-workspace/original-status.jsx";

export const momentsPreviewModule = defineModule({
  id: "shared.moments-preview",
  name: "朋友圈预览",
  scope: "shared",
  description: "统一承载状态栏、个人主页、时间线与详情页；应用只提供数据和适配配置。",
});

function LivePhotoLightboxMedia({ image, src, frameStyle, editing, onContextMenu }) {
  const videoRef = useRef(null);
  const hoveringRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [failed, setFailed] = useState(false);
  const motionSrc = livePhotoMotionSource(image);
  const recipe = image?.annotation;
  const hasEdits = Boolean((recipe?.privacy?.enabled !== false && recipe?.privacy?.regions?.length)
    || recipe?.highlights?.length || (recipe?.textVisible !== false && recipe?.text?.some((item) => item.text?.trim())));
  const canPlay = Boolean(motionSrc && !hasEdits && !editing && !failed);
  const stop = () => {
    hoveringRef.current = false;
    setPlaying(false);
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    try { video.currentTime = 0; } catch { /* Metadata may still be loading. */ }
  };
  const start = async () => {
    if (!canPlay || !videoRef.current) return;
    hoveringRef.current = true;
    try {
      await videoRef.current.play();
      if (!hoveringRef.current) stop();
    } catch (error) {
      if (!hoveringRef.current || error?.name === "AbortError") return;
      // A browser may require an explicit click before it allows audio.
      if (error?.name === "NotAllowedError") setNeedsGesture(true);
      else setFailed(true);
    }
  };
  useEffect(() => {
    if (!canPlay) stop();
  }, [canPlay]);
  useEffect(() => {
    const video = videoRef.current;
    const onVisibility = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", stop);
    return () => {
      hoveringRef.current = false;
      video?.pause();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", stop);
    };
  }, []);
  const hint = hasEdits ? "LIVE · 已添加标注，显示静态预览"
    : failed || !motionSrc ? "LIVE · 动态预览暂不可用"
    : needsGesture ? "LIVE · 点击播放原声"
    : playing ? "LIVE" : "LIVE · 悬停播放";
  return <div className={`image-preview-live-photo${playing ? " is-playing" : ""}`} style={frameStyle}
    tabIndex={canPlay ? 0 : undefined} role="img" aria-label="Live Photo 大图预览"
    onMouseEnter={start} onMouseLeave={stop} onFocus={start} onBlur={stop}
    onContextMenu={onContextMenu} onClick={(event) => { event.stopPropagation(); if (needsGesture) start(); }}>
    <PrivacyPreviewImage image={image} src={src} alt="大图预览" fit="contain" style={{ width: "100%", height: "100%" }} />
    {motionSrc && !hasEdits && <video ref={videoRef} data-live-photo-motion="true" src={motionSrc} loop playsInline preload="metadata" aria-hidden="true"
      onPlaying={() => { if (hoveringRef.current && canPlay) { setNeedsGesture(false); setPlaying(true); } else stop(); }}
      onError={() => { stop(); setFailed(true); }} />}
    {isLivePhotoEnabled(image) && <span className="image-preview-live-hint" role="status">{hint}</span>}
  </div>;
}

export function ImageLightbox({ images = [], index = 0, onClose, onIndexChange, editable = false, onAnnotationChange, onContextMenu, onLivePhotoChange }) {
  const [editing, setEditing] = useState(false);
  const [localItems, setLocalItems] = useState(() => images.filter(Boolean));
  const [naturalSize, setNaturalSize] = useState(null);
  const [viewportTick, setViewportTick] = useState(0);
  useEffect(() => setLocalItems(images.filter(Boolean)), [images]);
  const items = editable ? localItems : images;
  const currentIndex = Math.max(0, Math.min(items.length - 1, index));
  const current = items[currentIndex];
  const currentSrc = typeof current === "string" ? current : current?.src || current?.url || "";
  const currentIsVideo = typeof current === "object" && (current.mediaType === "video" || isMomentsVideoMedia(current));
  useEffect(() => {
    setNaturalSize(null);
    if (!currentSrc || currentIsVideo) return undefined;
    let disposed = false;
    const image = new window.Image();
    image.onload = () => {
      if (!disposed && image.naturalWidth > 0 && image.naturalHeight > 0) setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.src = currentSrc;
    return () => {
      disposed = true;
      image.onload = null;
    };
  }, [currentSrc, currentIsVideo]);
  useEffect(() => {
    const onResize = () => setViewportTick((value) => value + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => setEditing(false), [currentIndex, currentSrc, editable]);
  const imageContextMenu = (event) => onContextMenu?.(event, current, currentIndex);
  const previous = () => currentIndex > 0 && onIndexChange?.(currentIndex - 1);
  const next = () => currentIndex < items.length - 1 && onIndexChange?.(currentIndex + 1);
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        if (editing) setEditing(false);
        else onClose?.();
      }
      if (editing) return;
      if (event.key === "ArrowLeft") previous();
      if (event.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentIndex, items.length, onClose, editing]);
  if (!currentSrc) return null;
  const liveEnabled = isLivePhotoEnabled(current);
  const currentRecipe = current?.annotation;
  const updateAnnotation = (recipe) => {
    setLocalItems((previous) => previous.map((item, itemIndex) => (
      itemIndex === currentIndex && item && typeof item === "object" ? { ...item, annotation: recipe } : item
    )));
    onAnnotationChange?.(current, currentIndex, recipe);
  };
  const maxWidth = Math.min(window.innerWidth * .94, 1500);
  const maxHeight = Math.min(window.innerHeight * .92, Math.max(1, window.innerHeight - 88));
  const imageScale = naturalSize ? Math.min(maxWidth / naturalSize.width, maxHeight / naturalSize.height) : 0;
  const frameStyle = naturalSize && imageScale > 0
    ? { width: `${Math.round(naturalSize.width * imageScale)}px`, height: `${Math.round(naturalSize.height * imageScale)}px` }
    : undefined;
  void viewportTick;
  return <div className="image-preview-overlay" role="dialog" aria-modal="true" aria-label="大图预览" onClick={onClose}>
    {onLivePhotoChange && isLivePhotoMedia(current) && !editing && <button
      className="image-preview-live-switch" type="button" role="switch" aria-checked={liveEnabled}
      aria-label="此照片的 Live 预览和交付" data-live-photo-toggle data-morrow-export-exclude
      title={liveEnabled ? "关闭 Live，仅交付这张照片的静态 JPG" : "开启 Live，恢复动态预览和原包交付"}
      onClick={(event) => { event.stopPropagation(); onLivePhotoChange(currentIndex, !liveEnabled); }}>
      <strong>LIVE</strong><span className="live-switch-track" aria-hidden="true" />
      <span className="live-switch-output">{liveEnabled ? "交付 Live 原包" : "交付静态 JPG"}</span>
    </button>}
    <button type="button" className="image-preview-close" aria-label="关闭大图预览" onClick={onClose}><X size={22} /></button>
    {items.length > 1 && <button type="button" className="image-preview-nav is-previous" aria-label="上一张" disabled={currentIndex === 0} onClick={(event) => { event.stopPropagation(); previous(); }}><CaretLeft size={34} /></button>}
    {currentIsVideo
      ? <video src={currentSrc} controls autoPlay playsInline onContextMenu={imageContextMenu} onClick={(event) => event.stopPropagation()} />
      : isLivePhotoMedia(current)
        ? <LivePhotoLightboxMedia key={`${currentIndex}-${currentSrc}-${liveEnabled}`} image={current} src={currentSrc} frameStyle={frameStyle} editing={editing} onContextMenu={imageContextMenu} />
      : currentRecipe
        ? <div className="image-preview-annotated-frame" style={frameStyle} onContextMenu={imageContextMenu} onClick={(event) => event.stopPropagation()}><PrivacyPreviewImage image={current} src={currentSrc} alt="大图预览" fit="contain" style={{ width: "100%", height: "100%" }} /></div>
        : <img className="image-preview-lightbox-image" src={currentSrc} alt="大图预览" decoding="async" onContextMenu={imageContextMenu} onClick={(event) => event.stopPropagation()} />}
    {items.length > 1 && <button type="button" className="image-preview-nav is-next" aria-label="下一张" disabled={currentIndex === items.length - 1} onClick={(event) => { event.stopPropagation(); next(); }}><CaretRight size={34} /></button>}
    {items.length > 1 && <span className="image-preview-count">{currentIndex + 1} / {items.length}</span>}
    {editable && <button type="button" className="image-preview-annotate" onClick={(event) => { event.stopPropagation(); setEditing(true); }}>打码</button>}
    {editing && <div className="image-preview-annotation-shell" onClick={(event) => event.stopPropagation()}><MediaAnnotationEditor key={current?.mediaId || currentIndex} src={currentSrc} recipe={currentRecipe} onChange={updateAnnotation} onClose={() => setEditing(false)} /></div>}
  </div>;
}

export const basePreviewVariant = Object.freeze({
  id: "base",
  capabilities: {
    profile: true,
    timeline: true,
    timelineSeries: false,
    detail: true,
    social: true,
    export: false,
  },
  slots: { headerActions: true, detailMeta: true, compose: true },
  tokens: {
    coverPlaceholder: "上传朋友圈背景图",
    nicknamePlaceholder: "微信昵称",
    signaturePlaceholder: "个性签名",
    timelineItemClass: "",
    emptyTitle: "还没有朋友圈",
    emptyDescription: "发布内容后会出现在这里",
  },
});

export function createPreviewVariant(overrides = {}) {
  return createModuleVariant(basePreviewVariant, overrides);
}

export const PhoneDeviceFrame = forwardRef(function PhoneDeviceFrame({ children, className = "" }, ref) {
  return <div ref={ref} className={`phone-device-frame ${className}`.trim()}>{children}</div>;
});

export function PhoneNavigationIcon({ type, className = "" }) {
  return <i className={`phone-native-nav-icon is-${type} ${className}`.trim()} aria-hidden="true" />;
}

export function FittedPhonePreview({ children, className = "" }) {
  const hostRef = useRef(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const measure = () => {
      const availableWidth = Math.max(1, host.clientWidth - 44);
      const availableHeight = Math.max(1, host.clientHeight - 44);
      const nextScale = Math.min(1, availableWidth / 430, availableHeight / 932);
      setScale(Math.max(.35, Math.floor(nextScale * 1000) / 1000));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  return (
    <div className={`fitted-phone-preview ${className}`.trim()} ref={hostRef}>
      <div className="fitted-phone-shell" style={{ width: 430 * scale, height: 932 * scale }}>
        <div className="fitted-phone-content" style={{ transform: `scale(${scale})` }}>{children}</div>
      </div>
    </div>
  );
}

function defaultPublishImageId(image, index) {
  return momentsDragItemId({ prefix: "moments-publish-image", index, persistentId: image?.id });
}

export function MomentsPublishPreview({
  draft,
  theme = "light",
  exportRef,
  sensors,
  onPublish,
  onImageDrag,
  onImageOpen,
  onTextChange,
  onAddImages,
  onReplaceImage,
  onPickImages,
  getImageId = defaultPublishImageId,
  getImageSrc = defaultImageSrc,
  getImageFallbackSrc = defaultImageSrc,
  getFullImageSrc = defaultImageSrc,
  showAnnotations = true,
  renderImage,
  interactive = true,
  status,
  publishLabel = "发表",
  publishDisabled = false,
  publishBusy = false,
  publishClassName = "",
}) {
  const textRef = useRef(null);
  const imageInputRef = useRef(null);
  const defaultSensors = useMomentsMediaSensors();
  const mediaSensors = sensors || defaultSensors;
  const images = draft?.images || [];
  const imageIds = momentsDragItemIds(images.slice(0, 9), {
    prefix: "moments-publish-image",
    getPersistentId: (image, index) => getImageId(image, index),
  });
  const externalDrop = useMomentsExternalMediaDrop(onAddImages, !interactive || images.length >= 9);
  const openImagePicker = () => {
    if (!interactive || images.length >= 9) return;
    if (onPickImages) void onPickImages();
    else imageInputRef.current?.click();
  };

  useEffect(() => {
    const textarea = textRef.current;
    if (!textarea) return;
    textarea.style.height = "0px";
    textarea.style.height = `${Math.max(54, textarea.scrollHeight)}px`;
  }, [draft?.text]);

  const grid = images.length ? (
    <div className={`image-grid image-grid-${Math.min(images.length, 9)} image-grid-publish`} style={{
      "--publish-columns": Math.min(images.length + (images.length < 9 ? 1 : 0), 3),
      width: `${Math.min(images.length + (images.length < 9 ? 1 : 0), 3) * 107 + (Math.min(images.length + (images.length < 9 ? 1 : 0), 3) - 1) * 4}px`,
      height: `${Math.ceil((images.length + (images.length < 9 ? 1 : 0)) / 3) * 107 + (Math.ceil((images.length + (images.length < 9 ? 1 : 0)) / 3) - 1) * 4}px`,
    }}>
      {images.slice(0, 9).map((image, index) => {
        const media = renderImage
          ? renderImage({ key: imageIds[index], image, index, src: getImageSrc(image), fallbackSrc: getImageFallbackSrc(image), alt: "朋友圈内容" })
          : (isMomentsVideoMedia(image) ? <MediaPreview key={imageIds[index]} src={image} fallbackSrc={getImageFallbackSrc(image)} alt="朋友圈内容" /> : showAnnotations && image?.annotation
            ? <PrivacyPreviewImage key={imageIds[index]} image={image} src={getImageSrc(image)} fallbackSrc={getImageFallbackSrc(image)} alt="朋友圈内容" fit="cover" style={{ width: "100%", height: "100%" }} />
            : <DeferredPreviewImage key={imageIds[index]} src={getImageSrc(image)} fallbackSrc={getImageFallbackSrc(image)} alt="朋友圈内容" />);
        return onImageOpen
          ? <button key={imageIds[index]} type="button" className="publish-image-open" aria-label={`查看第 ${index + 1} 张原图`} onClick={() => onImageOpen(getFullImageSrc(image), index, image)}>{media}<OriginalImageMarker image={image} /></button>
          : media;
      })}
      {images.length < 9 && <div className="publish-add-tile" aria-hidden="true"><Plus size={37} weight="thin" /></div>}
    </div>
  ) : null;

  return (
    <div className={`phone-screen publish-screen theme-${theme}`} ref={exportRef} data-moments-preview-core="publish">
      <PhoneStatus value={status} />
      <div className="publish-nav"><span>取消</span><button type="button" className={publishClassName} onClick={onPublish} disabled={publishDisabled} aria-busy={publishBusy}>{publishLabel}</button></div>
      <div className="publish-body">
        <textarea ref={textRef} className={`publish-copy ${draft?.text ? "has-copy" : ""}`} rows="2" maxLength="2000" placeholder="这一刻的想法…" value={draft?.text || ""} readOnly={!interactive} onChange={(event) => onTextChange?.(event.target.value)} aria-label="朋友圈配文预览" />
        {interactive && images.length ? <MomentsImageGridEditor images={images} itemIds={imageIds} sensors={mediaSensors} onReorder={(from, to) => onImageDrag?.({ active: { id: imageIds[from] }, over: { id: imageIds[to] } })} onReplace={(index, files) => onReplaceImage?.(images[index], index, files)} onOpen={(image, index) => onImageOpen?.(getFullImageSrc(image), index, image)} renderMedia={({ item, id }) => { const props = { src: getImageSrc(item), fallbackSrc: getImageFallbackSrc(item), alt: "朋友圈内容" }; return isMomentsVideoMedia(item) ? <MediaPreview src={item} fallbackSrc={props.fallbackSrc} alt={props.alt} /> : renderImage ? renderImage({ key: id, image: item, index: images.indexOf(item), ...props }) : showAnnotations && item?.annotation ? <PrivacyPreviewImage image={item} src={props.src} fallbackSrc={props.fallbackSrc} alt={props.alt} fit="cover" style={{ width: "100%", height: "100%" }} /> : <DeferredPreviewImage {...props} />; }} acceptMedia maxItems={9} showLabel={false} dropOnContainer={false} className="" gridClassName="image-grid image-grid-publish" gridStyle={{ "--publish-columns": Math.min(images.length + (images.length < 9 ? 1 : 0), 3), width: `${Math.min(images.length + (images.length < 9 ? 1 : 0), 3) * 107 + (Math.min(images.length + (images.length < 9 ? 1 : 0), 3) - 1) * 4}px`, height: `${Math.ceil((images.length + (images.length < 9 ? 1 : 0)) / 3) * 107 + (Math.ceil((images.length + (images.length < 9 ? 1 : 0)) / 3) - 1) * 4}px` }} tileClassName="publish-sortable-image" addClassName="publish-add-tile" removeButtonClassName="publish-image-remove" onAdd={onAddImages} onPick={openImagePicker} /> : grid}
        {!images.length && (interactive
          ? <button type="button" className={`publish-add-tile publish-empty-add ${externalDrop.isExternalDragActive ? "is-external-drag" : ""}`} onClick={openImagePicker} aria-label="添加图片" {...externalDrop.dropProps}><Plus size={37} weight="thin" /></button>
          : <div className="publish-add-tile publish-empty-add" aria-hidden="true"><Plus size={37} weight="thin" /></div>)}
        {interactive && <input ref={imageInputRef} type="file" accept={MOMENTS_IMAGE_ACCEPT} multiple={draft?.layoutMode !== "single-series"} hidden onChange={(event) => { onAddImages?.(event.target.files); event.target.value = ""; }} />}
        <div className="publish-options">
          <div><MapPin size={23} weight="regular" /><span>{draft?.location || "所在位置"}</span><CaretRight size={18} /></div>
          <div><At size={24} weight="regular" /><span>提醒谁看</span><CaretRight size={18} /></div>
          <div><User size={24} weight="regular" /><span>谁可以看</span><b>{draft?.visibility || "公开"}</b><CaretRight size={18} /></div>
        </div>
      </div>
    </div>
  );
}

// Timeline images are already lightweight thumbnails. Request them immediately:
// IntersectionObserver does not reliably follow the nested, transformed phone
// scroller and previously left every row below the initial viewport as a blank
// tile. Full-size originals are still only requested by the explicit image
// preview action through getFullImageSrc.
function DeferredPreviewImage({ src, fallbackSrc = "", alt, className = "", style, originalImage }) {
  const preferredSource = src || fallbackSrc || "";
  const imageRef = useRef(null);
  const [activeSource, setActiveSource] = useState(preferredSource);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setActiveSource(preferredSource);
    setFailed(false);
    // A cached image can finish and dispatch onLoad before this passive effect
    // runs (notably when relinking an original with the same display hash).
    // Preserve the readiness of that exact resource instead of resetting it
    // to "loading" with no subsequent load event to recover the state.
    const image = imageRef.current;
    setLoaded(Boolean(image
      && image.getAttribute("src") === preferredSource
      && image.complete
      && image.naturalWidth > 0
      && image.naturalHeight > 0));
  }, [preferredSource]);

  const useFallback = () => {
    if (activeSource === src && fallbackSrc && fallbackSrc !== src) {
      setActiveSource(fallbackSrc);
      setLoaded(false);
      return;
    }
    setFailed(true);
    setLoaded(false);
  };
  return (
    <span
      className={`morrow-deferred-image ${failed ? "is-failed" : ""} ${className}`.trim()}
      style={style}
      data-morrow-image-state={failed ? "failed" : loaded ? "loaded" : activeSource ? "loading" : "empty"}
      title={failed ? "图片无法加载" : undefined}
    >
      {activeSource && <img ref={imageRef} src={activeSource} data-morrow-full-src={fallbackSrc && fallbackSrc !== activeSource ? fallbackSrc : undefined} alt={failed ? `${alt}（加载失败）` : alt} decoding="async" onLoad={(event) => { if (event.currentTarget.dataset.morrowExportPromote === "true") return; setLoaded(true); }} onError={(event) => { if (event.currentTarget.dataset.morrowExportPromote === "true") return; useFallback(); }} />}
      {failed && <small>图片无法加载</small>}
      {originalImage && <OriginalImageMarker image={originalImage} />}
    </span>
  );
}

export function MomentsProfileHeader({ profile, variant = basePreviewVariant }) {
  const tokens = { ...basePreviewVariant.tokens, ...(variant.tokens || {}) };
  return (
    <>
      <div className={`profile-cover ${profile.cover ? "has-image" : ""}`} style={profile.cover ? { backgroundImage: `url(${profile.cover})` } : undefined}>
        {!profile.cover && <span>{tokens.coverPlaceholder}</span>}
        <div className="cover-top"><PhoneNavigationIcon type="back" /><PhoneNavigationIcon type="more" /></div>
        <div className="profile-identity">
          <strong>{profile.nickname || tokens.nicknamePlaceholder}</strong>
          <div className="avatar-frame">{profile.avatar ? <img src={profile.avatar} alt="个人头像" /> : <User size={30} />}</div>
        </div>
      </div>
      <div className="signature-row">{profileValueOrPlaceholder(profile.signature, tokens.signaturePlaceholder)}</div>
    </>
  );
}

const SYSTEM_BATTERY_CACHE_KEY = "moments-system-battery-v1";
const safeNavigator = () => (typeof navigator === "undefined" ? null : navigator);

function browserSignalBars() {
  const nav = safeNavigator();
  if (!nav?.onLine) return 0;
  const connection = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (!connection) return 3;
  if (connection.effectiveType === "slow-2g" || connection.effectiveType === "2g") return 1;
  if (connection.effectiveType === "3g") return 2;
  return Number(connection.downlink || 0) >= 20 ? 4 : 3;
}

function cachedBatteryLevel() {
  try {
    const value = Number(window.localStorage.getItem(SYSTEM_BATTERY_CACHE_KEY));
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  } catch {
    return null;
  }
}

let systemStatusStarted = false;
let systemBatteryManager = null;
let systemStatusSnapshot = {
  now: new Date(),
  battery: cachedBatteryLevel(),
  lowPowerMode: false,
  online: safeNavigator()?.onLine ?? true,
  wifiConnected: safeNavigator()?.onLine ?? true,
  signalBars: browserSignalBars(),
};
const systemStatusListeners = new Set();

function publishSystemStatus(patch) {
  const nextPatch = { ...patch };
  if (nextPatch.battery == null) delete nextPatch.battery;
  if (typeof nextPatch.battery === "number") {
    nextPatch.battery = Math.max(0, Math.min(100, Math.round(nextPatch.battery)));
    try { window.localStorage.setItem(SYSTEM_BATTERY_CACHE_KEY, String(nextPatch.battery)); } catch { /* Storage may be disabled. */ }
  }
  systemStatusSnapshot = { ...systemStatusSnapshot, ...nextPatch };
  systemStatusListeners.forEach((listener) => listener(systemStatusSnapshot));
}

function startSystemStatusUpdates() {
  if (systemStatusStarted || typeof window === "undefined") return;
  systemStatusStarted = true;
  const updateClock = () => publishSystemStatus({ now: new Date() });
  const updateBrowserBattery = () => {
    if (systemBatteryManager) publishSystemStatus({ battery: Math.round(systemBatteryManager.level * 100) });
  };
  const updateOnline = () => {
    const online = safeNavigator()?.onLine ?? true;
    publishSystemStatus({ online, wifiConnected: online, signalBars: browserSignalBars() });
  };
  const updateNativeStatus = async () => {
    if (window.desktop?.getSystemStatus) {
      publishSystemStatus(await window.desktop.getSystemStatus());
      return;
    }
    try {
      const response = await fetch("/api/system-status", { cache: "no-store" });
      if (!response.ok) throw new Error("System status unavailable");
      publishSystemStatus(await response.json());
    } catch {
      const nav = safeNavigator();
      if (nav?.getBattery && !systemBatteryManager) {
        systemBatteryManager = await nav.getBattery();
        updateBrowserBattery();
        systemBatteryManager.addEventListener("levelchange", updateBrowserBattery);
        systemBatteryManager.addEventListener("chargingchange", updateBrowserBattery);
      }
    }
  };
  updateNativeStatus().catch(() => {});
  window.setInterval(updateClock, 15_000);
  window.setInterval(() => updateNativeStatus().catch(() => {}), 30_000);
  const nav = safeNavigator();
  const connection = nav?.connection || nav?.mozConnection || nav?.webkitConnection;
  connection?.addEventListener?.("change", updateOnline);
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
}

export function usePlatformSystemStatus() {
  const [status, setStatus] = useState(systemStatusSnapshot);
  useEffect(() => {
    systemStatusListeners.add(setStatus);
    setStatus(systemStatusSnapshot);
    startSystemStatusUpdates();
    return () => systemStatusListeners.delete(setStatus);
  }, []);
  return status;
}

export function NativeWifiIcon({ connected = true }) {
  return (
    <svg className={`native-wifi ${connected ? "" : "is-offline"}`} viewBox="0 0 18 12" aria-hidden="true" focusable="false">
      <path className="native-wifi-arc" d="M1.95 3.78C5.98 .58 12.02 .58 16.05 3.78" />
      <path className="native-wifi-arc" d="M4.85 6.56c2.42-1.9 5.88-1.9 8.3 0" />
      <path className="native-wifi-dot" d="M5.95 8.78c1.72-1.48 4.38-1.48 6.1 0l-2.34 2.54a.96.96 0 0 1-1.42 0L5.95 8.78Z" />
    </svg>
  );
}

export function PhoneStatusDisplay({ value }) {
  const { now, battery, lowPowerMode, online, wifiConnected, signalBars } = value || {};
  const sourceTime = now instanceof Date ? now : new Date(now || Date.now());
  const time = sourceTime.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const batteryLevel = battery == null ? null : Math.max(0, Math.min(100, Math.round(battery)));
  const batteryFillWidth = batteryLevel == null ? 0 : batteryLevel;
  const batteryState = batteryLevel != null && batteryLevel <= 20 ? "is-low" : lowPowerMode ? "is-low-power" : "is-normal";
  const signalLevel = Math.max(0, Math.min(4, signalBars ?? (online ? 3 : 0)));
  return (
    <div className="phone-status" aria-hidden="true">
      <strong>{time}</strong>
      <span className="status-native-group">
        <span className="native-signal">{[0, 1, 2, 3].map((bar) => <i key={bar} className={bar < signalLevel ? "is-active" : ""} />)}</span>
        <NativeWifiIcon connected={wifiConnected} />
        <span className={`native-battery ${batteryState} ${batteryLevel == null ? "is-pending" : ""}`}>
          <span className="native-battery-body">
            <i className={batteryLevel === 100 ? "is-full" : ""} style={{ width: `${batteryFillWidth}%` }} />
            <b className={batteryLevel === 100 ? "is-three-digit" : ""}>{batteryLevel ?? ""}</b>
          </span>
        </span>
      </span>
    </div>
  );
}

export function PhoneStatus({ value }) {
  const systemStatus = usePlatformSystemStatus();
  return <PhoneStatusDisplay value={value || systemStatus} />;
}

export function useCoverStatusTone(cover, theme) {
  const fallbackTone = theme === "dark" ? "light-icons" : "dark-icons";
  const [tone, setTone] = useState(fallbackTone);
  useEffect(() => {
    let cancelled = false;
    setTone(fallbackTone);
    if (!cover) return undefined;
    const image = new Image();
    if (!cover.startsWith("data:")) image.crossOrigin = "anonymous";
    image.onload = () => {
      if (cancelled || !image.naturalWidth || !image.naturalHeight) return;
      try {
        const outputWidth = 64;
        const outputHeight = 58;
        const coverWidth = 390;
        const coverHeight = 350;
        const scale = Math.max(coverWidth / image.naturalWidth, coverHeight / image.naturalHeight);
        const canvas = document.createElement("canvas");
        canvas.width = outputWidth;
        canvas.height = outputHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        context.drawImage(image, (image.naturalWidth - coverWidth / scale) / 2, (image.naturalHeight - coverHeight / scale) / 2, coverWidth / scale, outputHeight / scale, 0, 0, outputWidth, outputHeight);
        const pixels = context.getImageData(0, 0, outputWidth, 14).data;
        let lumaTotal = 0;
        let sampleCount = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          const alpha = pixels[index + 3] / 255;
          if (alpha <= 0.05) continue;
          lumaTotal += (0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2]) * alpha;
          sampleCount += alpha;
        }
        setTone((sampleCount ? lumaTotal / sampleCount : 255) > 152 ? "dark-icons" : "light-icons");
      } catch { setTone(fallbackTone); }
    };
    image.onerror = () => { if (!cancelled) setTone(fallbackTone); };
    image.src = cover;
    return () => { cancelled = true; };
  }, [cover, fallbackTone]);
  return tone;
}

function normalizedDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "1970-01-01";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateParts(value) {
  const [year, month, day] = normalizedDate(value).split("-");
  return { year, day, month: `${Number(month)}月` };
}

function defaultImageSrc(image) {
  return typeof image === "string" ? image : image?.thumbSrc || image?.src || "";
}

function mediaSrc(image) { return typeof image === "string" ? image : image?.thumbSrc || image?.src || ""; }

function MediaPreview({ src, fallbackSrc = "", alt, className = "", style }) {
  const value = typeof src === "string" ? src : src?.src || "";
  const video = isMomentsVideoMedia(src) || isMomentsVideoMedia({ src: value });
  if (video) return <video className={`morrow-deferred-image ${className}`.trim()} style={style} src={value} muted playsInline controls preload="metadata" aria-label={alt} />;
  return <DeferredPreviewImage src={value} fallbackSrc={fallbackSrc} alt={alt} className={className} style={style} />;
}

function buildTimelineEntries(posts, allowSeries) {
  const entries = [];
  sortMomentsPosts(posts).forEach((post) => {
    const dateKey = normalizedDate(post.datetime);
    const previous = entries[entries.length - 1];
    if (allowSeries && post.layoutMode === "single-series" && previous?.type === "series" && previous.dateKey === dateKey && previous.posts.length < 9) {
      previous.posts.push(post);
    } else if (allowSeries && post.layoutMode === "single-series") {
      entries.push({ id: `series-${post.id}`, type: "series", dateKey, datetime: post.datetime, posts: [post] });
    } else {
      entries.push({ id: post.id, type: "standard", dateKey, datetime: post.datetime, post });
    }
  });
  return entries;
}

export function MomentsImageGrid({ images = [], variant = "timeline", getImageSrc = defaultImageSrc, getImageFallbackSrc = defaultImageSrc, renderImage }) {
  const list = images.slice(0, 9);
  if (!list.length) return null;
  const count = list.length;
  const seriesRows = Math.ceil(count / 3);
  const seriesColumns = Math.min(count, 3);
  const style = variant === "series" ? {
    "--series-columns": seriesColumns,
    width: `${seriesColumns * 87 + (seriesColumns - 1) * 2}px`,
    height: `${seriesRows * 87 + (seriesRows - 1) * 2}px`,
  } : undefined;
  return (
    <div className={`image-grid image-grid-${count} image-grid-${variant}`} style={style}>
      {list.map((image, index) => {
        const key = image?.id || `${getImageSrc(image)}-${index}`;
        const publishNumber = count - index;
        const row = seriesRows - Math.floor((publishNumber - 1) / 3);
        const groupEnd = Math.min(Math.floor((publishNumber - 1) / 3) * 3 + 3, count);
        const props = {
          src: getImageSrc(image),
          fallbackSrc: getImageFallbackSrc(image),
          alt: variant === "series" ? "连续单图内容" : "朋友圈内容",
          style: variant === "series" ? { gridRow: row, gridColumn: groupEnd - publishNumber + 1 } : undefined,
        };
        if (isMomentsVideoMedia(image)) return <MediaPreview key={key} {...props} src={image} />;
        if (renderImage) return renderImage({ key, image, index, ...props });
        if (image?.annotation) return <PrivacyPreviewImage key={key} image={image} {...props} fit="cover"><OriginalImageMarker image={image} /></PrivacyPreviewImage>;
        return <DeferredPreviewImage key={key} {...props} originalImage={image} />;
      })}
    </div>
  );
}

export const MomentsTimelinePreview = memo(function MomentsTimelinePreview({
  profile,
  posts = [],
  theme = "light",
  variant = basePreviewVariant,
  exportRef,
  onOpenPost = () => {},
  selectedId = "",
  getImageSrc = defaultImageSrc,
  getImageFallbackSrc = defaultImageSrc,
  renderImage,
  status,
  onPostContextMenu = () => {},
}) {
  const tokens = { ...basePreviewVariant.tokens, ...(variant.tokens || {}) };
  const entries = buildTimelineEntries(posts, variant.capabilities?.timelineSeries);
  const coverStatusTone = useCoverStatusTone(profile.cover, theme);
  const dayLocations = new Map();
  entries.forEach((entry) => {
    if (dayLocations.has(entry.dateKey)) return;
    const candidates = entry.type === "series" ? entry.posts : [entry.post];
    const located = candidates.find((item) => item?.location?.trim());
    if (located) dayLocations.set(entry.dateKey, located.location.trim());
  });
  const newestYear = entries.length ? dateParts(entries[0].datetime).year : null;
  let lastYear = null;
  return (
    <div className={`phone-screen timeline-screen theme-${theme} status-${coverStatusTone}`} ref={exportRef}>
      <PhoneStatus value={status} />
      <MomentsProfileHeader profile={profile} variant={variant} />
      <div className="timeline-content">
        {!entries.length && <div className="timeline-empty"><ImageSquare size={34} /><strong>{tokens.emptyTitle}</strong><span>{tokens.emptyDescription}</span></div>}
        {entries.map((entry, index) => {
          const parts = dateParts(entry.datetime);
          const showYear = parts.year && parts.year !== lastYear && parts.year !== newestYear;
          lastYear = parts.year;
          const isSeries = entry.type === "series";
          const post = isSeries ? entry.posts[0] : entry.post;
          const seriesImages = isSeries ? entry.posts.map((item) => item.images?.[0]).filter(Boolean) : [];
          const seriesRows = Math.max(1, Math.ceil(seriesImages.length / 3));
          const sameDayAsPrevious = index > 0 && entries[index - 1].dateKey === entry.dateKey;
          const sameDayAsNext = index < entries.length - 1 && entries[index + 1].dateKey === entry.dateKey;
          const open = () => onOpenPost(post.id);
          return (
            <div className={`timeline-entry ${sameDayAsNext ? "timeline-entry-same-day-next" : ""}`} key={entry.id}>
              {showYear && <h3 className="year-marker">{parts.year}年</h3>}
              <article
                className={`timeline-item timeline-item-clickable ${tokens.timelineItemClass || ""} ${selectedId === post.id ? "is-selected" : ""} ${isSeries ? "timeline-item-series" : ""}`.trim()}
                style={isSeries ? { height: `${seriesRows * 87 + (seriesRows - 1) * 2}px` } : undefined}
                onClick={open}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onPostContextMenu(event, post);
                }}
                role="button"
                tabIndex="0"
                data-post-id={post.id}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}
              >
                <div className={`date-block ${sameDayAsPrevious ? "date-block-continuation" : ""}`}>
                  {!sameDayAsPrevious && <div className="date-line"><strong>{parts.day}</strong><span>{parts.month}</span></div>}
                  {!sameDayAsPrevious && dayLocations.get(entry.dateKey) && <small>{dayLocations.get(entry.dateKey)}</small>}
                </div>
                {isSeries ? <div className="timeline-media timeline-media-series"><MomentsImageGrid images={seriesImages} variant="series" getImageSrc={getImageSrc} getImageFallbackSrc={getImageFallbackSrc} renderImage={renderImage} /></div> : <><div className="timeline-media"><MomentsImageGrid images={post.images} getImageSrc={getImageSrc} getImageFallbackSrc={getImageFallbackSrc} renderImage={renderImage} /></div>{post.text && <div className="timeline-copy"><p>{post.text}</p></div>}</>}
              </article>
            </div>
          );
        })}
        {!!entries.length && <div className="timeline-end"><span />朋友仅展示最近半年的朋友圈<span /></div>}
      </div>
    </div>
  );
}, (previous, next) => previous.profile === next.profile && previous.posts === next.posts && previous.theme === next.theme && previous.selectedId === next.selectedId && previous.renderImage === next.renderImage && previous.onPostContextMenu === next.onPostContextMenu);

function defaultPostTime(value) {
  const [year, month, day] = normalizedDate(value).split("-");
  return `${year}年${Number(month)}月${Number(day)}日 15:14`;
}

function defaultCommentTime(value, fallbackDate) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    const [, month, day] = normalizedDate(fallbackDate).split("-");
    return `${Number(month)}月${Number(day)}日 15:14`;
  }
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const nativeComposeSmileLight = "data:image/png;base64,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";

export function NativeComposeSmileIcon() {
  return <img className="detail-compose-icon detail-compose-smile" src={nativeComposeSmileLight} alt="" />;
}

export function NativeComposeImageIcon() {
  return <svg className="detail-compose-icon detail-compose-image" viewBox="0 0 84 68" aria-hidden="true"><rect x="4.5" y="4.5" width="75" height="59" rx="1.8" fill="none" stroke="currentColor" strokeWidth="5.6" strokeLinejoin="round" /><path d="M7.5 52.5L31.7 29.5L48.4 45.2L58.6 36.3L77.2 54.3" fill="none" stroke="currentColor" strokeWidth="5.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function MomentsDetailImage({ index, onImageOpen, onReplaceImage, getFullImageSrc, image, children }) {
  const externalDrop = useMomentsExternalMediaDrop((files) => onReplaceImage?.(index, files), !onReplaceImage);
  const className = `${onImageOpen ? "detail-image-button" : "detail-image-frame"} ${externalDrop.isExternalDragActive ? "is-external-drop-target" : ""}`;
  const dropProps = onReplaceImage ? externalDrop.dropProps : {};
  if (!onImageOpen) return <span className={className} data-moments-preview-image-index={index} {...dropProps}>{children}<OriginalImageMarker image={image} /></span>;
  return <button type="button" className={className} data-moments-preview-image-index={index} aria-label={`查看第 ${index + 1} 张原图`} onClick={() => onImageOpen(getFullImageSrc(image), index, image)} {...dropProps}>{children}<OriginalImageMarker image={image} /></button>;
}

export const MomentsDetailPreview = memo(function MomentsDetailPreview({
  profile,
  post,
  people = [],
  theme = "light",
  variant = basePreviewVariant,
  exportRef,
  onBack = () => {},
  getImageSrc = defaultImageSrc,
  getImageFallbackSrc = defaultImageSrc,
  getFullImageSrc = defaultImageSrc,
  onImageOpen,
  onReplaceImage,
  renderImage,
  normalizeComments = (comments) => comments,
  formatPostTime = defaultPostTime,
  formatCommentTime = defaultCommentTime,
  compose,
  status,
  empty,
}) {
  if (!post) return <div className={`phone-screen detail-screen theme-${theme}`} ref={exportRef}><PhoneStatus value={status} />{empty || <div className="timeline-empty"><ImageSquare size={28} /><span>选择一条内容查看预览</span></div>}</div>;
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const social = post.social || { likeIds: [], comments: [] };
  const comments = normalizeComments(social.comments || [], post.datetime);
  const likedPeople = resolveUniqueLikedPeople(social.likeIds || [], people);
  const hasLikes = likedPeople.length > 0;
  const hasComments = comments.length > 0;
  return (
    <div className={`phone-screen detail-screen theme-${theme}`} ref={exportRef}>
      <PhoneStatus value={status} />
      <div className="detail-nav"><button onClick={onBack} aria-label="返回主页"><PhoneNavigationIcon type="back" /></button><strong>详情</strong><PhoneNavigationIcon type="more" /></div>
      <div className="detail-post">
        <div className="detail-author-avatar">{profile.avatar ? <img src={profile.avatar} alt="个人头像" /> : <User size={24} />}</div>
        <div className="detail-main">
          <strong className="detail-name">{profile.nickname || "微信昵称"}</strong>
          {post.text && <p className="detail-copy">{post.text}</p>}
          {!!post.images?.length && <div className={`detail-grid detail-grid-${Math.min(post.images.length, 9)}`}>{post.images.slice(0, 9).map((image, index) => {
            const key = image?.id || index;
            const props = { src: getImageSrc(image), fallbackSrc: getImageFallbackSrc(image), alt: "朋友圈图片" };
            const preview = isMomentsVideoMedia(image)
              ? <MediaPreview src={image} fallbackSrc={props.fallbackSrc} alt={props.alt} />
              : renderImage
                ? renderImage({ key, image, index, fit: post.images.length === 1 ? "contain" : "cover", ...props })
                : image?.annotation
                  ? <PrivacyPreviewImage image={image} {...props} fit={post.images.length === 1 ? "contain" : "cover"} />
                  : <DeferredPreviewImage {...props} />;
            return <MomentsDetailImage key={key} index={index} image={image} getFullImageSrc={getFullImageSrc} onImageOpen={onImageOpen} onReplaceImage={onReplaceImage}>{preview}</MomentsDetailImage>;
          })}</div>}
          <div className="detail-meta"><div className="detail-meta-copy"><span>{formatPostTime(post.datetime)}</span>{post.location && <b>{post.location}</b>}<img className="detail-delete-icon" src={theme === "dark" ? iosTrashDark : iosTrash} alt="" /></div><button className="detail-more-button" aria-label="更多操作"><span className="detail-more-action" aria-hidden="true" /></button></div>
        </div>
      </div>
      {variant.capabilities?.social && (hasLikes || hasComments) ? <div className="detail-social">
        {hasLikes && <div className="detail-likes"><img className="detail-social-icon detail-like-icon" src={theme === "dark" ? iosLikeDark : iosLike} alt="" /><div>{likedPeople.map((person) => <img key={person.id} src={person.avatar} alt={person.name} title={person.name} />)}</div></div>}
        {hasComments && <div className="detail-comments"><img className="detail-social-icon detail-comment-icon" src={theme === "dark" ? iosCommentDark : iosComment} alt="" /><div>{comments.map((comment) => {
          const person = peopleById.get(comment.personId);
          const reply = comments.find((item) => item.id === comment.replyTo);
          const replyPerson = peopleById.get(reply?.personId);
          return <div className="detail-comment" key={comment.id}><img src={person?.avatar} alt="" /><div><span><strong>{person?.name || "未知人物"}</strong><time>{formatCommentTime(comment.datetime, post.datetime)}</time></span><p>{replyPerson && <>回复 <b>{replyPerson.name}</b>：</>}{comment.text}</p></div></div>;
        })}</div></div>}
      </div> : null}
      {variant.slots?.compose && <div className="detail-compose"><span>发表评论：</span>{compose || <><NativeComposeSmileIcon /><NativeComposeImageIcon /></>}</div>}
    </div>
  );
});
