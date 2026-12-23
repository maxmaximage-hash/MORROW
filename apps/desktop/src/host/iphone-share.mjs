import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const helper = fileURLToPath(new URL("../../native/bin/morrow-iphone-share", import.meta.url));
let pending;
let busy = false;

async function invoke(args, timeout) {
  try {
    const { stdout } = await run(helper, args, { timeout, maxBuffer: 65536 });
    return JSON.parse(stdout);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("未找到隔空投送组件，请使用完整的 MORROW 桌面版");
    throw new Error(error.stderr?.trim() || "无法使用隔空投送，请检查附近的设备后重试", { cause: error });
  }
}

// Validate the complete pending batch before activating the local directory.
// No Photos permission or access to the user's Photos library is needed.
export async function validateIphoneBatch(directory, outputs) {
  const result = await invoke(["--validate", ...outputs.map(item => path.join(directory, item.fileName))], 90_000);
  if (result?.status !== "validated" || result.count !== outputs.length) throw new Error("iPhone 素材校验未完成");
}

export async function prepareIphoneBatch(prepare) {
  if (busy) throw new Error("正在准备或投送另一组照片，请稍后重试");
  busy = true;
  try {
    const result = await prepare();
    const shareToken = randomUUID();
    pending = { token: shareToken, paths: result.imagePaths, expires: Date.now() + 120_000 };
    return { ...result, shareToken };
  } finally {
    busy = false;
  }
}

// Only the desktop main frame may redeem a single-use token. Never accept
// filesystem paths, filenames, or a receiving device from the renderer.
export async function sharePreparedIphone(token) {
  if (busy || !pending || pending.token !== token || Date.now() > pending.expires) {
    throw new Error("这批投送文件已过期，请重新点击隔空投送");
  }
  const { paths } = pending;
  pending = null;
  busy = true;
  try {
    return await invoke(paths, 630_000);
  } finally {
    busy = false;
  }
}
