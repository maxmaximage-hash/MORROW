import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(desktopRoot, "native", "bin");
const imagePickerSource = path.join(desktopRoot, "native", "morrow-image-picker.swift");
const imagePickerOutput = path.join(outputDirectory, "morrow-image-picker");
const iphoneShareSource = path.join(desktopRoot, "native", "morrow-iphone-share.swift");
const iphoneShareOutput = path.join(outputDirectory, "morrow-iphone-share");
const liveWatermarkSource = path.join(desktopRoot, "native", "morrow-live-watermark.swift");
const liveWatermarkOutput = path.join(outputDirectory, "morrow-live-watermark");
const deliveryInspectSource = path.join(desktopRoot, "native", "morrow-delivery-inspect.swift");
const deliveryInspectOutput = path.join(outputDirectory, "morrow-delivery-inspect");
const finderSidebarSource = path.join(desktopRoot, "native", "morrow-finder-sidebar.m");
const finderSidebarOutput = path.join(outputDirectory, "morrow-finder-sidebar");

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error(`本轮内部包只支持在 macOS arm64 构建，当前为 ${process.platform}/${process.arch}`);
}
await fs.mkdir(outputDirectory, { recursive: true });

async function existingArm64ExecutableIsCurrent(source, output) {
  const [sourceStats, outputStats] = await Promise.all([
    fs.stat(source),
    fs.stat(output).catch(() => null),
  ]);
  if (!outputStats?.isFile() || outputStats.mtimeMs < sourceStats.mtimeMs) return false;
  try {
    const { stdout } = await execFileAsync("/usr/bin/lipo", ["-archs", output]);
    const architectures = stdout.trim().split(/\s+/).filter(Boolean);
    if (architectures.length !== 1 || architectures[0] !== "arm64") return false;
    await execFileAsync("/usr/bin/codesign", ["--verify", "--verbose=2", output]);
    return true;
  } catch {
    return false;
  }
}

async function buildSwiftHelper(source, output) {
  if (await existingArm64ExecutableIsCurrent(source, output)) return "reused";
  await execFileAsync("/usr/bin/swiftc", ["-O", "-target", "arm64-apple-macos12.0", source, "-o", output]);
  await fs.chmod(output, 0o755);
  return "built";
}

async function buildObjcHelper() {
  if (await existingArm64ExecutableIsCurrent(finderSidebarSource, finderSidebarOutput)) return "reused";
  await execFileAsync("/usr/bin/clang", [
    "-O", "-fobjc-arc", "-target", "arm64-apple-macos12.0", "-framework", "Foundation", "-framework", "CoreServices",
    finderSidebarSource, "-o", finderSidebarOutput,
  ]);
  await fs.chmod(finderSidebarOutput, 0o755);
  return "built";
}

const imagePickerStatus = await buildSwiftHelper(imagePickerSource, imagePickerOutput);
const iphoneShareStatus = await buildSwiftHelper(iphoneShareSource, iphoneShareOutput);
const liveWatermarkStatus = await buildSwiftHelper(liveWatermarkSource, liveWatermarkOutput);
const deliveryInspectStatus = await buildSwiftHelper(deliveryInspectSource, deliveryInspectOutput);
console.log(`Delivery inspector ready: ${deliveryInspectOutput} (${deliveryInspectStatus})`);
const finderSidebarStatus = await buildObjcHelper();
console.log(`Native helpers ready: ${imagePickerOutput} (${imagePickerStatus}), ${iphoneShareOutput} (${iphoneShareStatus}), ${liveWatermarkOutput} (${liveWatermarkStatus}), ${finderSidebarOutput} (${finderSidebarStatus})`);
