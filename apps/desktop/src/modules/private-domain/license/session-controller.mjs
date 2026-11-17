const MAX_TIMER_MS = 2_147_000_000;

/** Renderer-side deadline enforcement. The Host remains the authority for every operation. */
export function createLicenseMonitor({ request, onChange = () => {}, now = () => Date.now(), monotonicNow = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout, activePollMs = 30_000, inactivePollMs = 3_000, outageGraceMs = 15_000 } = {}) {
  let snapshot = { status: null, checking: true, everAuthorized: false };
  let pollTimer;
  let deadlineTimer;
  let running = false;
  let generation = 0;
  let pending = null;
  let outageStartedAt = null;
  let anchor = null;

  function trustedNow() {
    const local = now();
    if (!anchor) return local;
    return Math.max(local + anchor.offset, anchor.server + Math.max(0, monotonicNow() - anchor.monotonic));
  }

  function publish(status) {
    snapshot = { status, checking: false, everAuthorized: snapshot.everAuthorized || Boolean(status?.valid) };
    onChange(snapshot);
    scheduleDeadline();
    return status;
  }

  function expirationStatus(current) {
    return { ...current, valid: false, reason: "expired", message: "授权已到期。当前草稿保留在窗口中，续期后可继续编辑。" };
  }

  function enforceDeadline() {
    const current = snapshot.status;
    if (current?.valid && Number.isFinite(Date.parse(current.expiresAt)) && trustedNow() >= Date.parse(current.expiresAt)) {
      generation += 1;
      publish(expirationStatus(current));
      schedulePoll();
      return true;
    }
    return false;
  }

  function scheduleDeadline() {
    clearTimer(deadlineTimer);
    deadlineTimer = undefined;
    const current = snapshot.status;
    if (!running || !current?.valid) return;
    const expiry = Date.parse(current.expiresAt);
    const outageDeadline = outageStartedAt == null ? Infinity : outageStartedAt + outageGraceMs;
    const deadline = Math.min(Number.isFinite(expiry) ? expiry : Infinity, outageDeadline);
    if (!Number.isFinite(deadline)) return;
    deadlineTimer = setTimer(() => {
      if (enforceDeadline()) return;
      if (outageStartedAt != null && trustedNow() >= outageStartedAt + outageGraceMs) {
        publish({ ...snapshot.status, valid: false, reason: "service", message: "授权服务连接中断，请恢复本地服务后继续。当前草稿仍保留在窗口中。" });
        schedulePoll();
      } else scheduleDeadline();
    }, Math.min(MAX_TIMER_MS, Math.max(0, deadline - trustedNow())));
  }

  function accept(result) {
    generation += 1;
    const server = Date.parse(result?.serverTime || result?.checkedAt);
    if (Number.isFinite(server)) anchor = { server, offset: server - now(), monotonic: monotonicNow() };
    outageStartedAt = null;
    let next = { ...(result || {}), valid: Boolean(result?.valid) };
    if (next.valid) {
      const trustedAdmin = next.reason === "admin" && next.adminAvailable === true;
      const expiry = Date.parse(next.expiresAt);
      if (!trustedAdmin && (!Number.isFinite(expiry) || next.reason !== "active")) {
        next = { ...next, valid: false, reason: "invalid", message: "授权状态缺少有效截止时间，请重新验证授权。" };
      } else if (Number.isFinite(expiry) && trustedNow() >= expiry) next = expirationStatus(next);
    }
    publish(next);
    schedulePoll();
    return next;
  }

  function schedulePoll() {
    clearTimer(pollTimer);
    if (!running) return;
    pollTimer = setTimer(() => void refresh(), snapshot.status?.valid && outageStartedAt == null ? activePollMs : inactivePollMs);
  }

  async function refresh() {
    enforceDeadline();
    if (pending) return pending;
    const requestGeneration = generation;
    pending = (async () => {
      try {
        const result = await request();
        if (!running || requestGeneration !== generation) return snapshot.status;
        return accept(result);
      } catch (error) {
        if (!running || requestGeneration !== generation) return snapshot.status;
        const current = snapshot.status;
        if (outageStartedAt == null) outageStartedAt = trustedNow();
        const expiry = Date.parse(current?.expiresAt);
        const trustedAdmin = current?.reason === "admin" && current?.adminAvailable === true;
        const withinExpiry = Number.isFinite(expiry) ? trustedNow() < expiry : trustedAdmin;
        if (current?.valid && withinExpiry && trustedNow() < outageStartedAt + outageGraceMs) {
          publish({ ...current, offline: true, message: "正在重新连接本地授权服务…" });
        } else if (current?.valid && Number.isFinite(expiry) && trustedNow() >= expiry) {
          publish(expirationStatus(current));
        } else {
          publish({ ...current, valid: false, reason: "service", message: error?.message || "授权服务暂时不可用，正在重试。" });
        }
        return snapshot.status;
      } finally {
        pending = null;
        schedulePoll();
      }
    })();
    return pending;
  }

  function invalidate(result = {}, { expectedEpoch } = {}) {
    const current = snapshot.status;
    const oldEpoch = Number.isFinite(expectedEpoch) && expectedEpoch !== generation;
    const oldLicense = current?.valid && current.licenseId && result.licenseId && current.licenseId !== result.licenseId;
    const oldGeneration = current?.valid && Number.isFinite(current.generation) && Number.isFinite(result.generation) && result.generation < current.generation;
    if (oldEpoch || oldLicense || oldGeneration) {
      void refresh();
      return false;
    }
    generation += 1;
    publish({ ...snapshot.status, ...result, valid: false, reason: result.reason || "invalid", message: result.message || "授权已失效，请续期后继续。" });
    schedulePoll();
    return true;
  }

  return {
    snapshot: () => snapshot,
    epoch: () => generation,
    accept,
    invalidate,
    refresh,
    wake: () => { enforceDeadline(); return refresh(); },
    start() { running = true; void refresh(); },
    stop() { running = false; generation += 1; clearTimer(pollTimer); clearTimer(deadlineTimer); },
  };
}
