import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLicenseService } from "../src/modules/private-domain/license/server.mjs";
import { setupLicenseAdmin } from "./license-admin.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-license-regression-"));
const adminRoot = path.join(root, "admin");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" });
const epoch = Date.parse("2026-10-25T04:00:00.000Z");
let clock = epoch, mono = 0;
const passed = [];
const savedTestMode = process.env.MORROW_LICENSE_TEST_MODE, savedNodeEnv = process.env.NODE_ENV;
function options(name, extra = {}) {
  return { dataRoot: path.join(root, name, "data"), stateRoot: path.join(root, name, "state"), adminRoot: path.join(root, "no-admin"), publicKey: publicPem, now: () => clock, monotonicNow: () => mono, ...extra };
}
function service(name, extra) { return createLicenseService(options(name, extra)); }
function signedToken(payload) {
  const buffer = Buffer.from(JSON.stringify(payload));
  return `MORROW1.${buffer.toString("base64url")}.${crypto.sign(null, buffer, privateKey).toString("base64url")}`;
}
async function reset() { clock = epoch; mono = 0; }

try {
  await fs.mkdir(adminRoot, { recursive: true });
  await fs.writeFile(path.join(adminRoot, "morrow-license-private.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const admin = service("admin-data", { adminRoot });
  assert.equal((await admin.check()).reason, "admin");
  const device = await service("device").deviceInfo();

  for (const [name, key] of [["empty", ""], ["invalid", "not a key"], ["wrong", crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" })]]) {
    const directory = path.join(root, name);
    await fs.mkdir(directory); await fs.writeFile(path.join(directory, "morrow-license-private.pem"), key);
    const invalidAdmin = service(`admin-${name}`, { adminRoot: directory });
    assert.equal(await invalidAdmin.adminAvailable(), false);
    assert.equal((await invalidAdmin.check()).valid, false);
    await assert.rejects(invalidAdmin.issue({ deviceCode: device.raw, expiresOn: "2026-10-26" }), /匹配/);
  }
  const cacheDirectory = path.join(root, "admin-cache"); await fs.mkdir(cacheDirectory);
  const cacheFile = path.join(cacheDirectory, "morrow-license-private.pem");
  await fs.writeFile(cacheFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  const cachedAdmin = service("admin-cache-data", { adminRoot: cacheDirectory });
  assert.equal(await cachedAdmin.adminAvailable(), true);
  await fs.writeFile(cacheFile, ""); assert.equal(await cachedAdmin.adminAvailable(), false);
  await fs.unlink(cacheFile); assert.equal(await cachedAdmin.adminAvailable(), false);
  passed.push("管理员密钥挑战：正确、空、损坏、错误公钥、修改与删除缓存失效");

  process.env.MORROW_LICENSE_TEST_MODE = "1"; delete process.env.NODE_ENV;
  assert.equal((await service("environment-bypass").check()).reason, "missing");
  delete process.env.MORROW_LICENSE_TEST_MODE;
  passed.push("生产代码不再接受环境变量免授权");

  for (const expiresOn of ["2026-02-31", "2026-13-01", "2026-1-01", "invalid"]) await assert.rejects(admin.issue({ deviceCode: device.raw, expiresOn }), /日期/);
  for (const malformed of [device.raw + "F", `junk${device.raw}`, device.raw.slice(1)]) await assert.rejects(admin.issue({ deviceCode: malformed, expiresOn: "2026-10-26" }), /设备码/);
  for (const expiresAt of ["2026-10-26T08:00", "2026-02-31T08:00:00Z", "2026-10-26T25:00:00Z"]) await assert.rejects(admin.issue({ deviceCode: device.raw, expiresAt }), /时间/);
  const exact = await admin.issue({ deviceCode: device.raw, expiresAt: "2026-10-25T12:00:02+08:00" });
  assert.equal(exact.expiresAt, "2026-10-25T04:00:02.000Z");
  const dateOnly = await admin.issue({ deviceCode: device.raw, expiresOn: "2026-10-25" });
  assert.equal(dateOnly.expiresAt, "2026-10-25T15:59:59.999Z");
  passed.push("严格日期校验、带时区精确时刻、旧日期北京时间末日兼容");

  const expiryUser = service("expiry");
  assert.equal((await expiryUser.activate(exact.token)).reason, "active");
  clock = epoch + 1999; assert.equal((await expiryUser.check()).valid, true);
  clock = epoch + 2000; const expired = await expiryUser.check();
  assert.equal(expired.reason, "expired"); assert.equal(expired.serverTime, exact.expiresAt); assert.equal(expired.checkedAt, exact.expiresAt);
  assert.equal((await expiryUser.activate(exact.token)).reason, "expired");
  clock = epoch + 500;
  assert.equal((await service("expiry").check()).reason, "expired", "短授权到期高水位必须立即持久化，重启回拨不足一分钟也不能复活");
  await reset();
  const monotonicUser = service("monotonic"); assert.equal((await monotonicUser.activate(exact.token)).valid, true);
  mono = 2100; assert.equal((await monotonicUser.check()).reason, "expired");
  passed.push("到期前有效、精确到期锁定、墙钟冻结时单调时钟仍触发到期");

  await reset();
  const long = await admin.issue({ deviceCode: device.raw, expiresAt: "2026-11-25T12:00:00+08:00" });
  const rollbackUser = service("rollback"); assert.equal((await rollbackUser.activate(long.token)).valid, true);
  clock = epoch + 3600_000; assert.equal((await rollbackUser.check()).valid, true);
  clock = epoch + 10_000;
  assert.equal((await rollbackUser.check()).reason, "clock_rollback");
  assert.equal((await rollbackUser.activate(long.token)).reason, "clock_rollback");
  const restartedRollback = service("rollback"); assert.equal((await restartedRollback.check()).reason, "clock_rollback");
  assert.equal((await restartedRollback.activate(long.token)).reason, "clock_rollback");
  for (const file of [path.join(root, "rollback/state/license-state.json"), path.join(root, "rollback/data/.license-state.json")]) await fs.unlink(file);
  assert.equal((await service("rollback").activate(long.token)).reason, "clock_rollback");
  passed.push("回拨检测、旧码重新激活、重启及删除激活记录均不重置时间高水位");

  await reset();
  const renewalUser = service("renewal");
  const old = await admin.issue({ deviceCode: device.raw, expiresOn: "2026-12-31" });
  const newer = await admin.issue({ deviceCode: device.raw, expiresAt: "2026-10-26T12:00:00+08:00" });
  assert(newer.generation > old.generation);
  assert.equal((await renewalUser.activate(old.token)).valid, true);
  assert.equal((await renewalUser.activate(newer.token)).valid, true);
  assert.equal((await renewalUser.activate(old.token)).reason, "superseded");
  assert.equal((await service("renewal").activate(old.token)).reason, "superseded");
  const parallel = await Promise.all(Array.from({ length: 8 }, () => renewalUser.activate(newer.token)));
  assert(parallel.every((item) => item.valid));
  assert.equal((await renewalUser.check()).licenseId, newer.licenseId);
  passed.push("新授权生效后不能退回长旧码、重启保护、激活与检查单写队列");

  const oldRevocation = await admin.revoke({ licenseId: old.licenseId });
  const control = await renewalUser.activate(oldRevocation.token);
  assert.equal(control.reason, "active"); assert.equal(control.controlApplied, true); assert.equal(control.controlTargetLicenseId, old.licenseId);
  assert.equal((await renewalUser.check()).licenseId, newer.licenseId);
  assert.equal((await renewalUser.check()).valid, true);
  const currentRevocation = await admin.revoke({ licenseId: newer.licenseId });
  const revokedCurrent = await renewalUser.activate(currentRevocation.revocationToken);
  assert.equal(revokedCurrent.controlApplied, true); assert.equal(revokedCurrent.reason, "revoked");
  assert.equal((await renewalUser.check()).reason, "revoked");
  assert.equal((await service("renewal").activate(newer.token)).reason, "revoked");
  const replacement = await admin.issue({ deviceCode: device.raw, expiresOn: "2026-11-30" });
  assert.equal((await renewalUser.activate(replacement.token)).valid, true);
  const staleRevoked = await renewalUser.activate(currentRevocation.token);
  assert.equal(staleRevoked.controlApplied, true); assert.equal(staleRevoked.valid, true); assert.equal(staleRevoked.licenseId, replacement.licenseId);
  assert.equal((await renewalUser.check()).licenseId, replacement.licenseId);
  assert.equal((await renewalUser.check()).valid, true);
  const records = await admin.listIssued();
  assert(records.find((item) => item.licenseId === newer.licenseId).revocationToken);
  assert(records.find((item) => item.licenseId === newer.licenseId).revokedAt);
  assert.deepEqual(await admin.revoke({ licenseId: newer.licenseId }), currentRevocation);
  passed.push("离线签名撤销、重启与重复激活拒绝、旧撤销凭证不覆盖新续期");

  const secondAdminService = service("another-admin-process-same-runtime", { adminRoot });
  const concurrent = await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? secondAdminService : admin).issue({ subject: `parallel-${index}`, deviceCode: device.raw, expiresOn: "2026-12-31" })));
  assert.equal(new Set(concurrent.map((item) => item.generation)).size, 12);
  const allRecords = await admin.listIssued();
  assert(concurrent.every((item) => allRecords.some((record) => record.licenseId === item.licenseId)));
  passed.push("并发签发 12 份代次唯一且历史记录不丢失");

  const batchOldLong = await admin.issue({ subject: "batch-old-long", deviceCode: device.raw, expiresOn: "2027-12-31" });
  const batchCurrent = await admin.issue({ subject: "batch-current-short", deviceCode: device.raw, expiresOn: "2026-11-01" });
  const batchUser = service("batch-revocation");
  assert.equal((await batchUser.activate(batchCurrent.token)).valid, true);
  const batch = await admin.revoke({ scope: "device", deviceCode: device.display });
  const batchPayload = JSON.parse(Buffer.from(batch.token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(batchPayload.kind, "revocation-set"); assert(batch.targetCount >= 3);
  assert(batchPayload.targets.some((target) => target.licenseId === batchOldLong.licenseId));
  assert(batchPayload.targets.some((target) => target.licenseId === batchCurrent.licenseId));
  assert(batchPayload.targets.every((target) => target.controlSequence === batchPayload.controlSequence));
  assert.equal((await admin.revoke({ scope: "device", deviceCode: device.raw })).token, batch.token, "无新签发时设备停用必须幂等");
  assert(batch.records.filter((record) => record.deviceCode === device.display).every((record) => record.revocationToken === batch.token && record.revocationScope === "device"));
  const batchApplied = await batchUser.activate(batch.token);
  assert.equal(batchApplied.reason, "revoked"); assert.equal(batchApplied.controlApplied, true); assert.equal(batchApplied.targetCount, batch.targetCount);
  assert.equal((await batchUser.activate(batchOldLong.token)).reason, "revoked");
  for (const record of batch.records.filter((record) => record.deviceCode === device.display)) assert.equal((await batchUser.activate(record.token)).reason, "revoked", "批量停用后所有已知历史授权都必须拒绝恢复");
  assert.equal((await service("batch-revocation").activate(batchCurrent.token)).reason, "revoked");
  const future = await admin.issue({ subject: "batch-future-renewal", deviceCode: device.raw, expiresOn: "2026-12-01" });
  assert.equal((await batchUser.activate(future.token)).valid, true, "批量停用不能提前停用未来签发的新代次");
  assert.equal((await batchUser.activate(batch.token)).valid, true, "旧批量停用凭证不能锁定后来激活的新授权");
  const batchAgain = await admin.revoke({ scope: "device", deviceCode: device.raw });
  assert.notEqual(batchAgain.token, batch.token); assert.equal(batchAgain.targetCount, batch.targetCount + 1);
  assert.equal((await batchUser.activate(batchAgain.token)).reason, "revoked");
  assert.equal((await batchUser.activate(future.token)).reason, "revoked");

  const otherDevice = "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE";
  await admin.issue({ deviceCode: otherDevice, expiresOn: "2026-11-30" });
  const otherBatch = await admin.revoke({ scope: "device", deviceCode: otherDevice });
  assert.equal((await service("batch-wrong-device").activate(otherBatch.token)).reason, "device_mismatch");
  const atomicUser = service("batch-atomicity");
  assert.equal((await atomicUser.activate(batchCurrent.token)).valid, true);
  const malformedBatch = signedToken({ ...batchPayload, targets: [batchPayload.targets.find((target) => target.licenseId === batchCurrent.licenseId), { licenseId: "invalid-target", generation: -1, targetIssuedAt: "not-a-date", controlSequence: batchPayload.controlSequence }] });
  assert.equal((await atomicUser.activate(malformedBatch)).reason, "invalid");
  assert.equal((await atomicUser.check()).valid, true, "批量凭证包含非法目标时不得部分撤销第一个有效目标");
  const tamperedBatchParts = batch.token.split(".");
  tamperedBatchParts[1] = Buffer.from(JSON.stringify({ ...batchPayload, revokedAt: "2026-01-01T00:00:00Z" })).toString("base64url");
  assert.equal((await atomicUser.activate(tamperedBatchParts.join("."))).reason, "invalid");
  assert.equal((await atomicUser.check()).valid, true, "批量签名被篡改时当前授权必须保持不变");
  passed.push("设备批量停用：全历史长短码、幂等、新签发再次覆盖、重启、设备绑定、未来续期及完整验证后原子应用");

  const legacy = signedToken({ schemaVersion: 1, product: "MORROW", licenseId: "legacy-token", subject: "legacy", deviceCode: device.raw, issuedAt: new Date(epoch).toISOString(), expiresAt: "2026-11-25T04:00:00.000Z" });
  const legacyUser = service("legacy"); assert.equal((await legacyUser.activate(legacy)).valid, true);
  assert.equal((await service("legacy").check()).reason, "active");
  assert.equal((await legacyUser.activate(replacement.token)).valid, true);
  assert.equal((await legacyUser.activate(legacy)).reason, "superseded");
  const mismatch = await admin.issue({ deviceCode: "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF", expiresOn: "2026-11-30" });
  assert.equal((await service("mismatch").activate(mismatch.token)).reason, "device_mismatch");
  const damagedToken = replacement.token.slice(0, -8) + "AAAAAAAA";
  assert.equal((await legacyUser.activate(damagedToken)).reason, "invalid");
  assert.equal((await legacyUser.check()).valid, true);
  passed.push("旧 schema1 无代次授权兼容、错误设备和篡改签名拒绝且不覆盖当前授权");

  const integrityUser = service("integrity"); assert.equal((await integrityUser.activate(replacement.token)).valid, true);
  for (const file of [path.join(root, "integrity/state/license-guard.json"), path.join(root, "integrity/data/.license-guard.json")]) await fs.writeFile(file, "broken");
  assert.equal((await integrityUser.check()).reason, "state_conflict");
  const tamperUser = service("tamper"); assert.equal((await tamperUser.activate(replacement.token)).valid, true);
  for (const file of [path.join(root, "tamper/state/license-state.json"), path.join(root, "tamper/data/.license-state.json")]) await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, token: "changed" }));
  assert.equal((await tamperUser.check()).reason, "state_conflict");
  passed.push("独立时间/代次/撤销保护双副本损坏时失败关闭");

  const writeBudgetUser = service("write-budget"); assert.equal((await writeBudgetUser.activate(replacement.token)).valid, true);
  const guardPath = path.join(root, "write-budget/state/license-guard.json"), statePath = path.join(root, "write-budget/state/license-state.json");
  const before = [await fs.readFile(guardPath, "utf8"), await fs.readFile(statePath, "utf8")];
  clock += 1000;
  await Promise.all(Array.from({ length: 10 }, () => writeBudgetUser.check()));
  assert.deepEqual([await fs.readFile(guardPath, "utf8"), await fs.readFile(statePath, "utf8")], before, "常规业务鉴权不得每次重写授权状态");
  passed.push("每分钟持久化预算：连续业务鉴权不重复写入授权文件");

  const setupRoot = path.join(root, "setup"); await fs.mkdir(setupRoot);
  const setupOptions = { adminDirectory: path.join(setupRoot, "admin"), publicModule: path.join(setupRoot, "public-key.js"), log: () => {} };
  assert.equal((await setupLicenseAdmin(setupOptions)).created, true);
  const source = await fs.readFile(setupOptions.publicModule, "utf8");
  const imported = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  assert(crypto.createPublicKey(imported.MORROW_LICENSE_PUBLIC_KEY));
  assert.equal((await setupLicenseAdmin(setupOptions)).created, false);
  await fs.writeFile(path.join(setupOptions.adminDirectory, "morrow-license-private.pem"), "");
  await assert.rejects(setupLicenseAdmin(setupOptions));
  assert.equal(await fs.readFile(path.join(setupOptions.adminDirectory, "morrow-license-private.pem"), "utf8"), "");
  const trustedPublic = path.join(setupRoot, "trusted-existing-public-key.js");
  await fs.writeFile(trustedPublic, source);
  const lostAdminDirectory = path.join(setupRoot, "lost-private-key");
  await assert.rejects(setupLicenseAdmin({ ...setupOptions, adminDirectory: lostAdminDirectory, publicModule: trustedPublic }), /恢复匹配的原管理员私钥/);
  assert.equal(await fs.readFile(trustedPublic, "utf8"), source, "私钥缺失时不得覆盖现有受信公钥");
  await assert.rejects(fs.stat(path.join(lostAdminDirectory, "morrow-license-private.pem")), { code: "ENOENT" });
  passed.push("首次初始化可导入、重复验证、空密钥拒绝、私钥丢失时保护受信公钥且不创建替代密钥");

  console.log(JSON.stringify({ ok: true, isolated: true, groups: passed.length, passed }, null, 2));
} finally {
  if (savedTestMode === undefined) delete process.env.MORROW_LICENSE_TEST_MODE; else process.env.MORROW_LICENSE_TEST_MODE = savedTestMode;
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedNodeEnv;
  await fs.rm(root, { recursive: true, force: true });
}
