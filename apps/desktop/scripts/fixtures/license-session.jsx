import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useLicenseSession } from "/src/modules/private-domain/license/use-license-session.js";
import { LicenseGate, LicenseAdminDialog } from "/src/modules/private-domain/license/index.jsx";
import "/src/styles.css";

const fixture = window.__licenseFixture = {
  now: Date.parse("2026-10-25T08:00:00Z"),
  expires: Date.parse("2026-10-25T08:02:00Z"),
  calls: 0,
  mode: "success",
  timers: new Map(),
  nextTimer: 0,
  generation: 1,
};
const options = {
  now: () => fixture.now,
  monotonicNow: () => fixture.now,
  setTimer(fn, delay) { const id = ++fixture.nextTimer; fixture.timers.set(id, { fn, due: fixture.now + delay }); return id; },
  clearTimer(id) { fixture.timers.delete(id); },
};
fixture.advance = async (ms) => {
  fixture.now += ms;
  for (let round = 0; round < 15; round += 1) {
    const due = [...fixture.timers].filter(([, item]) => item.due <= fixture.now);
    if (!due.length) break;
    for (const [id, item] of due) { fixture.timers.delete(id); item.fn(); }
    for (let tick = 0; tick < 30; tick += 1) await Promise.resolve();
  }
  await new Promise(requestAnimationFrame);
};
function active() { return { valid: true, reason: "active", expiresAt: new Date(fixture.expires).toISOString(), serverTime: new Date(fixture.now).toISOString(), deviceCode: "FIXTURE-DEVICE", adminAvailable: false, licenseId: `fixture-${fixture.generation}`, generation: fixture.generation }; }
fixture.active = active;
fixture.records = [{ licenseId: "fixture-license", subject: "隔离授权用户", deviceCode: "FIXTURE-DEVICE", token: "fixture-license-token", expiresAt: "2026-10-26T08:00:00Z" }];
window.fetch = async (url, options = {}) => {
  if (String(url).includes("delayed-denial")) {
    const oldLicense = { ...active(), valid: false, reason: "expired" };
    return new Promise((resolve) => { fixture.completeDelayedDenial = () => resolve(new Response(JSON.stringify({ license: oldLicense }), { status: 423, headers: { "Content-Type": "application/json" } })); });
  }
  let result;
  let status = 200;
  if (String(url).endsWith("license-admin")) result = { records: fixture.records };
  else if (String(url).endsWith("license-admin-issue")) {
    fixture.issuePayload = JSON.parse(options.body);
    result = { record: { ...fixture.issuePayload, licenseId: "new-fixture", token: "new-fixture-token" }, records: fixture.records };
  } else if (String(url).endsWith("license-admin-revoke")) {
    fixture.revokePayload = JSON.parse(options.body);
    fixture.records = fixture.records.map((record) => ({ ...record, revocationToken: "fixture-offline-revocation" }));
    result = { record: fixture.records[0], records: fixture.records, revocationToken: "fixture-offline-revocation" };
  } else if (String(url).includes("license-activate")) result = fixture.activation || active();
  else { status = 423; result = { error: "expired", license: { valid: false, reason: "expired", message: "授权已到期" } }; }
  return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
};

function App() {
  const session = useLicenseSession(async () => {
    fixture.calls += 1;
    if (fixture.mode === "failure") throw new Error("隔离网络失败");
    if (fixture.mode === "defer-status") return new Promise((resolve) => { fixture.completeDeferredStatus = () => resolve(active()); });
    if (fixture.mode === "invalid") return { ...active(), valid: false, reason: "revoked" };
    return fixture.now >= fixture.expires ? { ...active(), valid: false, reason: "expired" } : active();
  }, options);
  const [draft, setDraft] = useState("");
  const [adminOpen, setAdminOpen] = useState(false);
  fixture.status = session.licenseStatus;
  fixture.accept = session.acceptLicense;
  fixture.refresh = session.refreshLicense;
  fixture.openAdmin = () => setAdminOpen(true);
  if (!session.everAuthorized) return <span>checking</span>;
  return <>
    <div id="preserved-workspace" inert={!session.licenseStatus?.valid ? true : undefined}><textarea id="draft" value={draft} onChange={(event) => setDraft(event.target.value)} /></div>
    {!session.licenseStatus?.valid && <div className="morrow-license-lock-overlay"><LicenseGate status={session.licenseStatus} checking={session.licenseChecking} onActivated={session.acceptLicense} preservedDraft /></div>}
    {adminOpen && <LicenseAdminDialog currentDeviceCode="FIXTURE-DEVICE" onClose={() => setAdminOpen(false)} />}
  </>;
}
createRoot(document.getElementById("root")).render(<App />);
