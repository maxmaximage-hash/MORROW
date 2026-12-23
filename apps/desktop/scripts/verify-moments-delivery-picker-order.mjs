import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopBridge = fs.readFileSync(path.join(root, "electron/creation-desktop.cjs"), "utf8");
const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
const creationHost = fs.readFileSync(path.join(root, "src/modules/creation-studio/host/creation-host.mjs"), "utf8");
const deliveryHost = fs.readFileSync(path.join(root, "src/modules/creation-studio/host/moments-delivery.mjs"), "utf8");
const appSource = fs.readFileSync(path.join(root, "src/modules/creation-studio/runtime/App.jsx"), "utf8");
const runtimeStyles = fs.readFileSync(path.join(root, "src/modules/creation-studio/runtime/styles.css"), "utf8");

const start = desktopBridge.indexOf('case "deliveryBegin":');
const end = desktopBridge.indexOf('case "deliveryAppend":', start);
assert(start >= 0 && end > start, "deliveryBegin IPC case must exist");
const beginCase = desktopBridge.slice(start, end);
const copyPanel = fs.readFileSync(path.join(root, "src/modules/creation-studio/runtime/DeliveryCopy.jsx"), "utf8");
const coordinator = fs.readFileSync(path.join(root, "src/modules/creation-studio/host/auto-delivery.mjs"), "utf8");
assert.match(beginCase, /autoDelivery\(\)\)\.begin\(payload\)/);
assert.doesNotMatch(beginCase, /showOpenDialog|selectedFolders|payload\.mode|payload\.destination/);
assert.match(desktopBridge, /downloads: app\.getPath\("downloads"\)/);
assert.match(coordinator, /ORIGINALS_ROOT = "\/Volumes\/max ssd 990 pro\/客户待修汇总"/);
assert.doesNotMatch(coordinator, /settings\.(mode|originalsRoot|outputRoot|materialSource)|selectedFolders/);
assert.doesNotMatch(copyPanel + appSource + runtimeStyles, /delivery-options-confirm|delivery-baidu|delivery-template-dialog|delivery-modes|delivery-paths|delivery-rescan|delivery-copy-link/);
assert.match(copyPanel, /delivery-copy-confirm/);
assert.match(copyPanel, /clipboard\.writeText\(text\)/);
assert.match(copyPanel, /delivery-standard/);
assert.match(appSource, /deliveryBegin\(/);
assert.match(appSource, /baiduCompatible: true/);
assert(desktopBridge.includes('case "deliveryCancelBegin"') && preload.includes("deliveryCancelBegin"));
assert(appSource.includes("deliveryCancelBegin") && appSource.includes("beginRequestId"));
assert.match(creationHost, /verifiedFingerprint:\s*verifyContent\s*\?\s*\{ sha256: recordedOriginal\.sha256, bytes: recordedOriginal\.bytes \}/, "resolver must expose the fingerprint it already verified");
assert.match(creationHost, /deliveryOriginalResolver\(\{ cacheOriginals: true(?:,|\})/, "delivery resolver must deduplicate source checks within one request");
assert(deliveryHost.includes("verified?.sha256 === source.sha256 && verified?.bytes === source.bytes"), "preflight must reuse a verified source fingerprint");
assert.match(deliveryHost, /copied\s*=\s*await fileFingerprint\(target, shouldCancel\)/, "post-copy destination checksum verification must remain");
assert(deliveryHost.includes("shouldCancel?.()"), "preflight/copy must check cancellation between large-file steps");

console.log("PASS 一键归集到下载、固定原片根目录、移除旧开关和弹窗、编辑复制、取消及原件校验");
