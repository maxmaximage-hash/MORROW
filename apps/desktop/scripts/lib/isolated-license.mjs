import crypto from "node:crypto";
import path from "node:path";
import { createLicenseService } from "../../src/modules/private-domain/license/server.mjs";

// A real signed user license with temporary keys, never an environment bypass.
// Keep every state path under the caller's test sandbox.
export async function createIsolatedLicenseService(root) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const licenseService = createLicenseService({
    dataRoot: path.join(root, "license-data"),
    stateRoot: path.join(root, "license-state"),
    adminRoot: path.join(root, "no-admin"),
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
  });
  const { raw: deviceCode } = await licenseService.deviceInfo();
  const payload = {
    schemaVersion: 1,
    product: "MORROW",
    licenseId: crypto.randomUUID(),
    subject: "隔离回归夹具",
    deviceCode,
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
  const bytes = Buffer.from(JSON.stringify(payload));
  const token = `MORROW1.${bytes.toString("base64url")}.${crypto.sign(null, bytes, privateKey).toString("base64url")}`;
  const result = await licenseService.activate(token);
  if (!result.valid || result.reason !== "active") throw new Error(`隔离授权初始化失败：${result.reason}`);
  return licenseService;
}
