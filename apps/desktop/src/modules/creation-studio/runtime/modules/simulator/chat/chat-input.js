export function firstDroppedImage(files = []) {
  return Array.from(files || []).find((file) => String(file?.type || "").startsWith("image/") || /\.(?:livp|libp)$/i.test(String(file?.name || ""))) || null;
}

export function dataTransferHasImage(items = [], types = []) {
  // MIME is not reliable before native drop. firstDroppedImage validates the
  // exposed file afterwards, so arbitrary documents never become messages.
  return Array.from(types || []).includes("Files")
    || Array.from(items || []).some((item) => item?.kind === "file");
}

export function eventOccurredWithin(event, node) {
  if (!event || !node) return false;
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  if (path.includes(node)) return true;
  return typeof node.contains === "function" && node.contains(event.target);
}
