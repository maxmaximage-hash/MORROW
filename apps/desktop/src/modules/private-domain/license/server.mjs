import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { MORROW_LICENSE_PUBLIC_KEY } from "./public-key.js";

const execFileAsync = promisify(execFile);
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const LOCAL_STATE_PEPPER = "MORROW_LOCAL_LICENSE_STATE_V1_7C6B4A91";
const adminQueues = new Map();

function normalizeDeviceCode(value = "") {
  const normalized = String(value).trim().toUpperCase().replace(/^MORROW-DEVICE-/, "").replace(/[-\s]/g, "");
  return /^[A-F0-9]{32}$/.test(normalized) ? normalized : "";
}
function displayDeviceCode(value = "") { return normalizeDeviceCode(value).match(/.{1,4}/g)?.join("-") || ""; }
function stateFields(state) { return { schemaVersion: 1, token: String(state.token || ""), activatedAt: String(state.activatedAt || ""), lastSeenAt: String(state.lastSeenAt || "") }; }
function emptyGuard() { return { schemaVersion: 1, maxSeenAt: "", latestGeneration: 0, latestIssuedAt: "", acceptedLicenseId: "", acceptedFingerprint: "", controlSequence: 0, revocations: [] }; }
function guardFields(guard) {
  return { ...emptyGuard(), maxSeenAt: String(guard.maxSeenAt || ""), latestGeneration: Number(guard.latestGeneration) || 0, latestIssuedAt: String(guard.latestIssuedAt || ""), acceptedLicenseId: String(guard.acceptedLicenseId || ""), acceptedFingerprint: String(guard.acceptedFingerprint || ""), controlSequence: Number(guard.controlSequence) || 0,
    revocations: (Array.isArray(guard.revocations) ? guard.revocations : []).map((item) => ({ licenseId: String(item.licenseId || ""), generation: Number(item.generation) || 0, issuedAt: String(item.issuedAt || ""), revokedAt: String(item.revokedAt || ""), controlSequence: Number(item.controlSequence) || 0, token: String(item.token || "") })).sort((a, b) => a.licenseId.localeCompare(b.licenseId)),
  };
}
function signFields(fields, deviceCode, purpose = "") {
  const key = crypto.createHash("sha256").update(`${LOCAL_STATE_PEPPER}:${normalizeDeviceCode(deviceCode)}${purpose}`).digest();
  return { ...fields, mac: crypto.createHmac("sha256", key).update(JSON.stringify(fields)).digest("base64url") };
}
function verifyFields(value, deviceCode, fields, purpose = "") {
  if (!value || Number(value.schemaVersion) !== 1 || !value.mac) return null;
  const signed = signFields(fields(value), deviceCode, purpose);
  const actual = Buffer.from(String(value.mac)), expected = Buffer.from(signed.mac);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected) ? signed : null;
}
function parseToken(token, publicKey) {
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== "MORROW1") throw new Error("授权码格式不正确");
  const buffer = Buffer.from(parts[1], "base64url");
  if (!crypto.verify(null, buffer, publicKey, Buffer.from(parts[2], "base64url"))) throw new Error("授权码签名无效");
  const payload = JSON.parse(buffer.toString("utf8"));
  if (Number(payload.schemaVersion) !== 1 || payload.product !== "MORROW") throw new Error("授权码不适用于 MORROW");
  return payload;
}
function createToken(payload, privateKey) {
  const buffer = Buffer.from(JSON.stringify(payload));
  return `MORROW1.${buffer.toString("base64url")}.${crypto.sign(null, buffer, privateKey).toString("base64url")}`;
}
async function readJson(file) { try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; } }
async function atomicWriteJson(file, value, mode = 0o600) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), { encoding: "utf8", mode });
  await fs.rename(temporary, file);
  await fs.chmod(file, mode).catch(() => {});
}
async function macHardwareIdentity() {
  if (process.platform !== "darwin") return "";
  try {
    const { stdout } = await execFileAsync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { timeout: 5000, maxBuffer: 1024 * 1024 });
    return stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] || "";
  } catch { return ""; }
}
export async function currentDeviceCode() {
  const hardware = await macHardwareIdentity();
  return crypto.createHash("sha256").update(`MORROW:${hardware || `${os.hostname()}:${os.homedir()}:${process.platform}:${process.arch}`}`).digest("hex").slice(0, 32).toUpperCase();
}
function statusMessage(reason) {
  return ({ missing: "请输入管理员提供的授权码", expired: "授权已到期，请输入新的授权码", clock_rollback: "系统时间异常，请校准系统时间后重试", device_mismatch: "授权码不适用于这台设备", invalid: "授权码无效，请联系管理员", state_conflict: "授权记录异常，请联系管理员", revoked: "此授权已被管理员撤销，请联系管理员", superseded: "此授权已被更新的授权替代，请使用最新授权码" })[reason] || "授权码无效，请联系管理员";
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function expiryTimestamp({ expiresAt, expiresOn }) {
  if (expiresAt !== undefined && expiresAt !== "") {
    const value = String(expiresAt);
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) || !validDate(value.slice(0, 10))) throw new Error("授权截止时间必须是有效的带时区 ISO 时间");
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) throw new Error("授权截止时间无效");
    return parsed;
  }
  if (!validDate(String(expiresOn || ""))) throw new Error("授权截止日期无效");
  return Date.parse(`${expiresOn}T23:59:59.999+08:00`);
}
function maxDate(...values) { return Math.max(0, ...values.map((value) => Date.parse(value)).filter(Number.isFinite)); }
function tokenFingerprint(token) { return crypto.createHash("sha256").update(String(token).trim()).digest("hex"); }
function generation(payload) { return Number.isInteger(payload.generation) && payload.generation > 0 ? payload.generation : 0; }

export function createLicenseService({ dataRoot,
  stateRoot = process.env.MORROW_LICENSE_STATE_ROOT || (process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "MORROW") : path.join(os.homedir(), ".morrow")),
  adminRoot = process.env.MORROW_LICENSE_ADMIN_ROOT || path.join(dataRoot, ".license-admin"),
  publicKey = MORROW_LICENSE_PUBLIC_KEY, now = () => Date.now(), monotonicNow = () => performance.now(),
} = {}) {
  const stateFiles = [path.join(stateRoot, "license-state.json"), path.join(dataRoot, ".license-state.json")];
  const guardFiles = [path.join(stateRoot, "license-guard.json"), path.join(dataRoot, ".license-guard.json")];
  const privateKeyFile = path.join(adminRoot, "morrow-license-private.pem"), issuedFile = path.join(adminRoot, "issued-licenses.json");
  const bootWall = now(), bootMono = monotonicNow();
  let queue = Promise.resolve(), devicePromise, cachedAdminSignature = "", cachedAdminKey = null, memoryGuard = emptyGuard();
  function enqueue(action) { const task = queue.then(action); queue = task.catch(() => {}); return task; }
  function enqueueAdmin(action) {
    const key = path.resolve(adminRoot), task = (adminQueues.get(key) || Promise.resolve()).then(action);
    adminQueues.set(key, task.catch(() => {})); return task;
  }
  async function adminKey() {
    try {
      const metadata = await fs.stat(privateKeyFile);
      const signature = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}:${metadata.ctimeMs}`;
      if (signature === cachedAdminSignature) return cachedAdminKey;
      cachedAdminSignature = signature; cachedAdminKey = null;
      const key = crypto.createPrivateKey(await fs.readFile(privateKeyFile, "utf8"));
      if (key.asymmetricKeyType !== "ed25519") return null;
      const challenge = crypto.randomBytes(32);
      cachedAdminKey = crypto.verify(null, challenge, publicKey, crypto.sign(null, challenge, key)) ? key : null;
      return cachedAdminKey;
    } catch { cachedAdminSignature = ""; cachedAdminKey = null; return null; }
  }
  async function adminAvailable() { return Boolean(await adminKey()); }
  async function requireAdminKey() {
    const key = await adminKey(); if (!key) throw new Error("当前设备没有与 MORROW 公钥匹配的管理员签名私钥"); return key;
  }
  async function deviceInfo() { devicePromise ||= currentDeviceCode().then((raw) => ({ raw, display: displayDeviceCode(raw) })); return devicePromise; }
  async function writeState(state, deviceCode) {
    const signed = signFields(stateFields(state), deviceCode); await Promise.all(stateFiles.map((file) => atomicWriteJson(file, signed))); return signed;
  }
  async function loadState(deviceCode) {
    const candidates = await Promise.all(stateFiles.map(readJson));
    const valid = candidates.map((candidate) => verifyFields(candidate, deviceCode, stateFields)).filter(Boolean);
    if (!valid.length) return { state: null, conflict: (await Promise.all(stateFiles.map((file) => fs.stat(file).then(() => true, () => false)))).some(Boolean) };
    if (new Set(valid.map((candidate) => candidate.token)).size > 1) return { state: null, conflict: true };
    const state = valid.sort((a, b) => maxDate(b.lastSeenAt) - maxDate(a.lastSeenAt))[0];
    if (valid.length < 2 || JSON.stringify(valid[0]) !== JSON.stringify(valid[1])) await writeState(state, deviceCode);
    return { state, conflict: false };
  }
  async function writeGuard(guard, deviceCode) {
    const fields = guardFields(guard), signed = signFields(fields, deviceCode, ":guard");
    await Promise.all(guardFiles.map((file) => atomicWriteJson(file, signed)));
    memoryGuard = fields; return signed;
  }
  async function loadGuard(deviceCode) {
    const candidates = await Promise.all(guardFiles.map(readJson));
    const valid = candidates.map((candidate) => verifyFields(candidate, deviceCode, guardFields, ":guard")).filter(Boolean);
    if (!valid.length) return { guard: memoryGuard, diskHighWater: 0, conflict: (await Promise.all(guardFiles.map((file) => fs.stat(file).then(() => true, () => false)))).some(Boolean) };
    const diskHighWater = maxDate(...valid.map((item) => item.maxSeenAt));
    valid.push(memoryGuard);
    valid.sort((a, b) => b.latestGeneration - a.latestGeneration || maxDate(b.latestIssuedAt) - maxDate(a.latestIssuedAt));
    const merged = guardFields(valid[0]);
    merged.maxSeenAt = new Date(maxDate(...valid.map((item) => item.maxSeenAt))).toISOString();
    merged.controlSequence = Math.max(...valid.map((item) => item.controlSequence));
    const revoked = new Map();
    for (const guard of valid) for (const item of guard.revocations) if (!revoked.has(item.licenseId) || revoked.get(item.licenseId).controlSequence < item.controlSequence) revoked.set(item.licenseId, item);
    merged.revocations = [...revoked.values()]; return { guard: merged, diskHighWater, conflict: false };
  }
  function timeInfo(guard, state) {
    const wall = now(), running = bootWall + Math.max(0, monotonicNow() - bootMono);
    const highWater = Math.max(maxDate(guard.maxSeenAt, state?.lastSeenAt), running);
    return { wall, effective: Math.max(wall, highWater), rollback: !Number.isFinite(wall) || wall + CLOCK_TOLERANCE_MS < highWater };
  }
  function result(device, time, admin, reason, extra = {}) {
    const serverTime = new Date(time.effective).toISOString();
    return { valid: reason === "active" || reason === "admin", reason, deviceCode: device.display, adminAvailable: admin, checkedAt: serverTime, serverTime, ...(reason === "active" || reason === "admin" ? {} : { message: statusMessage(reason) }), ...extra };
  }
  function rejectPayload(payload, token, guard, device, time) {
    if (normalizeDeviceCode(payload.deviceCode) !== device.raw) return "device_mismatch";
    const issued = Date.parse(payload.issuedAt), expiry = Date.parse(payload.expiresAt);
    if ((payload.kind && payload.kind !== "license") || !Number.isFinite(issued) || !Number.isFinite(expiry) || expiry <= issued) return "invalid";
    if (payload.generation !== undefined && (!Number.isInteger(payload.generation) || payload.generation < 1)) return "invalid";
    if (guard.revocations.some((item) => item.licenseId === payload.licenseId)) return "revoked";
    if (generation(payload) < guard.latestGeneration || (generation(payload) === guard.latestGeneration && issued < maxDate(guard.latestIssuedAt))) return "superseded";
    if (generation(payload) === guard.latestGeneration && issued === maxDate(guard.latestIssuedAt) && guard.acceptedFingerprint && guard.acceptedFingerprint !== tokenFingerprint(token)) return "superseded";
    if (time.rollback || time.wall + CLOCK_TOLERANCE_MS < issued) return "clock_rollback";
    if (time.effective >= expiry) return "expired";
    return "";
  }
  function acceptGuard(guard, payload, token) {
    guard.latestGeneration = generation(payload); guard.latestIssuedAt = payload.issuedAt; guard.acceptedLicenseId = String(payload.licenseId || ""); guard.acceptedFingerprint = tokenFingerprint(token);
    guard.controlSequence = Math.max(guard.controlSequence, Number(payload.controlSequence) || 0);
  }
  async function checkInternal({ touch = true } = {}) {
    const device = await deviceInfo(), admin = await adminAvailable(), loaded = await loadState(device.raw), guarded = await loadGuard(device.raw);
    const guard = guarded.guard, time = timeInfo(guard, loaded.state);
    if (admin) return result(device, time, true, "admin", { subject: "MORROW 管理员" });
    if (loaded.conflict || guarded.conflict) return result(device, time, false, "state_conflict");
    const previousGuard = guardFields(guard), diskHighWater = guarded.diskHighWater;
    guard.maxSeenAt = new Date(time.effective).toISOString(); memoryGuard = guardFields(guard);
    const persistTime = time.effective - diskHighWater >= 60_000;
    if (persistTime) await writeGuard(guard, device.raw);
    if (!loaded.state) return result(device, time, false, time.rollback ? "clock_rollback" : "missing");
    let payload; try { payload = parseToken(loaded.state.token, publicKey); } catch { return result(device, time, false, "invalid"); }
    const reason = rejectPayload(payload, loaded.state.token, guard, device, time), details = { subject: String(payload.subject || ""), licenseId: String(payload.licenseId || ""), expiresAt: payload.expiresAt, generation: generation(payload) };
    if (reason) {
      // Crossing the expiry boundary is a durable event even inside the normal minute write window.
      if (reason === "expired" && guarded.diskHighWater < Date.parse(payload.expiresAt)) await writeGuard(guard, device.raw);
      return result(device, time, false, reason, details);
    }
    acceptGuard(guard, payload, loaded.state.token);
    if (guard.latestGeneration !== previousGuard.latestGeneration || guard.latestIssuedAt !== previousGuard.latestIssuedAt || guard.acceptedFingerprint !== previousGuard.acceptedFingerprint) await writeGuard(guard, device.raw);
    else memoryGuard = guardFields(guard);
    if (touch && time.effective - maxDate(loaded.state.lastSeenAt) >= 60_000) await writeState({ ...loaded.state, lastSeenAt: guard.maxSeenAt }, device.raw);
    return result(device, time, false, "active", details);
  }
  async function activateInternal(token) {
    const device = await deviceInfo(), admin = await adminAvailable(), loaded = await loadState(device.raw), guarded = await loadGuard(device.raw);
    const guard = guarded.guard, time = timeInfo(guard, loaded.state);
    if (guarded.conflict) return result(device, time, admin, "state_conflict");
    let payload; try { payload = parseToken(token, publicKey); } catch (error) { return result(device, time, admin, "invalid", { message: error.message }); }
    if (normalizeDeviceCode(payload.deviceCode) !== device.raw) return result(device, time, admin, "device_mismatch");
    guard.maxSeenAt = new Date(time.effective).toISOString();
    if (payload.kind === "revocation" || payload.kind === "revocation-set") {
      const batch = payload.kind === "revocation-set";
      const targets = batch ? payload.targets : [{ licenseId: payload.licenseId, generation: payload.generation ?? 0, targetIssuedAt: payload.targetIssuedAt, controlSequence: payload.controlSequence }];
      // Validate the complete signed set before mutating either durable guard copy.
      if (!Number.isSafeInteger(payload.controlSequence) || payload.controlSequence < 1 || !Number.isFinite(Date.parse(payload.revokedAt)) || !Array.isArray(targets) || !targets.length || targets.length > 10000
        || targets.some((target) => !target || typeof target.licenseId !== "string" || !target.licenseId || target.licenseId.length > 200 || !Number.isSafeInteger(target.generation) || target.generation < 0 || !Number.isFinite(Date.parse(target.targetIssuedAt)) || target.controlSequence !== payload.controlSequence)
        || new Set(targets.map((target) => target.licenseId)).size !== targets.length) return result(device, time, admin, "invalid");
      for (const target of targets) {
        const item = { licenseId: target.licenseId, generation: target.generation, issuedAt: target.targetIssuedAt, revokedAt: payload.revokedAt, controlSequence: payload.controlSequence, token: String(token).trim() };
        const previous = guard.revocations.find((entry) => entry.licenseId === item.licenseId);
        if (!previous || previous.controlSequence < item.controlSequence) guard.revocations = [...guard.revocations.filter((entry) => entry.licenseId !== item.licenseId), item];
        if (item.generation > guard.latestGeneration || (item.generation === guard.latestGeneration && maxDate(item.issuedAt) > maxDate(guard.latestIssuedAt))) { guard.latestGeneration = item.generation; guard.latestIssuedAt = item.issuedAt; guard.acceptedLicenseId = ""; guard.acceptedFingerprint = ""; }
      }
      guard.controlSequence = Math.max(guard.controlSequence, payload.controlSequence);
      await writeGuard(guard, device.raw);
      const currentStatus = await checkInternal({ touch: false });
      return { ...currentStatus, controlApplied: true, ...(batch ? { scope: "device", controlTargetLicenseIds: targets.map((target) => target.licenseId), targetCount: targets.length } : { controlTargetLicenseId: payload.licenseId }), revokedAt: payload.revokedAt };
    }
    const reason = rejectPayload(payload, token, guard, device, time); await writeGuard(guard, device.raw);
    if (reason) return result(device, time, admin, reason, { licenseId: String(payload.licenseId || ""), expiresAt: payload.expiresAt });
    acceptGuard(guard, payload, token);
    // Persist the independent generation guard before replacing the activation record.
    await writeGuard(guard, device.raw);
    await writeState({ token: String(token).trim(), activatedAt: new Date(time.effective).toISOString(), lastSeenAt: guard.maxSeenAt }, device.raw);
    return checkInternal({ touch: false });
  }
  async function recordsInternal() {
    const records = await readJson(issuedFile);
    if (records === null) { if (await fs.stat(issuedFile).catch(() => null)) throw new Error("授权签发记录损坏，已停止以避免丢失历史"); return []; }
    if (!Array.isArray(records)) throw new Error("授权签发记录格式异常"); return records;
  }
  async function issueInternal({ subject, deviceCode, expiresOn, expiresAt, note = "" }) {
    const key = await requireAdminKey(), normalizedDevice = normalizeDeviceCode(deviceCode);
    if (normalizedDevice.length !== 32) throw new Error("设备码格式不正确");
    const expiry = expiryTimestamp({ expiresAt, expiresOn }), issued = now();
    if (expiry <= issued) throw new Error("授权截止时间必须晚于当前时间");
    const records = await recordsInternal(), sameDevice = records.filter((record) => normalizeDeviceCode(record.deviceCode) === normalizedDevice);
    const payload = { schemaVersion: 1, product: "MORROW", kind: "license", licenseId: crypto.randomUUID(), subject: String(subject || "").trim() || "MORROW 用户", deviceCode: normalizedDevice, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(expiry).toISOString(), generation: Math.max(0, ...sameDevice.map(generation)) + 1, controlSequence: Math.max(0, ...sameDevice.map((record) => Number(record.controlSequence) || 0), ...sameDevice.map((record) => Number(record.revocationSequence) || 0)) + 1, note: String(note || "").trim() };
    const token = createToken(payload, key), record = { ...payload, deviceCode: displayDeviceCode(normalizedDevice), token };
    records.unshift(record); await atomicWriteJson(issuedFile, records); return record;
  }
  async function revokeInternal({ licenseId, deviceCode, scope }) {
    const key = await requireAdminKey(), records = await recordsInternal();
    if (scope === "device") {
      const normalizedDevice = normalizeDeviceCode(deviceCode);
      if (!normalizedDevice) throw new Error("设备码格式不正确");
      const sameDevice = records.filter((item) => normalizeDeviceCode(item.deviceCode) === normalizedDevice).sort((a, b) => generation(b) - generation(a) || maxDate(b.issuedAt) - maxDate(a.issuedAt));
      if (!sameDevice.length) throw new Error("找不到此设备的授权记录");
      if (sameDevice.length > 10000) throw new Error("设备历史授权数量超出离线凭证限制，请联系管理员处理");
      const previousToken = sameDevice[0].revocationToken;
      if (previousToken && sameDevice.every((item) => item.revocationScope === "device" && item.revocationToken === previousToken)) {
        const previousPayload = parseToken(previousToken, publicKey);
        if (previousPayload.kind === "revocation-set" && previousPayload.targets?.length === sameDevice.length && sameDevice.every((item) => previousPayload.targets.some((target) => target.licenseId === item.licenseId))) return { record: sameDevice[0], records, token: previousToken, revocationToken: previousToken, scope: "device", targetCount: sameDevice.length };
      }
      const controlSequence = Math.max(0, ...sameDevice.map((item) => Number(item.controlSequence) || 0), ...sameDevice.map((item) => Number(item.revocationSequence) || 0)) + 1;
      const revokedAt = new Date(now()).toISOString();
      const targets = sameDevice.map((item) => ({ licenseId: item.licenseId, generation: generation(item), targetIssuedAt: item.issuedAt, controlSequence }));
      if (targets.some((target) => typeof target.licenseId !== "string" || !target.licenseId || !Number.isFinite(Date.parse(target.targetIssuedAt))) || new Set(targets.map((target) => target.licenseId)).size !== targets.length) throw new Error("设备授权历史不完整，已停止以免生成部分停用凭证");
      const token = createToken({ schemaVersion: 1, product: "MORROW", kind: "revocation-set", deviceCode: normalizedDevice, revokedAt, controlSequence, targets }, key);
      for (const item of sameDevice) Object.assign(item, { revokedAt, revocationSequence: controlSequence, revocationToken: token, revocationScope: "device", revocationTargetCount: targets.length });
      await atomicWriteJson(issuedFile, records);
      return { record: sameDevice[0], records, token, revocationToken: token, scope: "device", targetCount: targets.length };
    }
    const record = records.find((item) => item.licenseId === licenseId);
    if (!record) throw new Error("找不到要撤销的授权记录");
    if (record.revocationToken) return { record, token: record.revocationToken, revocationToken: record.revocationToken };
    const sameDevice = records.filter((item) => normalizeDeviceCode(item.deviceCode) === normalizeDeviceCode(record.deviceCode));
    const controlSequence = Math.max(0, ...sameDevice.map((item) => Number(item.controlSequence) || 0), ...sameDevice.map((item) => Number(item.revocationSequence) || 0)) + 1;
    const revokedAt = new Date(now()).toISOString();
    const payload = { schemaVersion: 1, product: "MORROW", kind: "revocation", licenseId: record.licenseId, deviceCode: normalizeDeviceCode(record.deviceCode), generation: generation(record), targetIssuedAt: record.issuedAt, revokedAt, controlSequence };
    const token = createToken(payload, key); Object.assign(record, { revokedAt, revocationSequence: controlSequence, revocationToken: token });
    await atomicWriteJson(issuedFile, records); return { record, token, revocationToken: token };
  }
  return { check: (options) => enqueue(() => checkInternal(options)), activate: (token) => enqueue(() => activateInternal(token)), adminAvailable, deviceInfo,
    issue: (payload) => enqueueAdmin(() => issueInternal(payload)), revoke: (payload) => enqueueAdmin(() => revokeInternal(payload)), listIssued: () => enqueueAdmin(async () => { await requireAdminKey(); return recordsInternal(); }),
  };
}
