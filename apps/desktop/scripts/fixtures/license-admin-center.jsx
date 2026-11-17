import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { LicenseAdminDialog, LicenseGate } from "/src/modules/private-domain/license/index.jsx";
import "/src/styles.css";

const fixedNow = Date.parse("2026-10-25T08:00:00.000Z");
Date.now = () => fixedNow;
const devices = { a: "11112222333344445555666677778888", b: "9999AAAABBBBCCCCDDDDEEEEFFFF0000", c: "ABCDEFFF123456781234567812345678", d: "DDEEDDCCBBAA99887766554433221100", e: "EEEE1111222233334444555566667777" };
const token = (id) => `MORROW1.${btoa(id).replace(/=/g, "")}.c2lnbmF0dXJl`;
const item = (id, subject, deviceCode, generation, issuedAt, expiresAt, extra = {}) => ({ licenseId: id, subject, deviceCode, generation, issuedAt, expiresAt, token: token(id), ...extra });
const initial = [
  item("a3", "林晓 · 设计工作室", devices.a, 3, "2026-10-24T08:00:00Z", "2026-11-24T08:00:00Z"),
  item("b1", "陈宇 · 摄影团队", devices.b, 1, "2026-10-22T08:00:00Z", "2026-10-28T08:00:00Z"),
  item("c1", "王喆 · 内容团队", devices.c, 1, "2026-09-20T08:00:00Z", "2026-10-24T08:00:00Z"),
  item("d2", "Mia Studio", devices.d, 2, "2026-10-19T08:00:00Z", "2026-12-19T08:00:00Z", { revocationToken: token("batch-d"), revokedAt: "2026-10-23T08:00:00Z", revocationScope: "device", revocationTargetCount: 2 }),
  item("e2", "周可 · 影像实验室", devices.e, 2, "2026-10-18T08:00:00Z", "2026-12-18T08:00:00Z", { revocationToken: token("single-e2"), revokedAt: "2026-10-23T08:00:00Z" }),
  item("a2", "林晓", devices.a.match(/.{1,4}/g).join("-"), 2, "2026-09-20T08:00:00Z", "2027-01-20T08:00:00Z"),
  item("d1", "Mia Studio", devices.d, 1, "2026-09-19T08:00:00Z", "2026-10-19T08:00:00Z", { revocationToken: token("batch-d"), revokedAt: "2026-10-23T08:00:00Z", revocationScope: "device", revocationTargetCount: 2 }),
  item("e1", "周可", devices.e, 1, "2026-09-18T08:00:00Z", "2026-10-18T08:00:00Z", { revocationToken: token("single-e1"), revokedAt: "2026-10-23T08:00:00Z" }),
  item("a1", "林晓", devices.a, 1, "2026-08-20T08:00:00Z", "2026-09-20T08:00:00Z"),
  item("invalid", "待核对历史设备", "invalid-device", 0, "2026-08-15T08:00:00Z", "2026-11-15T08:00:00Z"),
];
const fixture = window.__adminFixture = { records: structuredClone(initial), devices, requests: [], mode: "success", closed: 0, clipboard: "", activatePayload: null, initial };
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(value) { if (fixture.copyFailure) throw new Error("clipboard blocked"); fixture.clipboard = value; } } });
const originalSetTimeout = window.setTimeout;
window.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, fixture.shortTimeout && delay === 10_000 ? 30 : delay, ...args);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
window.fetch = async (url, options = {}) => {
  const endpoint = String(url).split("/").at(-1);
  fixture.requests.push({ endpoint, payload: options.body ? JSON.parse(options.body) : null });
  if (fixture.mode === "load-error" && endpoint === "license-admin") return json({ error: "隔离服务暂时不可用" }, 500);
  if (fixture.mode === "load-pending" || fixture.mode === "issue-timeout" && endpoint === "license-admin-issue") return new Promise((resolve, reject) => { fixture.resolvePendingLoad = () => resolve(json({ records: fixture.records })); options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }); });
  if (endpoint === "license-admin") return json({ records: fixture.records });
  if (endpoint === "license-admin-issue") {
    if (fixture.mode === "issue-error") return json({ error: "隔离签发失败，请保留输入重试" }, 500);
    const payload = JSON.parse(options.body);
    const previous = fixture.records.filter((record) => record.deviceCode.replace(/-/g, "").toUpperCase() === payload.deviceCode.toUpperCase());
    const record = { ...payload, licenseId: `new-${fixture.records.length}`, issuedAt: new Date(fixedNow).toISOString(), generation: Math.max(0, ...previous.map((r) => r.generation)) + 1, token: token(`new-${fixture.records.length}`) };
    fixture.records.unshift(record);
    return json({ record, records: fixture.records });
  }
  if (endpoint === "license-admin-revoke") {
    const payload = JSON.parse(options.body);
    const matches = fixture.records.filter((record) => payload.scope === "device" ? record.deviceCode.replace(/-/g, "").toUpperCase() === payload.deviceCode.toUpperCase() : record.licenseId === payload.licenseId);
    const revocationToken = token(`control-${fixture.requests.length}`);
    fixture.records = fixture.records.map((record) => matches.some((old) => old.licenseId === record.licenseId) ? { ...record, revokedAt: new Date(fixedNow).toISOString(), revocationToken, revocationScope: payload.scope === "device" ? "device" : "record", revocationTargetCount: matches.length } : record);
    return json({ record: fixture.records.find((record) => record.licenseId === matches[0]?.licenseId), records: fixture.records, revocationToken, targetCount: matches.length, scope: payload.scope || "record" });
  }
  if (endpoint === "license-activate") { fixture.activatePayload = JSON.parse(options.body); return json({ valid: true, reason: "active", expiresAt: "2027-01-25T08:00:00Z" }); }
  return json({});
};
function Fixture() {
  const [open, setOpen] = useState(true);
  const [gate, setGate] = useState(false);
  fixture.open = () => { setGate(false); setOpen(true); };
  fixture.showGate = () => { setOpen(false); setGate(true); };
  return <div style={{ minHeight: "100vh", background: "#eeece7", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}><div style={{ padding: "40px", color: "#8b857a" }}>MORROW / 授权管理体验验收 · 全部为虚构夹具数据</div>{open && <LicenseAdminDialog currentDeviceCode="FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF" onClose={() => { fixture.closed += 1; setOpen(false); }} />}{gate && <LicenseGate status={{ valid: false, deviceCode: devices.a }} checking={false} onActivated={() => {}} />}</div>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
