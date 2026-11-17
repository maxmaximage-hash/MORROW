import crypto from "node:crypto";
import os from "node:os";

export function stableDesktopBatteryFallback(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const digest = crypto.createHash("sha256").update(`${os.hostname()}:${day}:morrow-battery`).digest();
  return 63 + (digest[0] % 34);
}
