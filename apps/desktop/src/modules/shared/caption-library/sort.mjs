export const DEFAULT_CAPTION_SORT = "most-used";
export const CAPTION_SORT_OPTIONS = Object.freeze([
  { value: "most-used", label: "引用最多" },
  { value: "recently-used", label: "最近引用" },
  { value: "newest", label: "最近新增" },
  { value: "original", label: "默认顺序" },
]);

function normalizeSort(value) {
  return CAPTION_SORT_OPTIONS.some((option) => option.value === value) ? value : DEFAULT_CAPTION_SORT;
}

export function captionUsageCount(entry) {
  return Number.isSafeInteger(entry?.usageCount) && entry.usageCount >= 0 ? entry.usageCount : 0;
}

function timestamp(value) {
  const parsed = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Equal values keep the Library's original order; never mutate its entries. */
export function sortCaptions(entries, mode = DEFAULT_CAPTION_SORT) {
  const sort = normalizeSort(mode);
  if (sort === "original") return [...entries];
  const valueOf = sort === "most-used"
    ? captionUsageCount
    : sort === "recently-used"
      ? (entry) => timestamp(entry.lastUsedAt)
      : (entry) => timestamp(entry.createdAt);
  return entries.map((entry, index) => ({ entry, index }))
    .sort((left, right) => valueOf(right.entry) - valueOf(left.entry) || left.index - right.index)
    .map(({ entry }) => entry);
}

export function captionSortStorageKey(libraryId, categoryId) {
  return `morrow.caption-library.sort.v1:${encodeURIComponent(libraryId || "")}:${encodeURIComponent(categoryId || "all")}`;
}

export function readCaptionSortPreference(libraryId, categoryId, storage) {
  if (!libraryId) return DEFAULT_CAPTION_SORT;
  try {
    return normalizeSort((storage || globalThis.localStorage)?.getItem(captionSortStorageKey(libraryId, categoryId)));
  } catch {
    return DEFAULT_CAPTION_SORT;
  }
}

export function writeCaptionSortPreference(libraryId, categoryId, mode, storage) {
  if (!libraryId) return;
  try {
    (storage || globalThis.localStorage)?.setItem(captionSortStorageKey(libraryId, categoryId), normalizeSort(mode));
  } catch { /* Remembering a view preference must not block the caption editor. */ }
}
