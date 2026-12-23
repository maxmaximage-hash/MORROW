import { useEffect, useRef, useState } from "react";
import { Check, Copy, X } from "@phosphor-icons/react";

const PACKAGES = ["3980", "6600", "私人订制"];

export function deliveryErrorMessage(error) {
  return String(error?.message || error || "交付失败，请重试。")
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

export default function DeliveryCopyDialog({ projectId, currentFilePath, copy, required, onClose, onSaved }) {
  const panel = useRef(null);
  const output = useRef(null);
  const [text, setText] = useState(copy || "");
  const [standards, setStandards] = useState(null);
  const [packageName, setPackageName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const result = typeof copy === "string";
  const packages = required && packageName ? [packageName] : PACKAGES;

  useEffect(() => {
    const node = panel.current;
    node.showModal();
    let closed = false;
    if (!result) {
      window.desktop.deliveryCopy({ action: "get", projectId, currentFilePath }).then((value) => {
        if (closed) return;
        setPackageName(value.packageName);
        setStandards(value.standards);
        const index = required ? 0 : PACKAGES.indexOf(value.packageName);
        if (index >= 0) requestAnimationFrame(() => node.querySelectorAll("textarea")[index]?.focus());
      }).catch((failure) => { if (!closed) setError(deliveryErrorMessage(failure)); });
    }
    return () => { closed = true; node.close(); };
  }, [projectId, result]);

  async function saveStandards() {
    if (!standards || saving) return;
    setSaving(true);
    setError("");
    try {
      await window.desktop.deliveryCopy({ action: "save", projectId, currentFilePath, standards });
      onSaved();
    } catch (failure) {
      setError(deliveryErrorMessage(failure));
      setSaving(false);
    }
  }

  async function copyText() {
    setError("");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      output.current?.focus();
      output.current?.select();
      setError("已选中文案，请按 ⌘C 复制。");
    }
  }

  return <dialog ref={panel} className="delivery-copy-dialog" data-testid="delivery-copy-dialog"
    data-morrow-export-exclude aria-labelledby="delivery-copy-title"
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <header>
      <strong id="delivery-copy-title">交付文案</strong>
      {result ? <button type="button" className="primary" data-testid="delivery-copy-confirm" onClick={copyText} disabled={!text.trim()}>
        {copied ? <><Check size={16} />已复制</> : <><Copy size={16} />复制</>}
      </button> : <button type="button" className="primary" data-testid="delivery-copy-save" onClick={saveStandards} disabled={!standards || saving || Boolean(required && !standards[packageName]?.trim())}>
        {saving ? "保存中…" : required ? "保存并继续交付" : "保存"}
      </button>}
      <button type="button" aria-label="关闭交付文案" onClick={onClose} disabled={saving}><X size={20} /></button>
    </header>
    {result ? <textarea ref={output} aria-label="交付文案内容" data-testid="delivery-copy-text"
      value={text} onChange={(event) => { setText(event.target.value); setCopied(false); setError(""); }} />
      : standards && <div className="delivery-standards">
        {packages.map((name) => <label key={name}>
          <strong>{name}</strong>
          <textarea aria-label={name + " 交付标准"} data-testid="delivery-standard" disabled={saving}
            value={standards[name] || ""} onChange={(event) => { setStandards({ ...standards, [name]: event.target.value }); setError(""); }} />
        </label>)}
      </div>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
