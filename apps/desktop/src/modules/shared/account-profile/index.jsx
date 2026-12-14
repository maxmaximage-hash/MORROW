import { MOMENTS_IMAGE_ACCEPT, isLivePhotoFile, importLivePhotoFile } from "../media/live-photo-client.mjs";
import { useRef } from "react";
import { ArrowCounterClockwise, ImageSquare, PencilSimple, User, X } from "@phosphor-icons/react";
import { defineModule } from "../../../platform/modules";
import { useMomentsExternalImageDrop } from "../moments-editor/index.jsx";
export { normalizeProfileForPreview, profileValueOrPlaceholder } from "./profile.js";

export const accountProfileModule = defineModule({
  id: "shared.account-profile",
  name: "账号资料",
  scope: "shared",
  description: "统一承载头像、背景图、昵称与签名。",
});

export function ProfileAssetUploaders({ profile, onUpload, onRecrop, className = "" }) {
  const avatarDrop = useMomentsExternalImageDrop((files) => onUpload?.("avatar", files));
  const coverDrop = useMomentsExternalImageDrop((files) => onUpload?.("cover", files));
  return (
    <div className={`two-uploaders ${className}`.trim()}>
      <div className="asset-slot avatar-slot">
        <label className={`asset-uploader avatar-uploader${avatarDrop.isExternalDragActive ? " is-external-drag" : ""}`} {...avatarDrop.dropProps}>
          {profile.avatar ? <img src={profile.avatar} alt="头像" /> : <User size={25} />}
          <span>{profile.avatar ? "更换头像" : "上传头像"}</span>
          <input type="file" accept={MOMENTS_IMAGE_ACCEPT} hidden onChange={(event) => { onUpload?.("avatar", event.target.files); event.target.value = ""; }} />
        </label>
        {profile.avatar && <button className="recrop-button" type="button" onClick={() => onRecrop?.("avatar")} aria-label="重新裁切头像"><PencilSimple size={13} weight="bold" /></button>}
      </div>
      <div className="asset-slot cover-slot">
        <label className={`asset-uploader cover-uploader${coverDrop.isExternalDragActive ? " is-external-drag" : ""}`} {...coverDrop.dropProps}>
          {profile.cover ? <img src={profile.cover} alt="背景" /> : <ImageSquare size={25} />}
          <span>{profile.cover ? "更换背景" : "上传背景图"}</span>
          <input type="file" accept={MOMENTS_IMAGE_ACCEPT} hidden onChange={(event) => { onUpload?.("cover", event.target.files); event.target.value = ""; }} />
        </label>
        {profile.cover && <button className="recrop-button" type="button" onClick={() => onRecrop?.("cover")} aria-label="重新裁切背景图"><PencilSimple size={13} weight="bold" /></button>}
      </div>
    </div>
  );
}

export function readProfileImage(files) {
  const file = files?.[0];
  if (!file) return Promise.resolve(null);
  const sourcePath = String(window.desktop?.getFilePath?.(file) || file?.path || "").trim();
  const sourceName = String(file.name || "");
  if (isLivePhotoFile(file)) return importLivePhotoFile(file).then((image) => ({ ...image, sourcePath, sourceName }));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ src: String(reader.result || ""), sourcePath, sourceName });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function loadProfileImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

export async function cropProfileImage({ src, key, x, y, zoom }) {
  const image = await loadProfileImage(src);
  const aspect = key === "avatar" ? 1 : 39 / 35;
  const outputWidth = key === "avatar" ? 800 : 1170;
  const outputHeight = key === "avatar" ? 800 : 1050;
  const sourceAspect = image.naturalWidth / image.naturalHeight;
  let cropWidth;
  let cropHeight;
  if (sourceAspect > aspect) {
    cropHeight = image.naturalHeight / zoom;
    cropWidth = cropHeight * aspect;
  } else {
    cropWidth = image.naturalWidth / zoom;
    cropHeight = cropWidth / aspect;
  }
  const left = (image.naturalWidth - cropWidth) * (x / 100);
  const top = (image.naturalHeight - cropHeight) * (y / 100);
  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const context = canvas.getContext("2d");
  context.drawImage(image, left, top, cropWidth, cropHeight, 0, 0, outputWidth, outputHeight);
  return canvas.toDataURL("image/jpeg", 0.94);
}

export function ProfileCropModal({ cropper, setCropper, onCancel, onConfirm, busy }) {
  const dragRef = useRef(null);
  const isAvatar = cropper.key === "avatar";

  function startDrag(event) {
    dragRef.current = { clientX: event.clientX, clientY: event.clientY, x: cropper.x, y: cropper.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event) {
    if (!dragRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const nextX = dragRef.current.x - ((event.clientX - dragRef.current.clientX) / rect.width) * 100 / cropper.zoom;
    const nextY = dragRef.current.y - ((event.clientY - dragRef.current.clientY) / rect.height) * 100 / cropper.zoom;
    setCropper((current) => ({ ...current, x: Math.max(0, Math.min(100, nextX)), y: Math.max(0, Math.min(100, nextY)) }));
  }

  return (
    <div className="crop-overlay" role="dialog" aria-modal="true" aria-label={isAvatar ? "裁切头像" : "裁切背景图"}>
      <div className="crop-modal">
        <div className="crop-header">
          <div><span>图片裁切</span><strong>{isAvatar ? "头像 · 1:1" : "朋友圈背景 · 39:35"}</strong></div>
          <button onClick={onCancel} aria-label="关闭裁切"><X size={19} /></button>
        </div>
        <div className="crop-workspace">
          <div
            className={`crop-stage ${isAvatar ? "crop-stage-avatar" : "crop-stage-cover"}`}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerCancel={() => { dragRef.current = null; }}
          >
            <img src={cropper.src} alt="裁切预览" draggable="false" style={{ objectPosition: `${cropper.x}% ${cropper.y}%`, transform: `scale(${cropper.zoom})`, transformOrigin: `${cropper.x}% ${cropper.y}%` }} />
            <span className="crop-grid" aria-hidden="true" />
          </div>
          <p>拖动图片调整取景区域；需要更精确时可使用下方滑杆。</p>
          <div className="crop-controls">
            <label><span>缩放</span><input type="range" min="1" max="3" step="0.01" value={cropper.zoom} onChange={(event) => setCropper({ ...cropper, zoom: Number(event.target.value) })} /></label>
            <label><span>水平位置</span><input type="range" min="0" max="100" step="1" value={cropper.x} onChange={(event) => setCropper({ ...cropper, x: Number(event.target.value) })} /></label>
            <label><span>垂直位置</span><input type="range" min="0" max="100" step="1" value={cropper.y} onChange={(event) => setCropper({ ...cropper, y: Number(event.target.value) })} /></label>
          </div>
        </div>
        <div className="crop-actions">
          <button className="crop-reset" onClick={() => setCropper({ ...cropper, x: 50, y: 50, zoom: 1 })}><ArrowCounterClockwise size={16} />重置</button>
          <div><button onClick={onCancel}>取消</button><button className="crop-confirm" onClick={onConfirm} disabled={busy}>{busy ? "处理中…" : "使用此裁切"}</button></div>
        </div>
      </div>
    </div>
  );
}
