import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createMorrowApiMiddleware, requireValidMorrowLicense } from "../src/host/morrow-host.mjs";

async function invoke(service, url, method = "GET", body) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  request.url = url;
  request.method = method;
  request.headers = { "content-type": "application/json" };
  const response = { statusCode: 200, setHeader() {}, end(value) { this.body = JSON.parse(value); } };
  let nextCalled = false;
  await createMorrowApiMiddleware({ licenseService: service })(request, response, () => { nextCalled = true; });
  return { ...response, nextCalled };
}

for (const reason of ["missing", "expired", "revoked", "clock_rollback"]) {
  const license = { valid: false, reason, message: reason };
  const service = { check: async () => license };
  await assert.rejects(requireValidMorrowLicense(service), (error) => error.code === "MORROW_LICENSE_INVALID" && error.status === 423 && error.license === license);
  for (const [url, method] of [["/api/morrow/library", "GET"], ["/api/morrow/creation/save-image", "POST"], ["/api/morrow/media/test.jpg", "GET"], ["/api/watermark-preview-layout", "POST"], ["/api/watermark-preview-vector", "POST"]]) {
    const result = await invoke(service, url, method);
    assert.equal(result.statusCode, 423, url);
    assert.equal(result.body.license.reason, reason);
    assert.equal(result.nextCalled, false, "Denied requests must not reach creation or static middleware");
  }
  const status = await invoke(service, "/api/morrow/license-status");
  assert.equal(status.statusCode, 200, "Activation screen must be able to read invalid license status");
  assert.equal(status.body.reason, reason);
}
const valid = { valid: true, reason: "active" };
assert.equal(await requireValidMorrowLicense({ check: async () => valid }), valid);
const passed = await invoke({ check: async () => valid }, "/api/morrow/creation/settings");
assert.equal(passed.nextCalled, true, "A valid request must reach the creation middleware");
let revokePayload;
const revoked = await invoke({
  revoke: async (payload) => { revokePayload = payload; return { record: { licenseId: payload.licenseId }, revocationToken: "test-only" }; },
  listIssued: async () => [],
}, "/api/morrow/license-admin-revoke", "POST", { licenseId: "isolated-license" });
assert.equal(revokePayload.licenseId, "isolated-license");
assert.equal(revoked.body.record.licenseId, "isolated-license");
assert.equal(revoked.body.revocationToken, "test-only");
const deviceCode = "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-1111-2222";
const allRecords = [{ licenseId: "device-latest", deviceCode, revokedAt: "2026-10-25T09:00:00.000Z" }, { licenseId: "device-history", deviceCode, revokedAt: "2026-10-25T09:00:00.000Z" }, { licenseId: "another-device", deviceCode: "9999" }];
let devicePayload;
const deviceRevoked = await invoke({
  revoke: async (payload) => {
    devicePayload = payload;
    return { scope: "device", deviceCode, record: allRecords[0], records: [allRecords[0]], targetCount: 2, token: "device-control-test-only", revocationToken: "device-control-test-only" };
  },
  listIssued: async () => allRecords,
}, "/api/morrow/license-admin-revoke", "POST", { scope: "device", deviceCode });
assert.deepEqual(devicePayload, { scope: "device", deviceCode }, "Device revocation scope and full device identity must reach the engine unchanged");
assert.equal(deviceRevoked.statusCode, 200);
assert.equal(deviceRevoked.body.scope, "device");
assert.equal(deviceRevoked.body.deviceCode, deviceCode);
assert.equal(deviceRevoked.body.targetCount, 2);
assert.equal(deviceRevoked.body.token, "device-control-test-only");
assert.equal(deviceRevoked.body.revocationToken, "device-control-test-only");
assert.deepEqual(deviceRevoked.body.records, allRecords, "The response must refresh the full administrator ledger, not replace it with only this device's batch");
console.log("Host license gate passed: protected HTTP/media, status access, shared checker and per-license/device administrator revocation forwarding");
