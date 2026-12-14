const endpoint = "/api/morrow/creation/caption-library";

async function captionRequest(path = "", options = {}) {
  const { timeoutMs, ...requestOptions } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || (options.method ? 30_000 : 120_000));
  try {
    const response = await fetch(`${endpoint}${path}`, {
      ...requestOptions,
      signal: controller.signal,
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || "文案库操作失败，请重试"), { status: response.status });
    return result;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("文案库请求超时，请稍后重试");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const usageQueueKey = "morrow.caption-library.pending-usage.v1";
const usageRequests = new Map();

function readUsageQueue() {
  const raw = localStorage.getItem(usageQueueKey);
  const queue = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(queue)) throw new Error("引用次数待同步记录无法读取，请保留当前窗口并重试");
  return queue;
}

function removePendingUsage(eventId) {
  localStorage.setItem(usageQueueKey, JSON.stringify(readUsageQueue().filter((item) => item.eventId !== eventId)));
}

async function sendUsage(event) {
  if (usageRequests.has(event.eventId)) return usageRequests.get(event.eventId);
  const task = captionRequest(`/${encodeURIComponent(event.entryId)}/usage`, {
    method: "POST", timeoutMs: 10_000,
    body: JSON.stringify({
      libraryId: event.libraryId,
      eventId: event.eventId,
      // Selections queued by 5.39 were saved before the first history snapshot.
      // Keep their receipt for idempotency without adding the same use again.
      ...(event.historyVersion === undefined ? { includedInHistory: true } : {}),
    }),
  }).then((result) => { removePendingUsage(event.eventId); return result; }, (error) => {
    // A deleted caption no longer has a counter. Never recreate it from a retry.
    if (error.status === 404) removePendingUsage(event.eventId);
    throw error;
  }).finally(() => usageRequests.delete(event.eventId));
  usageRequests.set(event.eventId, task);
  return task;
}

/** Called only after the editor confirms its content was durably saved. */
export function recordCaptionUsage(entryId, libraryId, eventId) {
  const queue = readUsageQueue();
  const existing = queue.find((item) => item.eventId === eventId);
  if (existing && (existing.entryId !== entryId || existing.libraryId !== libraryId)) throw new Error("引用记录不一致，请重新打开文案库");
  const event = existing || { entryId, libraryId, eventId, historyVersion: 1 };
  if (!existing) localStorage.setItem(usageQueueKey, JSON.stringify([...queue, event]));
  return sendUsage(event);
}

export async function listCaptions() {
  let result = await captionRequest();
  let failed = false;
  let changed = false;
  // Retry only the active Library's successfully applied selections. The queue
  // survives reloads and stores IDs only; the server deduplicates indefinitely.
  for (const event of readUsageQueue().filter((item) => item.libraryId === result.libraryId)) {
    try { await sendUsage(event); changed = true; }
    catch (error) {
      if (error.status !== 404) { failed = true; break; }
    }
  }
  if (changed) result = await captionRequest();
  return { ...result, usageSyncPending: failed };
}

export async function addCaption(text, libraryId, categoryId = "") {
  const targetLibraryId = libraryId || (await listCaptions()).libraryId;
  return captionRequest("", { method: "POST", body: JSON.stringify({ text, categoryId, libraryId: targetLibraryId }) });
}

export function updateCaption(entry, text, libraryId, categoryId) {
  return captionRequest(`/${encodeURIComponent(entry.id)}`, {
    method: "PATCH",
    body: JSON.stringify({ text, categoryId, expectedUpdatedAt: entry.updatedAt, libraryId }),
  });
}

export function addCaptionCategory(name, libraryId) {
  return captionRequest("/categories", { method: "POST", body: JSON.stringify({ name, libraryId }) });
}

export function renameCaptionCategory(category, name, libraryId) {
  return captionRequest(`/categories/${encodeURIComponent(category.id)}`, {
    method: "PATCH", body: JSON.stringify({ name, expectedUpdatedAt: category.updatedAt, libraryId }),
  });
}

export function deleteCaptionCategory(category, libraryId) {
  return captionRequest(`/categories/${encodeURIComponent(category.id)}`, {
    method: "DELETE", body: JSON.stringify({ expectedUpdatedAt: category.updatedAt, libraryId }),
  });
}

export function deleteCaption(entry, libraryId) {
  return captionRequest(`/${encodeURIComponent(entry.id)}`, {
    method: "DELETE",
    body: JSON.stringify({ expectedUpdatedAt: entry.updatedAt, libraryId }),
  });
}
