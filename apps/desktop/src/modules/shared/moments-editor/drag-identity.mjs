const MAX_PERSISTENT_DRAG_ID_LENGTH = 128;

function compactPrefix(value) {
  const prefix = String(value || "moments-image")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return prefix || "moments-image";
}

export function momentsDragItemId({ prefix = "moments-image", index = 0, persistentId = "" } = {}) {
  const id = String(persistentId || "");
  if (id && id.length <= MAX_PERSISTENT_DRAG_ID_LENGTH && !/^data:/i.test(id)) return id;
  return `${compactPrefix(prefix)}-${Math.max(0, Number(index) || 0)}`;
}

export function momentsDragItemIds(images = [], { prefix = "moments-image", getPersistentId } = {}) {
  return images.map((image, index) => momentsDragItemId({
    prefix,
    index,
    persistentId: getPersistentId?.(image, index) || "",
  }));
}

