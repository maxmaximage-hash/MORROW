// Audit only: creates its own temporary keys/state; never touches real licenses.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLicenseService } from "../src/modules/private-domain/license/server.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-license-audit-"));
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" });
let clock = Date.parse("2030-01-01T04:00:00.000Z");
const envBefore = { test: process.env.MORROW_LICENSE_TEST_MODE, node: process.env.NODE_ENV };
const evidence = [];
const service = (name, options = {}) => createLicenseService({
  dataRoot: path.join(root, name, "data"),
  stateRoot: path.join(root, name, "state"),
  adminRoot: path.join(root, name, "admin"),
  publicKey: publicPem,
  now: () => clock,
  ...options,
});
try {
  delete process.env.MORROW_LICENSE_TEST_MODE;
  delete process.env.NODE_ENV;
  const adminRoot = path.join(root, "issuer");
  await fs.mkdir(adminRoot, { recursive: true });
  await fs.writeFile(path.join(adminRoot, "morrow-license-private.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const issuer = service("issuer-data", { adminRoot });
  const user = service("user");
  const device = await user.deviceInfo();
  assert.equal((await user.check()).reason, "missing");
  const record = await issuer.issue({ subject: "Audit fixture", deviceCode: device.raw, expiresOn: "2030-01-02" });
  assert.equal((await user.activate(record.token)).reason, "active");
  clock = Date.parse(record.expiresAt);
  assert.equal((await user.check()).reason, "expired");
  clock += 1;
  assert.equal((await user.check()).reason, "expired");
  evidence.push({ case: "ordinary-user-expiry", result: "enforced at exact expiresAt and afterwards", expiresAt: record.expiresAt });

  clock = Date.parse("2030-01-01T04:00:00.000Z");
  const rollback = service("rollback");
  await rollback.activate(record.token);
  clock = Date.parse("2030-01-02T04:00:00.000Z");
  assert.equal((await rollback.check()).reason, "active");
  clock = Date.parse("2030-01-01T04:00:00.000Z");
  assert.equal((await rollback.check()).reason, "clock_rollback");
  assert.equal((await rollback.activate(record.token)).reason, "clock_rollback");
  evidence.push({ case: "reactivation-after-clock-rollback", result: "clock_rollback remains rejected after same-token reactivation" });

  const fakeAdminRoot = path.join(root, "fake-admin");
  await fs.mkdir(fakeAdminRoot);
  await fs.writeFile(path.join(fakeAdminRoot, "morrow-license-private.pem"), "");
  assert.equal((await service("fake-admin-user", { adminRoot: fakeAdminRoot }).check()).valid, false);
  evidence.push({ case: "admin-identity-validation", result: "empty administrator file rejected" });

  process.env.MORROW_LICENSE_TEST_MODE = "1";
  assert.equal((await service("env-bypass").check()).valid, false);
  evidence.push({ case: "test-mode-with-unset-node-env", result: "missing license rejected despite legacy test environment variable" });
  delete process.env.MORROW_LICENSE_TEST_MODE;

  const longer = await issuer.issue({ subject: "Audit fixture", deviceCode: device.raw, expiresOn: "2030-01-10" });
  const shorter = await issuer.issue({ subject: "Audit fixture", deviceCode: device.raw, expiresOn: "2030-01-03" });
  const renewedUser = service("old-token");
  assert.equal((await renewedUser.activate(longer.token)).reason, "active");
  assert.equal((await renewedUser.activate(shorter.token)).reason, "active");
  assert.equal((await renewedUser.activate(longer.token)).reason, "superseded");
  evidence.push({ case: "reissue-with-shorter-expiry", result: "older longer token rejected after the newer license is activated" });

  const issuedBefore = (await issuer.listIssued()).length;
  await Promise.all(Array.from({ length: 10 }, (_, i) => issuer.issue({ subject: `Concurrent audit ${i}`, deviceCode: device.raw, expiresOn: "2030-01-20" })));
  const issuedAfter = (await issuer.listIssued()).length;
  assert.equal(issuedAfter - issuedBefore, 10, "concurrent issuance must preserve every successful record");
  evidence.push({ case: "concurrent-issuance-history", requests: 10, recordsAdded: issuedAfter - issuedBefore, lostRecords: 10 - (issuedAfter - issuedBefore) });

  const live = createLicenseService({ dataRoot: path.join(root, "live", "data"), stateRoot: path.join(root, "live", "state"), adminRoot: path.join(root, "live", "no-admin"), publicKey: publicPem });
  const payload = { schemaVersion: 1, product: "MORROW", deviceCode: device.raw, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 1200).toISOString() };
  const bytes = Buffer.from(JSON.stringify(payload));
  const token = `MORROW1.${bytes.toString("base64url")}.${crypto.sign(null, bytes, privateKey).toString("base64url")}`;
  assert.equal((await live.activate(token)).valid, true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await live.check()).reason, "expired");
  evidence.push({ case: "wall-clock-expiry", result: "active -> expired in real elapsed time" });
  console.log(JSON.stringify({ auditOnly: true, isolated: true, evidence }, null, 2));
} finally {
  if (envBefore.test === undefined) delete process.env.MORROW_LICENSE_TEST_MODE; else process.env.MORROW_LICENSE_TEST_MODE = envBefore.test;
  if (envBefore.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = envBefore.node;
  await fs.rm(root, { recursive: true, force: true });
}
