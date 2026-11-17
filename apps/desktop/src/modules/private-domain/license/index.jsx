import { useState } from "react";
import { Check, Copy, Key, LockSimple, X } from "@phosphor-icons/react";
import { extractPastedLicenseToken } from "./admin-model.mjs";

export const licenseModule = Object.freeze({
  id: "private-domain.license",
  name: "用户授权",
  scope: "private-domain",
  description: "负责 MORROW 离线签名授权、设备绑定、有效期和启动门禁。",
});

async function licenseRequest(path, options = {}) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`/api/morrow/${path}`, { ...options, signal: controller.signal, headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "授权服务不可用");
    return result;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("授权服务响应超时，请恢复本地服务后重试。");
    throw error;
  } finally { window.clearTimeout(timer); }
}

export function formatLicenseDeadline(value) {
  if (!Number.isFinite(Date.parse(value))) return "未提供有效截止时间";
  return `${new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(value))}（北京时间 UTC+8）`;
}

function CopyButton({ value, label = "复制" }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  return <button type="button" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "已复制" : label}</button>;
}

export function LicenseGate({ status, checking, onActivated, preservedDraft = false, embedded = false }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function activate() {
    if (!token.trim() || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await licenseRequest("license-activate", { method: "POST", body: JSON.stringify({ token: extractPastedLicenseToken(token) }) });
      if (result.controlApplied) {
        setToken("");
        setMessage(result.valid ? "撤销凭证已记录，当前新授权仍有效。" : "撤销凭证已应用，此授权已停用。若需继续使用，请获取新的授权码。");
        onActivated(result);
        return;
      }
      if (!result.valid) {
        setMessage(result.message || "授权码无效");
        return;
      }
      setToken("");
      onActivated(result);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <main className={`license-lock-screen${embedded ? " license-lock-embedded" : ""}`}>
    <section className="license-lock-panel">
      <div className="license-lock-mark"><LockSimple size={24} weight="fill" /></div>
      <div className="license-lock-brand"><strong>MORROW</strong><span>用户授权</span></div>
      <p>{checking ? "正在验证授权…" : status?.message || "请输入管理员提供的授权码"}</p>
      {preservedDraft && <p className="license-draft-notice">本窗口中的草稿已保留，当前暂停编辑、保存和导出。续期后可在原位置继续；关闭窗口前请先续期同步。</p>}
      {status?.expiresAt && <p>授权截止：{formatLicenseDeadline(status.expiresAt)}</p>}
      <label>本机设备码
        <div className="license-device-code"><code>{status?.deviceCode || "正在读取…"}</code>{status?.deviceCode && <CopyButton value={status.deviceCode} label="复制设备码" />}</div>
      </label>
      <p>设备码仅用于识别这台电脑，本身没有有效期；有期限的是管理员签发的授权。</p>
      <label>授权码 / 离线撤销凭证
        <textarea autoFocus value={token} onChange={(event) => setToken(event.target.value)} placeholder="粘贴管理员发送的授权码或撤销凭证" disabled={checking || busy} />
      </label>
      {message && <div className="license-message error">{message}</div>}
      <button className="license-activate-button" type="button" onClick={activate} disabled={checking || busy || !token.trim()}><Key size={17} />{busy ? "正在验证…" : "应用授权或撤销凭证"}</button>
    </section>
  </main>;
}

export function LicenseStatusButton({ status, onClick }) {
  const admin = status?.reason === "admin" && status?.adminAvailable;
  return <button className="morrow-license-status-button" type="button" onClick={onClick} title={admin ? "管理员身份不受用户授权截止时间限制" : formatLicenseDeadline(status?.expiresAt)}><Key size={14} /><span>{admin ? "管理员 · 授权信息" : `授权至 ${formatLicenseDeadline(status?.expiresAt).replace("（北京时间 UTC+8）", "")} · 续期`}</span></button>;
}

export function LicenseStatusDialog({ status, onActivated, onClose }) {
  const admin = status?.reason === "admin" && status?.adminAvailable;
  return <div className="license-admin-backdrop license-status-backdrop" role="dialog" aria-modal="true" aria-label="本机授权信息">
    <section className="license-status-dialog">
      <header><strong>本机授权与续期</strong><button type="button" onClick={onClose} aria-label="关闭授权信息"><X size={18} /></button></header>
      {admin && <p className="license-admin-notice">当前为管理员身份，不受用户授权到期时间限制。到期验证应在普通用户设备或隔离用户环境进行。</p>}
      <LicenseGate status={status} checking={false} onActivated={onActivated} embedded />
    </section>
  </div>;
}

export function LicenseCloseConfirmation({ onDecision }) {
  return <div className="license-admin-backdrop license-close-backdrop" role="alertdialog" aria-modal="true" aria-label="未同步草稿退出确认">
    <section className="license-close-dialog">
      <strong>草稿尚未安全同步</strong>
      <p>授权已失效，当前未同步内容仅保留在这个窗口中。续期后可继续编辑并同步；现在退出可能丢失这些内容。</p>
      <div><button type="button" autoFocus onClick={() => onDecision(false)}>取消退出，等待续期</button><button type="button" onClick={() => onDecision(true)}>放弃未同步内容并退出</button></div>
    </section>
  </div>;
}

export { LicenseAdminCenter as LicenseAdminDialog } from "./admin-center.jsx";
