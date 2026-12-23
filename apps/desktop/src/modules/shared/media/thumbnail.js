const MORROW_MEDIA_PREFIX = "/api/morrow/media/";
const MORROW_THUMBNAIL_PREFIX = "/api/morrow/thumbnail/";

export function morrowThumbnailUrl(source = "") {
  const value = String(source?.src || source?.thumbSrc || source || "");
  if (!value.startsWith(MORROW_MEDIA_PREFIX)) return value;
  return `${MORROW_THUMBNAIL_PREFIX}${value.slice(MORROW_MEDIA_PREFIX.length)}`;
}
