const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const CREATION_LIBRARY_REF_PREFIX = "morrow-library://sha256/";

function normalizedHash(value) {
  const hash = String(value || "").trim().toLowerCase();
  return SHA256_PATTERN.test(hash) ? hash : "";
}

/**
 * Convert a simulator image into a portable Library identity before it crosses
 * into another MORROW module. Session URLs only exist for creation preview.
 */
export function creationAssetTransferReference(image) {
  if (image && typeof image === "object") {
    const hash = normalizedHash(image.hash || String(image.assetId || "").replace(/^sha256:/, ""));
    if (hash) return `${CREATION_LIBRARY_REF_PREFIX}${hash}`;
    return String(image.src || image.thumbSrc || "").trim();
  }
  return String(image || "").trim();
}

export function creationAssetTransferReferences(images) {
  return (Array.isArray(images) ? images : [])
    .map((image) => {
      const src = creationAssetTransferReference(image);
      if (!src) return null;
      // Keep the package identity and motion derivative when sharing a Live
      // Photo with the content library or planner. Preview session URLs expire.
      if (image && typeof image === "object" && image.livePhoto?.video) {
        const { src: ignoredVideoSrc, ...video } = image.livePhoto.video;
        const { thumbSrc, ...source } = image;
        return { ...source, src, mediaType: "live-photo", livePhoto: { ...image.livePhoto, video } };
      }
      if (image?.original && image.hash) {
        // Preserve the exact original even if several files share one master.
        const { id, name, hash, assetId, original } = image;
        return { id, name, hash, assetId, original, src, mediaType: "image" };
      }
      return src;
    })
    .filter(Boolean);
}

export function creationLibraryAssetHash(reference) {
  const value = String(reference || "").trim().toLowerCase();
  const match = value.match(/^morrow-library:\/\/sha256\/([a-f0-9]{64})$/);
  return match ? match[1] : "";
}
