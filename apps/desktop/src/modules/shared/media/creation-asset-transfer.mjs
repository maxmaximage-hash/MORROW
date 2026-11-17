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
    .map(creationAssetTransferReference)
    .filter(Boolean);
}

export function creationLibraryAssetHash(reference) {
  const value = String(reference || "").trim().toLowerCase();
  const match = value.match(/^morrow-library:\/\/sha256\/([a-f0-9]{64})$/);
  return match ? match[1] : "";
}
