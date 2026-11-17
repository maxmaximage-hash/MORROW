export function firstDroppedImage(files = []) {
  return Array.from(files || []).find((file) => String(file?.type || "").startsWith("image/")) || null;
}

export function dataTransferHasImage(items = []) {
  return Array.from(items || []).some((item) => (
    item?.kind === "file"
    && String(item?.type || "").startsWith("image/")
  ));
}

export function eventOccurredWithin(event, node) {
  if (!event || !node) return false;
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  if (path.includes(node)) return true;
  return typeof node.contains === "function" && node.contains(event.target);
}
