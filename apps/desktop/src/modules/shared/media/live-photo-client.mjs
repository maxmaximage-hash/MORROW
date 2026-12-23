// Browser-side Live Photo handling. The Host owns package parsing and keeps
// the original package intact; the renderer only requests display derivatives.
export const MOMENTS_IMAGE_ACCEPT = "image/*,.livp,.libp";
export const MOMENTS_MEDIA_ACCEPT = `${MOMENTS_IMAGE_ACCEPT},video/*`;

export function isLivePhotoFile(file) {
  return /\.(?:livp|libp)$/i.test(String(file?.name || ""));
}

export function isLivePhotoMedia(media) {
  return Boolean(media && typeof media === "object" && (media.mediaType === "live-photo" || media.livePhoto?.video));
}

// Older planner records can retain only the package name or original binding.
export function isPublishLivePhoto(media) {
  return isLivePhotoMedia(media) || isLivePhotoFile(media)
    || /^\.(?:livp|libp)$/i.test(media?.original?.extension || "");
}

export function isLivePhotoEnabled(media) {
  return isLivePhotoMedia(media) && media.livePhotoEnabled !== false;
}

export function livePhotoMotionSource(media) {
  return isLivePhotoEnabled(media) ? String(media.livePhoto?.video?.src || "") : "";
}

export function readMediaFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`无法读取文件：${file?.name || "图片"}`));
    reader.readAsDataURL(file);
  });
}

async function importPersistentLivePhoto(media, fileName) {
  const response = await fetch("/api/morrow/moments-media-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ media: [media] }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.media?.[0]?.src) throw new Error(result.error || `Live Photo 导入失败：${fileName}`);
  return result.media[0];
}

export async function importLivePhotoFile(file, { stableMedia = false } = {}) {
  const sourcePath = String(globalThis.window?.desktop?.getFilePath?.(file) || file?.path || "").trim();
  if (sourcePath) {
    // A native drag refers to a local original. Register that source directly;
    // never fall back to uploading the whole package into a network Library.
    const response = await fetch("/api/morrow/creation/import-project-images", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePaths: [sourcePath] }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.images?.[0]?.src) throw new Error(result.error || `Live Photo 导入失败：${file.name}`);
    // Chat archives don't use the creation project's hydration lifecycle.
    // Map those imports to persistent media URLs before saving any message.
    return stableMedia ? importPersistentLivePhoto(result.images[0], file.name) : result.images[0];
  }
  const dataUrl = await readMediaFileDataUrl(file);
  return importPersistentLivePhoto({ src: dataUrl, name: file.name, mediaType: "live-photo" }, file.name);
}
