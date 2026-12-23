import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDirectory, "..");
const packageJsonPath = path.join(desktopRoot, "package.json");
const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
const appPath = path.resolve(desktopRoot, process.argv[2] || "release/mac-arm64/MORROW.app");
const resourcesApp = path.join(appPath, "Contents", "Resources", "app");
const executable = path.join(appPath, "Contents", "MacOS", "MORROW");
const infoPlist = path.join(appPath, "Contents", "Info.plist");
const expectedBundleId = packageJson.build?.appId || "com.maxbrain.morrow";
const expectedDisplayVersion = packageJson.build?.mac?.extendInfo?.CFBundleShortVersionString || packageJson.version.replace(/\.0$/, "");
const expectedBundleVersion = packageJson.build?.mac?.extendInfo?.CFBundleVersion || expectedDisplayVersion;
const allowedExtensions = ["", ".mjs", ".js", ".cjs", ".jsx", ".json"];
const packageNames = new Set([
  "@dnd-kit/core",
  "@dnd-kit/sortable",
  "@dnd-kit/utilities",
  "@gravity/font-manager",
  "@gravity/watermark-editor",
  "@phosphor-icons/react",
  "electron",
  "html-to-image",
  "react",
  "react-dom",
  "sharp",
]);
const entryFiles = [
  "electron/main.cjs",
  "electron/creation-desktop.cjs",
  "electron/preload.cjs",
  "src/host/morrow-host.mjs",
  "src/host/publish-materials-transaction.mjs",
  "src/host/live-photo-watermark.mjs",
  "src/host/iphone-share.mjs",
  "src/host/iphone-live-package.mjs",
  "src/host/system-status.mjs",
  "src/host/finder-sidebar-contract.mjs",
  "src/modules/creation-studio/host/creation-host.mjs",
  "src/modules/creation-studio/host/moments-project-assets.mjs",
  "src/modules/creation-studio/host/shared-avatar-source.mjs",
  "src/modules/creation-studio/host/auto-delivery.mjs",
];
const requiredFiles = [
  "dist/index.html",
  "native/bin/morrow-live-watermark",
  "native/bin/morrow-delivery-inspect",
  "electron/baidu-delivery.cjs",
  "electron/baidu-delivery-page.cjs",
  "src/modules/shared/catalog/v1/eagle-readonly.mjs",
  "src/modules/creation-studio/host/delivery-source.mjs",
  "src/modules/creation-studio/host/auto-delivery.mjs",
  "native/bin/morrow-iphone-share",
  "electron/main.cjs",
  "electron/creation-desktop.cjs",
  "electron/preload.cjs",
  "src/host/morrow-host.mjs",
  "src/modules/shared/media-annotation/index.mjs",
  "src/modules/shared/media/library-image-store.mjs",
  "src/modules/shared/media/creation-asset-transfer.mjs",
  "src/modules/private-domain/license/server.mjs",
  "src/modules/private-domain/watermark/host.server.mjs",
  "package.json",
];

function fail(message) {
  throw new Error(message);
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function plistValue(key) {
  const { stdout } = await execFileAsync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, infoPlist]);
  return stdout.trim();
}

async function resolveRelativeImport(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const extension of allowedExtensions) {
    const candidate = extension ? `${base}${extension}` : base;
    const stats = await fs.stat(candidate).catch(() => null);
    if (stats?.isFile()) return candidate;
  }
  for (const extension of [".mjs", ".js", ".cjs", ".jsx", ".json"]) {
    const candidate = path.join(base, `index${extension}`);
    const stats = await fs.stat(candidate).catch(() => null);
    if (stats?.isFile()) return candidate;
  }
  return null;
}

function runtimeSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /\bimport\s+(?:[^'"()]+?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+[^'"()]+?\s+from\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[1]);
  }
  return [...specifiers];
}

function isPackageAllowed(specifier) {
  if (specifier.startsWith("node:")) return true;
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return packageNames.has(`${scope}/${name}`);
  }
  return packageNames.has(specifier.split("/")[0]);
}

async function assertImportGraph() {
  const queue = [];
  const seen = new Set();
  for (const relative of entryFiles) {
    const absolute = path.join(resourcesApp, relative);
    if (!await exists(absolute)) fail(`运行期入口缺失：${relative}`);
    queue.push(absolute);
  }
  while (queue.length) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    const source = await fs.readFile(current, "utf8");
    for (const specifier of runtimeSpecifiers(source)) {
      if (!specifier.startsWith(".")) {
        if (!isPackageAllowed(specifier)) fail(`未登记的运行期包导入：${specifier} (${path.relative(resourcesApp, current)})`);
        continue;
      }
      const resolved = await resolveRelativeImport(current, specifier);
      if (!resolved) fail(`运行期相对导入缺失：${specifier} (${path.relative(resourcesApp, current)})`);
      if (!resolved.startsWith(resourcesApp + path.sep)) fail(`运行期导入逃逸包目录：${specifier} (${path.relative(resourcesApp, current)})`);
      queue.push(resolved);
    }
  }
  return [...seen].map((file) => path.relative(resourcesApp, file)).sort();
}

await fs.access(executable);
await fs.access(infoPlist);
await fs.access(resourcesApp);
await execFileAsync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]);
const { stdout: archOutput } = await execFileAsync("lipo", ["-archs", executable]);
const architectures = archOutput.trim().split(/\s+/).filter(Boolean);
if (!architectures.includes("arm64")) fail(`候选 App 不是 arm64：${architectures.join(", ") || "unknown"}`);
if (architectures.some((arch) => arch !== "arm64")) fail(`候选 App 含非 arm64 架构：${architectures.join(", ")}`);
const bundleId = await plistValue("CFBundleIdentifier");
const shortVersion = await plistValue("CFBundleShortVersionString");
const bundleVersion = await plistValue("CFBundleVersion");
const bundleIconFile = await plistValue("CFBundleIconFile");
const iconFileName = bundleIconFile.endsWith(".icns") ? bundleIconFile : `${bundleIconFile}.icns`;
const packagedIcon = path.join(appPath, "Contents", "Resources", iconFileName);
const configuredIcon = path.resolve(desktopRoot, packageJson.build.mac.icon);
if (!(await fs.readFile(packagedIcon)).equals(await fs.readFile(configuredIcon))) {
  fail(`应用图标与 MORROW 品牌图标不一致：${bundleIconFile}`);
}
const runtimeIcon = "assets/branding/morrow-app-icon.png";
if (!(await fs.readFile(path.join(resourcesApp, runtimeIcon))).equals(await fs.readFile(path.join(desktopRoot, runtimeIcon)))) {
  fail("运行时 Dock 图标与 MORROW 品牌图标不一致");
}
if (bundleId !== expectedBundleId) fail(`bundle id 不一致：${bundleId} !== ${expectedBundleId}`);
if (shortVersion !== expectedDisplayVersion) fail(`CFBundleShortVersionString 不一致：${shortVersion} !== ${expectedDisplayVersion}`);
if (bundleVersion !== expectedBundleVersion) fail(`CFBundleVersion 不一致：${bundleVersion} !== ${expectedBundleVersion}`);
const packagedPackageJson = JSON.parse(await fs.readFile(path.join(resourcesApp, "package.json"), "utf8"));
if (packagedPackageJson.version !== packageJson.version) fail(`候选包 package version 不一致：${packagedPackageJson.version} !== ${packageJson.version}`);
if (packagedPackageJson.build) fail("候选 Resources/app/package.json 不应携带 electron-builder build 配置");
for (const relative of requiredFiles) {
  if (!await exists(path.join(resourcesApp, relative))) fail(`候选资源缺失：${relative}`);
}
for (const name of ["morrow-iphone-share", "morrow-live-watermark", "morrow-delivery-inspect"]) {
  const helper = path.join(resourcesApp, "native/bin", name);
  await fs.access(helper, fs.constants.X_OK);
  if ((await execFileAsync("lipo", ["-archs", helper])).stdout.trim() !== "arm64") fail(`${name} 架构不匹配`);
  await execFileAsync("codesign", ["--verify", "--strict", helper]);
}
for (const relative of ["data", ".license-admin", "license-state.json", ".license-state.json", "issued-licenses.json", "morrow-license-private.pem"]) {
  if (await exists(path.join(resourcesApp, relative))) fail(`候选包不允许包含运行数据或管理员凭据：${relative}`);
}
const packagedLicenseSource = await fs.readFile(path.join(resourcesApp, "src/modules/private-domain/license/server.mjs"), "utf8");
if (packagedLicenseSource.includes("MORROW_LICENSE_TEST_MODE")) fail("发布授权服务仍包含环境变量免授权入口");
const importFiles = await assertImportGraph();
console.log(JSON.stringify({
  appPath,
  bundleId,
  shortVersion,
  bundleVersion,
  bundleIconFile,
  architectures,
  checkedRuntimeFiles: importFiles.length,
  requiredFiles,
}, null, 2));
