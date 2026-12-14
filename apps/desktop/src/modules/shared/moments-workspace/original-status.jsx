import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ImageSquare } from "@phosphor-icons/react";
import "./original-status.css";

const PREFERENCE_KEY = "morrow.moments.show-missing-originals.v1";
const OriginalStatusContext = createContext(null);

export function originalInspectionKey(image) {
  const original = image?.original;
  return JSON.stringify([image?.id || "", image?.hash || "", original?.ref || "", original?.sha256 || "", original?.bytes || 0, original?.extension || ""]);
}

// This is a view preference, never part of the saved project or undo history.
export function OriginalStatusProvider({ images = [], scopeKey, refreshKey = 0, active = true, suppressed = false, children }) {
  const [enabled, setEnabled] = useState(() => {
    try { return window.localStorage.getItem(PREFERENCE_KEY) === "true"; } catch { return false; }
  });
  const [refresh, setRefresh] = useState(0);
  const [inspection, setInspection] = useState({ signature: "", state: "idle", results: new Map() });
  const items = new Map();
  for (const image of images) {
    if (!image || typeof image !== "object" || image.mediaType === "video") continue;
    const key = originalInspectionKey(image);
    // Only source identity is sent; thumbnails and encoded image data do not
    // cross IPC merely because the operator toggles a diagnostic overlay.
    items.set(key, { key, image: { id: image.id, hash: image.hash, original: image.original } });
  }
  const signature = JSON.stringify([scopeKey, [...items.keys()].sort()]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    if (!active || !enabled) return undefined;
    const onFocus = () => setRefresh((value) => value + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, enabled]);
  useEffect(() => {
    if (!active || !enabled || suppressed) return undefined;
    let stale = false;
    const entries = [...itemsRef.current.values()];
    setInspection({ signature, state: "checking", results: new Map() });
    const run = async () => {
      try {
        if (!window.desktop?.inspectOriginals) throw new Error("原图检查暂不可用，请重新打开最新版 MORROW");
        const response = entries.length ? await window.desktop.inspectOriginals({ images: entries }) : { results: [] };
        const results = new Map((response?.results || []).map((result) => [result.key, result]));
        if (entries.some(({ key }) => !["linked", "missing"].includes(results.get(key)?.status))) throw new Error("部分原图尚未完成检查，请关闭后重新开启");
        if (!stale) setInspection({ signature, state: "ready", results });
      } catch (error) {
        if (!stale) setInspection({ signature, state: "error", message: error?.message || "原图检查失败，请重试", results: new Map() });
      }
    };
    void run();
    return () => { stale = true; };
  }, [active, enabled, signature, refresh, refreshKey, suppressed]);
  const current = inspection.signature === signature ? inspection : { state: "checking", results: new Map() };
  const visible = active && enabled && !suppressed;
  const value = useMemo(() => ({
    enabled, visible, state: current.state, message: current.message, results: current.results,
    missingCount: [...current.results.values()].filter((item) => item.status === "missing").length,
    toggle() {
      setEnabled((previous) => {
        const next = !previous;
        try { window.localStorage.setItem(PREFERENCE_KEY, String(next)); } catch { /* Session-only preference remains usable. */ }
        return next;
      });
    },
  }), [enabled, visible, current.state, current.message, current.results]);
  return <OriginalStatusContext.Provider value={value}>{children}</OriginalStatusContext.Provider>;
}

export function OriginalStatusToggle({ disabled = false }) {
  const status = useContext(OriginalStatusContext);
  if (!status) return null;
  const label = status.enabled ? "隐藏未关联原图" : "显示未关联原图";
  const summary = status.state === "error" ? "检查失败" : status.state === "ready" ? `${status.missingCount} 张未关联` : "检查中…";
  return <span className="original-status-control" data-morrow-export-exclude>
    <button type="button" className={`original-status-toggle ${status.enabled ? "is-active" : ""}`} data-testid="original-status-toggle" aria-label={label} aria-pressed={status.enabled} disabled={disabled} onClick={status.toggle}><ImageSquare size={17} />{label}</button>
    {status.enabled && <small data-testid="original-status-summary" data-state={status.state} data-missing-count={status.state === "ready" ? status.missingCount : undefined} role="status" title={status.message || "红框表示当前照片没有可核验的原图；可拖入对应原图进行原位替换"}>{summary}</small>}
  </span>;
}

export function OriginalImageMarker({ image }) {
  const status = useContext(OriginalStatusContext);
  if (!status?.visible || status.state !== "ready") return null;
  const key = originalInspectionKey(image);
  const result = status.results.get(key);
  if (result?.status !== "missing") return null;
  return <span className="morrow-original-missing-marker" data-testid="original-missing-marker" data-original-key={key} data-morrow-export-exclude aria-label="未关联原图" title={result.message || "未关联原图"} />;
}

export function OriginalMissingCount({ images = [] }) {
  const status = useContext(OriginalStatusContext);
  if (!status?.visible || status.state !== "ready") return null;
  const count = images.filter((image) => status.results.get(originalInspectionKey(image))?.status === "missing").length;
  return count ? <em className="original-missing-count" data-morrow-export-exclude>{count} 张未关联原图</em> : null;
}
