import { buildMomentsExportItems } from "./moments-export-order.js";

const textValue = (value) => typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
const imagesOf = (post) => Array.isArray(post?.images) ? post.images : [];
const hashValue = (value) => typeof value === "string" && /^(?:sha256:)?[a-f0-9]{64}$/i.test(value) ? value.replace(/^sha256:/i, "").toLowerCase() : "";
const nonempty = (value) => typeof value === "string" ? value.trim() : "";

function imageIdentity(image) {
  if (!image || typeof image !== "object") return {};
  const sourceRecords = [image.original, image.sourceIdentity, image.provenance, image].filter((value) => value && typeof value === "object" && !Array.isArray(value));
  const originalHash = [image.original?.sha256, image.original?.hash, image.original?.assetId, image.originalHash, image.originalSha256, ...sourceRecords.map((value) => value.fingerprint)].map(hashValue).find(Boolean) || "";
  const binding = sourceRecords.find((value) => nonempty(value.libraryIdentity) && nonempty(value.eagleItemId));
  const sourceKey = binding ? JSON.stringify([nonempty(binding.libraryIdentity), nonempty(binding.eagleItemId)]) : "";
  const source = typeof image.src === "string" ? image.src : "";
  const assetUrlHash = source.match(/^\/api\/morrow\/creation\/library-assets\/[a-f0-9]{32}\/(?:master|thumbnail)\/([a-f0-9]{64})(?:[?#]|$)/i)?.[1];
  const previewHash = [image.hash, image.assetId, assetUrlHash].map(hashValue).find(Boolean) || "";
  return { originalHash, sourceKey, previewHash, source };
}

// Strong contradictory identities always win over an identical preview or
// path. Do not decode/hash large data URLs: old images use exact src equality.
function matchStrength(left, right) {
  if (left.originalHash && right.originalHash) return left.originalHash === right.originalHash ? 4 : 0;
  if (left.sourceKey && right.sourceKey) return left.sourceKey === right.sourceKey ? 3 : 0;
  if (left.previewHash && right.previewHash) return left.previewHash === right.previewHash ? 2 : 0;
  return left.source && left.source === right.source ? 1 : 0;
}

/**
 * Inspect one project's saved posts against a candidate edit. This function
 * performs no I/O and never changes posts. Positions refer to the existing
 * export/display groups; an unsaved draft cannot renumber those groups.
 *
 * imageIndex is zero-based within a post; groupImageNumber is one-based in
 * delivery order (including continuous single-image posts in the same group).
 * For another image in an unsaved draft, groupNumber is null/isCurrentPost true.
 */
export function findMomentsDuplicates({ posts = [], candidatePost, previousPost = null, checkText = true, checkImages = true } = {}) {
  const result = { textMatches: [], imageMatches: [] };
  if (!candidatePost || typeof candidatePost !== "object") return result;
  const savedPosts = Array.isArray(posts) ? posts.filter((post) => post && typeof post === "object") : [];
  const targets = new Set([candidatePost.id, previousPost?.id].filter((id) => typeof id === "string" && id));
  const isCurrentPost = (post) => post === candidatePost || post === previousPost || targets.has(post.id);
  const positions = new Map();
  const imageOffsets = new Map();
  const items = buildMomentsExportItems(savedPosts).sort((left, right) => left.mainIndex - right.mainIndex || (left.subIndex || 0) - (right.subIndex || 0));
  for (const { post, mainIndex, subIndex } of items) {
    const offset = imageOffsets.get(mainIndex) || 0;
    positions.set(post, { postId: post.id || "", groupNumber: mainIndex, subIndex, imageOffset: offset });
    imageOffsets.set(mainIndex, offset + imagesOf(post).length);
  }
  const others = items.map((item) => item.post).filter((post) => !isCurrentPost(post));
  const text = textValue(candidatePost.text);
  if (checkText && text && (!previousPost || text !== textValue(previousPost.text))) {
    for (const post of others) {
      if (textValue(post.text) !== text) continue;
      const { imageOffset, ...position } = positions.get(post);
      result.textMatches.push(position);
    }
  }
  if (!checkImages) return result;
  const identities = new WeakMap();
  const identityOf = (image) => {
    if (!image || typeof image !== "object") return {};
    if (!identities.has(image)) identities.set(image, imageIdentity(image));
    return identities.get(image);
  };
  const candidateImages = imagesOf(candidatePost);
  const previousImages = imagesOf(previousPost);
  // Match the strongest unchanged pairs first. Each old occurrence can
  // suppress only one new occurrence, so adding the same image twice warns,
  // while reordering or importing the same original in-place does not.
  const pairs = [];
  for (const [nextIndex, nextImage] of candidateImages.entries()) {
    for (const [oldIndex, oldImage] of previousImages.entries()) {
      const strength = matchStrength(identityOf(nextImage), identityOf(oldImage));
      if (strength) pairs.push({ nextIndex, oldIndex, strength });
    }
  }
  pairs.sort((left, right) => right.strength - left.strength || left.nextIndex - right.nextIndex || left.oldIndex - right.oldIndex);
  const unchanged = new Set();
  const usedPrevious = new Set();
  for (const { nextIndex, oldIndex } of pairs) {
    if (unchanged.has(nextIndex) || usedPrevious.has(oldIndex)) continue;
    unchanged.add(nextIndex);
    usedPrevious.add(oldIndex);
  }
  const currentPosition = positions.get(savedPosts.find(isCurrentPost)) || { postId: candidatePost.id || "", groupNumber: null, subIndex: null, imageOffset: 0 };
  const location = (position, imageIndex, current) => ({ postId: position.postId, groupNumber: position.groupNumber, subIndex: position.subIndex, imageIndex, groupImageNumber: position.imageOffset + imageIndex + 1, isCurrentPost: current });
  for (const [imageIndex, image] of candidateImages.entries()) {
    if (unchanged.has(imageIndex)) continue;
    const identity = identityOf(image);
    const matches = [];
    for (const post of others) {
      for (const [otherIndex, otherImage] of imagesOf(post).entries()) {
        if (matchStrength(identity, identityOf(otherImage))) matches.push(location(positions.get(post), otherIndex, false));
      }
    }
    for (const [otherIndex, otherImage] of candidateImages.entries()) {
      if (otherIndex !== imageIndex && matchStrength(identity, identityOf(otherImage))) matches.push(location(currentPosition, otherIndex, true));
    }
    if (matches.length) result.imageMatches.push({ imageIndex, matches });
  }
  return result;
}
