function waitForTwoFrames() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function refreshPrivacyPreviewForCapture(privacyCanvas, timeoutMs, required = false) {
  if (!privacyCanvas?.refresh) {
    if (required) throw new Error("聊天打码画布尚未准备完成，已停止导出以避免生成未打码图片");
    return;
  }
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = globalThis.setTimeout(
      () => reject(new Error("聊天打码刷新超时，已停止导出以避免生成错位图片")),
      timeoutMs,
    );
  });
  try {
    await Promise.race([
      Promise.resolve().then(() => privacyCanvas.refresh()),
      timeout,
    ]);
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

async function refreshPrivacyPreviewForRestore(privacyCanvas, timeoutMs) {
  if (!privacyCanvas?.refresh) return;
  let timeoutId;
  const timeout = new Promise((resolve) => {
    timeoutId = globalThis.setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([
      Promise.resolve().then(() => privacyCanvas?.refresh?.()).catch(() => undefined),
      timeout,
    ]);
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

export async function prepareChatPrivacyExport({
  messages,
  privacyCanvas,
  freezeStatus,
  restoreStatus,
  requirePrivacy = false,
  waitForLayout = waitForTwoFrames,
  captureRefreshTimeoutMs = 5_000,
  restoreRefreshTimeoutMs = 1_500,
} = {}) {
  await freezeStatus?.();
  const previousScrollTop = Number(messages?.scrollTop) || 0;
  if (messages) {
    messages.style.setProperty("--wechat-export-scroll-top", `${previousScrollTop}px`);
    messages.classList.add("is-export-scroll-frozen");
    messages.scrollTop = 0;
  }
  try {
    await waitForLayout();
    await refreshPrivacyPreviewForCapture(privacyCanvas, captureRefreshTimeoutMs, requirePrivacy);
    await waitForLayout();
  } catch (error) {
    if (messages) {
      messages.classList.remove("is-export-scroll-frozen");
      messages.style.removeProperty("--wechat-export-scroll-top");
      messages.scrollTop = previousScrollTop;
    }
    await restoreStatus?.();
    await waitForLayout();
    throw error;
  }

  let restored = false;
  return async function restoreChatPrivacyPreview() {
    if (restored) return;
    restored = true;
    if (messages) {
      messages.classList.remove("is-export-scroll-frozen");
      messages.style.removeProperty("--wechat-export-scroll-top");
      messages.scrollTop = previousScrollTop;
    }
    await restoreStatus?.();
    await waitForLayout();
    await refreshPrivacyPreviewForRestore(privacyCanvas, restoreRefreshTimeoutMs);
    await waitForLayout();
  };
}

export async function prepareChatPixelCapture({
  privacyCanvas,
  freezeStatus,
  restoreStatus,
  requirePrivacy = false,
  waitForLayout = waitForTwoFrames,
  captureRefreshTimeoutMs = 5_000,
  restoreRefreshTimeoutMs = 1_500,
} = {}) {
  await freezeStatus?.();
  try {
    await waitForLayout();
    await refreshPrivacyPreviewForCapture(privacyCanvas, captureRefreshTimeoutMs, requirePrivacy);
    await waitForLayout();
  } catch (error) {
    await restoreStatus?.();
    await waitForLayout();
    throw error;
  }

  let restored = false;
  return {
    async refresh() {
      await waitForLayout();
      await refreshPrivacyPreviewForCapture(privacyCanvas, captureRefreshTimeoutMs, requirePrivacy);
      await waitForLayout();
    },
    async restore() {
      if (restored) return;
      restored = true;
      await restoreStatus?.();
      await waitForLayout();
      await refreshPrivacyPreviewForRestore(privacyCanvas, restoreRefreshTimeoutMs);
      await waitForLayout();
    },
  };
}
