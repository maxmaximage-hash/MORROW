const DAY_MS = 86_400_000;

export function extractPastedLicenseToken(value) {
  const text = String(value || "").trim();
  const tokens = text.match(/MORROW1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) || [];
  if (tokens.length > 1) throw new Error("检测到多份授权或停用凭证，请只粘贴其中一份，避免使用旧授权。");
  return tokens[0] || text;
}

export function normalizeAdminDeviceCode(value = "") {
  return String(value).trim().replace(/^MORROW-DEVICE-/i, "").replace(/[\s-]/g, "").toUpperCase();
}

export function isAdminDeviceCode(value) {
  return /^[A-F0-9]{32}$/.test(normalizeAdminDeviceCode(value));
}

export function fullAdminDeviceCode(value = "") {
  return normalizeAdminDeviceCode(value).match(/.{1,4}/g)?.join("-") || String(value);
}

export function shortAdminDeviceCode(value = "") {
  const code = normalizeAdminDeviceCode(value);
  return code.length === 32 ? `${code.slice(0, 4)}-${code.slice(4, 8)} … ${code.slice(-8, -4)}-${code.slice(-4)}` : code || "设备码缺失";
}

export function recordHasControl(record) {
  return Boolean(record?.revocationToken || record?.revokedAt);
}

export function deviceHasCompleteControl(group) {
  const token = group?.records?.[0]?.revocationToken;
  return Boolean(token && group.records.every((record) => record.revocationScope === "device" && record.revocationToken === token));
}

export function groupLicenseRecords(records = [], now = Date.now()) {
  const map = new Map();
  records.forEach((record, index) => {
    const deviceCode = normalizeAdminDeviceCode(record.deviceCode);
    const key = deviceCode || `missing-device-${index}`;
    if (!map.has(key)) map.set(key, { key, deviceCode, records: [] });
    map.get(key).records.push({ record, index });
  });
  return [...map.values()].map((group) => {
    const history = group.records.sort((a, b) => Number(b.record.generation || 0) - Number(a.record.generation || 0)
      || (Date.parse(b.record.issuedAt) || 0) - (Date.parse(a.record.issuedAt) || 0) || a.index - b.index).map(({ record }) => record);
    const latest = history[0];
    const expiry = Date.parse(latest.expiresAt);
    const control = recordHasControl(latest);
    const status = control ? "control" : !Number.isFinite(expiry) ? "unknown" : expiry <= now ? "expired" : expiry - now <= 7 * DAY_MS ? "soon" : "current";
    return { ...group, records: history, latest, subject: latest.subject || "未命名用户", status, expiry };
  }).sort((a, b) => (Date.parse(b.latest.issuedAt) || 0) - (Date.parse(a.latest.issuedAt) || 0) || a.subject.localeCompare(b.subject, "zh-CN"));
}

export function filterLicenseDevices(groups, search, filter) {
  const query = String(search || "").trim().toLocaleLowerCase();
  const codeQuery = query.replace(/[^a-z0-9]/g, "");
  return groups.filter((group) => {
    const matchesStatus = filter === "all" || (filter === "current" ? group.status === "current" || group.status === "soon" : group.status === filter);
    const matchesSearch = !query || group.records.some((record) => String(record.subject || "").toLocaleLowerCase().includes(query))
      || Boolean(codeQuery && (group.deviceCode.toLocaleLowerCase().includes(codeQuery) || shortAdminDeviceCode(group.deviceCode).replace(/[^a-z0-9]/gi, "").toLocaleLowerCase().includes(codeQuery)));
    return matchesStatus && matchesSearch;
  });
}

export function beijingDateTimeInput(time) {
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 19);
}

export function beijingDateTimeValue(input) {
  return `${String(input).length === 16 ? `${input}:00` : input}+08:00`;
}

export function buildLicenseDelivery(record, deadline) {
  return `${record.subject || "你好"}，这是你的 MORROW 授权。\n\n设备：${fullAdminDeviceCode(record.deviceCode)}\n授权截止：${deadline}\n\n使用方法：\n1. 先安装管理员发来的最新版 MORROW 安装包，将应用放到 Mac 的“应用程序”并打开。\n2. 在授权页面粘贴下面的完整授权码，点击“应用授权或撤销凭证”。\n3. 如果已在使用 MORROW，可从“授权信息 / 续期”入口粘贴。\n\n${record.token}\n\n此授权仅适用于上面的设备；设备码本身没有有效期。`;
}

export function buildRevocationDelivery(record, token) {
  return `${record.subject || "你好"}，请在 MORROW 的“授权信息 / 续期”入口或授权页面，粘贴以下离线停用凭证并点击“应用授权或撤销凭证”。\n\n设备：${fullAdminDeviceCode(record.deviceCode)}\n\n${token}\n\n只有在使用端导入后才会生效；管理员生成此凭证不代表远程即时停用。`;
}
