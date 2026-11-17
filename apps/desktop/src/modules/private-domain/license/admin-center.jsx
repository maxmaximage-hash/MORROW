import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, ArrowLeft, ArrowRight, Check, Clock, Copy, Key, MagnifyingGlass, Plus, ShieldCheck, X } from "@phosphor-icons/react";
import { beijingDateTimeInput, beijingDateTimeValue, buildLicenseDelivery, buildRevocationDelivery, deviceHasCompleteControl, filterLicenseDevices, fullAdminDeviceCode, groupLicenseRecords, isAdminDeviceCode, normalizeAdminDeviceCode, recordHasControl, shortAdminDeviceCode } from "./admin-model.mjs";

const DAY_MS = 86_400_000;
const STATUS = { current: "期限内", soon: "即将到期", expired: "已到期", control: "已生成停用凭证", unknown: "期限待核对" };
const PERIODS = [{ days: 7, label: "7 天" }, { days: 30, label: "30 天" }, { days: 90, label: "90 天" }, { days: 365, label: "1 年" }, { days: 0, label: "自定义" }];

function dateText(value, seconds = false) {
  if (!Number.isFinite(Date.parse(value))) return "未记录";
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false }).format(new Date(value));
}

async function request(endpoint, options = {}) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`/api/morrow/${endpoint}`, { ...options, signal: controller.signal, headers: options.body ? { "Content-Type": "application/json" } : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "授权管理服务暂时不可用");
    return data;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error(options.method === "POST" ? "请求超时，操作结果尚未确认。请返回列表刷新签发历史后再决定是否重试，避免重复签发。" : "读取授权记录超时，请检查本地服务后重新加载。");
    if (error instanceof TypeError) throw new Error("无法连接本地授权服务，请确认 MORROW 正在运行，然后重试。");
    throw error;
  } finally { window.clearTimeout(timer); }
}

export function LicenseAdminCenter({ onClose }) {
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(document.activeElement);
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [selectedKey, setSelectedKey] = useState("");
  const [detailTab, setDetailTab] = useState("overview");
  const [screen, setScreen] = useState("overview");
  const [form, setForm] = useState(null);
  const [success, setSuccess] = useState(null);
  const [danger, setDanger] = useState(null);
  const [now, setNow] = useState(Date.now());
  const groups = useMemo(() => groupLicenseRecords(records, now), [records, now]);
  const filtered = useMemo(() => filterLicenseDevices(groups, search, filter), [groups, search, filter]);
  const selected = filtered.find((group) => group.key === selectedKey) || filtered[0] || null;
  const currentCount = groups.filter((group) => group.status === "current" || group.status === "soon").length;
  const soonCount = groups.filter((group) => group.status === "soon").length;
  const unread = loading || Boolean(error && !records.length);

  async function load() {
    setLoading(true);
    setError("");
    try { const result = await request("license-admin"); if (!Array.isArray(result.records)) throw new Error("授权记录响应不完整，请重新加载。"); setRecords(result.records); setNow(Date.now()); }
    catch (failure) { setError(failure.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => () => previousFocusRef.current?.focus?.(), []);
  useEffect(() => {
    const focus = window.requestAnimationFrame(() => dialogRef.current?.querySelector("[data-license-autofocus]")?.focus());
    return () => window.cancelAnimationFrame(focus);
  }, [screen]);
  useEffect(() => {
    const dialog = dialogRef.current;
    function handleKey(event) {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (busy) return;
        if (screen !== "overview") { setScreen("overview"); setError(""); } else onClose();
      }
      if (event.key === "Tab") {
        const nodes = [...dialog.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex='0']")].filter((node) => node.getClientRects().length);
        if (!nodes.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    // Keep Escape and the focus loop available during the layout frame in
    // which a nested flow has just unmounted its previously focused control.
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [screen, busy, onClose]);

  function openForm(group = null) {
    const start = group ? Math.max(Date.now(), Date.parse(group.latest.expiresAt) || 0) : Date.now();
    setForm({ mode: group ? "renew" : "new", subject: group?.subject || "", deviceCode: group ? fullAdminDeviceCode(group.deviceCode) : "", start, period: 30, expires: beijingDateTimeInput(start + 30 * DAY_MS), touched: false });
    setScreen("form"); setError(""); setCopied("");
  }

  async function copyText(text, key) {
    try { await navigator.clipboard.writeText(text); setCopied(key); setError((current) => current.startsWith("复制失败") ? "" : current); }
    catch { setError("复制失败，请展开凭证后手动选择复制。"); }
  }

  function selectGroup(group) { setSelectedKey(group.key); setDetailTab("overview"); setCopied(""); }
  function showSuccess(record, token = "", scope = "") { setSuccess({ record, token, scope }); setScreen("success"); setCopied(""); }

  async function issue(event) {
    event.preventDefault();
    const expiry = Date.parse(beijingDateTimeValue(form.expires));
    if (!form.subject.trim() || !isAdminDeviceCode(form.deviceCode) || !Number.isFinite(expiry) || expiry <= Date.now()) { setError("请填写用户名称、完整有效设备码和未来的截止时间。"); return; }
    setBusy(true); setError("");
    try {
      const result = await request("license-admin-issue", { method: "POST", body: JSON.stringify({ subject: form.subject.trim(), deviceCode: normalizeAdminDeviceCode(form.deviceCode), expiresAt: beijingDateTimeValue(form.expires) }) });
      if (!result.record?.token) throw new Error("服务未返回可交付的授权凭证，请重试。");
      setRecords(result.records || [result.record, ...records]); setSelectedKey(normalizeAdminDeviceCode(result.record.deviceCode)); setFilter("all"); setSearch(""); showSuccess(result.record);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function confirmStop() {
    if (!danger || busy) return;
    setBusy(true); setError("");
    try {
      const payload = danger.scope === "device" ? { deviceCode: danger.group.deviceCode, scope: "device" } : { licenseId: danger.record.licenseId };
      const result = await request("license-admin-revoke", { method: "POST", body: JSON.stringify(payload) });
      const record = { ...(result.record || danger.record || danger.group.latest), revocationTargetCount: result.targetCount || result.record?.revocationTargetCount };
      const token = result.revocationToken || record.revocationToken || result.token;
      if (!token) throw new Error("服务未返回停用凭证，请重试。");
      if (result.records) setRecords(result.records);
      showSuccess(record, token, result.scope === "device" || record.revocationScope === "device" ? "device" : danger.scope);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  function stop(group, record = null) { setDanger({ group, record, scope: record ? "record" : "device" }); setError(""); setScreen("stop"); }
  const formValid = form && form.subject.trim() && isAdminDeviceCode(form.deviceCode) && Number.isFinite(Date.parse(beijingDateTimeValue(form.expires))) && Date.parse(beijingDateTimeValue(form.expires)) > Date.now();

  return <div className="license-admin-backdrop license-center-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy && screen === "overview") onClose(); }}>
    <section ref={dialogRef} className={`license-admin-dialog license-center license-center--${screen}`} role="dialog" aria-modal="true" aria-labelledby="license-center-title">
      <header className="license-center-header">
        <div><span>MORROW · ACCESS</span><h1 id="license-center-title">用户授权</h1><p>以用户设备为中心，管理授权、续期与交付。</p></div>
        <div className="license-center-header-actions">{screen === "overview" && <><button type="button" className="license-button subtle" disabled={loading} onClick={() => void load()}><ArrowClockwise size={16} />刷新</button><button type="button" className="license-button primary" onClick={() => openForm()} disabled={loading}><Plus size={16} />新增授权</button></>}<button type="button" className="license-center-close" onClick={onClose} aria-label="关闭授权管理" disabled={busy}><X size={19} /></button></div>
      </header>
      {screen !== "overview" && <button type="button" className="license-center-back" disabled={busy} onClick={() => { setScreen("overview"); setError(""); }}><ArrowLeft size={14} />返回用户设备</button>}
      {error && <div className="license-center-error" role="alert">{error}{screen === "overview" && <button type="button" onClick={() => void load()}>重新加载</button>}</div>}

      {screen === "overview" && <>
        <div className="license-center-summary"><div><span>用户设备</span><strong>{unread ? "—" : groups.length}<small>台</small></strong></div><div><span>签发期限内</span><strong>{unread ? "—" : currentCount}<small>台</small></strong></div><div className={soonCount ? "is-notice" : ""}><span>7 天内到期</span><strong>{unread ? "—" : soonCount}<small>台</small></strong></div><p><ShieldCheck size={18} />离线授权记录<br /><span>不代表设备已激活或在线</span></p></div>
        <div className="license-center-workspace">
          <section className="license-device-section" aria-label="用户设备列表">
            <div className="license-device-toolbar"><label className="license-search"><MagnifyingGlass size={16} /><input data-license-autofocus aria-label="搜索用户或设备码" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索用户或设备码" />{search && <button type="button" onClick={() => setSearch("")} aria-label="清空搜索"><X size={13} /></button>}</label><select aria-label="筛选授权状态" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">全部状态</option><option value="current">期限内</option><option value="soon">即将到期</option><option value="expired">已到期</option><option value="control">已生成停用凭证</option></select></div>
            <div className="license-device-table-head"><span>用户 / 设备</span><span>最近签发截止</span><span>记录状态</span></div>
            <div className="license-device-list" role="list" aria-label="已授权用户设备">
              {loading ? <div className="license-center-empty"><span>正在读取授权记录…</span></div> : filtered.map((group) => <div key={group.key} role="listitem"><button type="button" className={`license-device-row${selected?.key === group.key ? " is-selected" : ""}`} aria-pressed={selected?.key === group.key} aria-label={`查看 ${group.subject} 的设备详情`} onClick={() => selectGroup(group)}><span className="license-device-name"><span className="license-user-initial">{group.subject.slice(0, 1).toLocaleUpperCase()}</span><span><strong>{group.subject}</strong><code>{shortAdminDeviceCode(group.deviceCode)}</code><small>{group.records.length} 次签发</small></span></span><span className="license-device-deadline">{dateText(group.latest.expiresAt).split(" ")[0]}<small>{dateText(group.latest.expiresAt).split(" ")[1] || "北京时间"}</small></span><span className={`license-record-status ${group.status}`}>{STATUS[group.status]}</span></button></div>)}
              {!loading && !filtered.length && <div className="license-center-empty"><Key size={28} /><strong>{error && !records.length ? "授权记录尚未读取" : groups.length ? "没有匹配的用户设备" : "还没有用户授权"}</strong><p>{error && !records.length ? "本地服务恢复后重新加载，已有签发记录不会被修改。" : groups.length ? "试试用户名称或设备码，也可以调整状态筛选。" : "先向用户获取设备码，再为这台设备签发授权。"}</p><button type="button" className="license-button" onClick={() => error && !records.length ? void load() : groups.length ? (setSearch(""), setFilter("all")) : openForm()}>{error && !records.length ? "重新读取记录" : groups.length ? "清除搜索与筛选" : "新增第一份授权"}</button></div>}
            </div>
            <footer className="license-device-footer">{unread ? "授权记录尚未读取" : `显示 ${filtered.length} 台设备 · 共 ${records.length} 次签发`}<span>所有时间均为北京时间</span></footer>
          </section>
          <aside className="license-device-detail" aria-label="用户设备详情">
            {selected ? <>
              <div className="license-detail-identity"><span className="license-user-initial large">{selected.subject.slice(0, 1).toLocaleUpperCase()}</span><div><h2>{selected.subject}</h2><span className={`license-record-status ${selected.status}`}>{STATUS[selected.status]}</span></div></div>
              <div className="license-detail-tabs" role="tablist" aria-label="设备详情视图">{[{ id: "overview", label: "授权概览" }, { id: "history", label: `签发历史 (${selected.records.length})` }].map((tab, index) => <button key={tab.id} type="button" role="tab" id={`license-detail-tab-${tab.id}`} aria-controls={`license-detail-panel-${tab.id}`} aria-selected={detailTab === tab.id} tabIndex={detailTab === tab.id ? 0 : -1} onClick={() => setDetailTab(tab.id)} onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); const next = index === 0 ? "history" : "overview"; setDetailTab(next); document.getElementById(`license-detail-tab-${next}`)?.focus(); } }}>{tab.label}</button>)}</div>
              {detailTab === "overview" ? <div className="license-detail-panel" id="license-detail-panel-overview" role="tabpanel" aria-labelledby="license-detail-tab-overview">
                <div className="license-detail-deadline"><span>最近签发的授权截止</span><strong>{dateText(selected.latest.expiresAt, true)}</strong><small>北京时间 UTC+8</small></div>
                <details className="license-device-code-detail"><summary>查看完整设备码</summary><code>{fullAdminDeviceCode(selected.deviceCode)}</code><button type="button" onClick={() => void copyText(fullAdminDeviceCode(selected.deviceCode), "device")}>{copied === "device" ? "已复制" : "复制设备码"}</button></details>
                <dl className="license-detail-meta"><div><dt>最近签发</dt><dd>{dateText(selected.latest.issuedAt)}</dd></div><div><dt>授权版本</dt><dd>{selected.latest.generation ? `第 ${selected.latest.generation} 代` : "历史授权"}</dd></div></dl>
                <div className="license-detail-actions"><button type="button" className="license-button primary" onClick={() => openForm(selected)} disabled={!isAdminDeviceCode(selected.deviceCode)}><Clock size={15} />续期授权</button><button type="button" className="license-button" onClick={() => void copyText(buildLicenseDelivery(selected.latest, `${dateText(selected.latest.expiresAt, true)}（北京时间 UTC+8）`), "selected-delivery")} disabled={recordHasControl(selected.latest) || selected.status === "expired" || selected.status === "unknown"}><Copy size={15} />{copied === "selected-delivery" ? "已复制，可发给用户" : selected.status === "expired" ? "已到期，先续期" : "复制给用户"}</button></div>
                <p className="license-offline-note">期限和凭证来自本机签发记录。设备是否已激活、当前是否在线，离线模式无法确认。</p>
                {recordHasControl(selected.latest) && <div className="license-control-note"><strong>最近授权的停用凭证已生成</strong><p>{selected.latest.revocationScope === "device" ? "设备批量凭证" : "单次授权凭证"}，仅在使用端导入后生效；尚不能确认设备已停用。</p><button type="button" onClick={() => showSuccess(selected.latest, selected.latest.revocationToken, selected.latest.revocationScope === "device" ? "device" : "record")}>查看并复制停用凭证<ArrowRight size={13} /></button></div>}
                <button type="button" className="license-stop-link" onClick={() => stop(selected)} disabled={!isAdminDeviceCode(selected.deviceCode) || deviceHasCompleteControl(selected)}>停用这台设备</button>
              </div> : <div className="license-detail-panel license-history-panel" id="license-detail-panel-history" role="tabpanel" aria-labelledby="license-detail-tab-history"><p>保留每次签发，方便追溯；新授权被使用端导入后，旧代授权才会被替代。</p>{selected.records.map((record, index) => <article className="license-history-record" key={record.licenseId || index}><div><strong>{index === 0 ? "最近一次签发" : `历史签发 ${selected.records.length - index}`}</strong><span>{record.generation ? `第 ${record.generation} 代` : "旧版"}</span></div><p>签发：{dateText(record.issuedAt, true)}</p><p>截止：{dateText(record.expiresAt, true)}</p><small>{record.subject}</small><details><summary>查看这次的凭证与操作</summary><textarea readOnly value={record.token || ""} aria-label="历史授权凭证" /><button type="button" onClick={() => void copyText(record.token, `record-${record.licenseId}`)}>{copied === `record-${record.licenseId}` ? "已复制" : "复制这次授权码"}</button>{record.revocationToken ? <button type="button" onClick={() => showSuccess(record, record.revocationToken, record.revocationScope === "device" ? "device" : "record")}>查看停用凭证</button> : <button type="button" disabled={!isAdminDeviceCode(selected.deviceCode)} onClick={() => stop(selected, record)}>生成这次的停用凭证</button>}</details></article>)}</div>}
            </> : <div className="license-detail-placeholder"><ShieldCheck size={30} /><strong>用户设备详情</strong><p>选择左侧设备，查看授权期限、续期与签发历史。</p></div>}
          </aside>
        </div>
      </>}

      {screen === "form" && form && <div className="license-form-page"><div className="license-flow-heading"><span>USER LICENSE</span><h2>{form.mode === "renew" ? "续期授权" : "新增用户授权"}</h2><p>{form.mode === "renew" ? "为同一用户设备延长使用期限，生成后发给用户重新导入。" : "填写用户信息和设备码，为这台电脑生成一份授权。"}</p></div><form className="license-center-form" onSubmit={(event) => void issue(event)}><div className="license-form-two"><label>用户名称<input data-license-autofocus aria-label="授权用户名称" value={form.subject} maxLength={100} placeholder="例如：林晓 · 工作室" onChange={(event) => setForm({ ...form, subject: event.target.value })} /></label><label>设备码<input aria-label="授权设备码" value={form.deviceCode} readOnly={form.mode === "renew"} placeholder="粘贴用户发来的完整设备码" aria-invalid={Boolean(form.deviceCode && !isAdminDeviceCode(form.deviceCode))} onChange={(event) => setForm({ ...form, deviceCode: event.target.value })} /><small className={form.deviceCode && !isAdminDeviceCode(form.deviceCode) ? "is-invalid" : ""}>{form.deviceCode && !isAdminDeviceCode(form.deviceCode) ? "设备码应为 32 位十六进制字符，可保留横线。" : form.mode === "renew" ? "续期已绑定这台设备，无需重新填写。" : "从用户的 MORROW 授权页面复制；不要填写管理员本机设备码。"}</small></label></div><fieldset className="license-period-field"><legend>授权时长</legend><div className="license-period-options">{PERIODS.map((period) => <button type="button" key={period.days} aria-pressed={form.period === period.days} onClick={() => setForm({ ...form, period: period.days, ...(period.days ? { expires: beijingDateTimeInput(form.start + period.days * DAY_MS) } : {}) })}>{period.label}</button>)}</div></fieldset><div className="license-renew-origin"><Clock size={16} /><span>{form.mode === "renew" ? "续期起算" : "起算时间"}<strong>{dateText(new Date(form.start).toISOString(), true)}（北京时间）</strong><small>{form.mode === "renew" ? "从“现在”和“现有截止时间”中较晚的时间起算；生成后即可导入使用。" : "期限从本次签发时起算。设备码本身没有有效期。"}</small></span></div><label className="license-custom-deadline">授权截止时间 <span>北京时间 UTC+8 · 精确到秒</span><input aria-label="授权截止时间" type="datetime-local" step="1" value={form.expires} min={beijingDateTimeInput(Date.now())} onChange={(event) => setForm({ ...form, period: 0, expires: event.target.value })} /></label><p className="license-form-cutoff-note">到达以上北京时间后，使用端将暂停编辑、保存和导出。</p><footer><button className="license-button" type="button" disabled={busy} onClick={() => setScreen("overview")}>取消</button><button className="license-button primary" type="submit" disabled={busy || !formValid}>{busy ? "正在生成…" : "生成授权"}<ArrowRight size={15} /></button></footer></form></div>}

      {screen === "success" && success && <div className="license-success-page"><div className="license-success-mark"><Check size={30} weight="bold" /></div><span className="license-flow-eyebrow">{success.token ? "OFFLINE CONTROL" : "READY TO SHARE"}</span><h2>{success.token ? "停用凭证已生成" : "授权已准备好"}</h2><p>{success.token ? "把凭证交给使用者，在对应设备导入后才会生效。" : "复制下面的交付信息，发给用户即可完成这次授权交接。"}</p><div className="license-success-card"><div><span>用户</span><strong>{success.record.subject}</strong></div><div><span>设备</span><code>{shortAdminDeviceCode(success.record.deviceCode)}</code></div>{!success.token && <div><span>授权截止</span><strong>{dateText(success.record.expiresAt, true)}<small>北京时间 UTC+8</small></strong></div>}</div>{success.token && <div className="license-success-warning">{success.scope === "device" ? `覆盖这台设备当前已知的 ${success.record.revocationTargetCount || "全部"} 次历史授权。` : "仅针对选中的历史授权。"}生成凭证不等于远程停用，无法保证使用者立即导入。</div>}<button data-license-autofocus className="license-button primary license-success-copy" type="button" onClick={() => void copyText(success.token ? buildRevocationDelivery(success.record, success.token) : buildLicenseDelivery(success.record, `${dateText(success.record.expiresAt, true)}（北京时间 UTC+8）`), "success")}><Copy size={17} />{copied === "success" ? "已复制，发给用户即可" : "复制发给用户"}</button><div className="license-success-secondary"><button type="button" onClick={() => { setScreen("overview"); setDetailTab("overview"); }}>完成</button><button type="button" onClick={() => { setSelectedKey(normalizeAdminDeviceCode(success.record.deviceCode)); setScreen("overview"); setDetailTab("history"); }}>查看设备详情<ArrowRight size={13} /></button></div><details className="license-success-raw"><summary>需要时查看完整{success.token ? "停用凭证" : "授权码"}</summary><textarea readOnly value={success.token || success.record.token} aria-label="完整交付凭证" /></details></div>}

      {screen === "stop" && danger && <div className="license-stop-page"><div className="license-flow-heading"><span>DEVICE CONTROL</span><h2>{danger.scope === "device" ? "停用这台设备？" : "停用这次历史授权？"}</h2><p>这是一项离线操作，请先确认范围与交付方式。</p></div><div className="license-stop-device"><strong>{danger.group.subject}</strong><code>{fullAdminDeviceCode(danger.group.deviceCode)}</code><span>{danger.scope === "device" ? `将覆盖已知的 ${danger.group.records.length} 次历史签发` : `仅覆盖这次签发：${dateText(danger.record.issuedAt, true)}`}</span></div><ol><li><strong>生成停用凭证</strong><span>保留历史记录，供你追溯。</span></li><li><strong>把凭证发给使用者</strong><span>使用者需在 MORROW 授权页面导入。</span></li><li><strong>导入后才会停用</strong><span>无法远程实时撤销，也无法确认对方已完成导入。</span></li></ol><footer><button data-license-autofocus className="license-button" type="button" disabled={busy} onClick={() => { setScreen("overview"); setError(""); }}>取消，保留授权</button><button className="license-button danger" type="button" disabled={busy} onClick={() => void confirmStop()}>{busy ? "正在生成…" : "确认生成停用凭证"}</button></footer></div>}
    </section>
  </div>;
}
