import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataRoot = path.join(process.env.HOME || "/Users/max", "引力环球", "软件开发中台", "MORROW", "data");
const adminRoot = path.join(dataRoot, ".license-admin");
const publicKeyFile = path.join(projectRoot, "src", "modules", "private-domain", "license", "public-key.js");

export async function setupLicenseAdmin({ adminDirectory = adminRoot, publicModule = publicKeyFile, log = console.log } = {}) {
  const targetPrivateKeyFile = path.join(adminDirectory, "morrow-license-private.pem");
  await fs.mkdir(adminDirectory, { recursive: true, mode: 0o700 });
  const existing = await fs.stat(targetPrivateKeyFile).catch(() => null);
  if (existing) {
    const privateKey = crypto.createPrivateKey(await fs.readFile(targetPrivateKeyFile, "utf8"));
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("管理员私钥不是 Ed25519，已停止且不会覆盖现有文件");
    const publicSource = await fs.readFile(publicModule, "utf8");
    const pem = publicSource.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/)?.[0];
    if (!pem) throw new Error("MORROW 公钥模块无效，已停止且不会覆盖现有密钥");
    const challenge = crypto.randomBytes(32);
    if (!crypto.verify(null, challenge, pem, crypto.sign(null, challenge, privateKey))) throw new Error("管理员私钥与 MORROW 公钥不匹配，已停止且不会覆盖现有密钥");
    // Also validate the module syntax without evaluating arbitrary source.
    if (!/^export const MORROW_LICENSE_PUBLIC_KEY = `[\s\S]*`;\s*$/.test(publicSource)) throw new Error("MORROW 公钥模块语法异常，请人工修复，不会自动旋转密钥");
    log(`管理员密钥对已验证：${targetPrivateKeyFile}`);
    return { created: false };
  }
  if (await fs.stat(publicModule).catch(() => null)) {
    throw new Error("已存在 MORROW 受信公钥但管理员私钥缺失：请恢复匹配的原管理员私钥。初始化不会覆盖公钥；密钥轮换必须另行设计并明确执行。");
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  await fs.writeFile(targetPrivateKeyFile, privatePem, { mode: 0o600, flag: "wx" });
  await fs.writeFile(publicModule, `export const MORROW_LICENSE_PUBLIC_KEY = \`${publicPem}\`;\n`, "utf8");
  log(`管理员私钥已创建：${targetPrivateKeyFile}`);
  log("MORROW 公钥已更新。请重新构建用户版本。");
  return { created: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] !== "setup") {
    console.error("用法：npm run license:setup");
    process.exitCode = 1;
  } else {
    await setupLicenseAdmin();
  }
}
