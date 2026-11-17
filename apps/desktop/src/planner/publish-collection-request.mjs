export function copyTextToClipboardBestEffort(text = "", environment = {}) {
  const value = String(text || "");
  if (!value) return false;
  const documentApi = environment.documentApi || globalThis.document;
  const navigatorApi = environment.navigatorApi || globalThis.navigator;

  if (documentApi?.body && typeof documentApi.createElement === "function") {
    const textarea = documentApi.createElement("textarea");
    try {
      textarea.value = value;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      documentApi.body.appendChild(textarea);
      textarea.select();
      if (documentApi.execCommand?.("copy")) return true;
    } catch {
      // Clipboard copying is a convenience. Collection must continue even if
      // the browser refuses the legacy synchronous copy path.
    } finally {
      textarea.remove?.();
    }
  }

  if (navigatorApi?.clipboard?.writeText) return navigatorApi.clipboard.writeText(value);
  return false;
}

export function startPublishCollectionRequest({ request, copyText = () => false }) {
  // Start the Host request before touching the system clipboard. Electron's
  // clipboard Promise can remain pending indefinitely on some macOS sessions;
  // it is a convenience and must never gate the material collection workflow.
  const requestPromise = request();
  queueMicrotask(() => {
    Promise.resolve()
      .then(copyText)
      .catch(() => false);
  });
  return requestPromise;
}
