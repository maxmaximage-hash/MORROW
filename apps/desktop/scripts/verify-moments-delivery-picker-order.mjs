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
const picker = beginCase.indexOf("showOpenDialog");
const begin = beginCase.indexOf("beginCreationDelivery");
assert(picker >= 0, "deliveryBegin must show the destination picker");
assert(begin > picker, "destination picker must be shown before source validation and copy");
assert(!beginCase.includes("preflightCreationDelivery"), "deliveryBegin must not preflight before opening the picker");
assert(beginCase.includes("chosen.canceled"), "picker cancellation must return without creating a delivery session");
assert(beginCase.includes("requestId: payload.requestId"), "delivery begin must carry a cancellable request id");
assert(beginCase.includes("selectedFolders: payload.selectedFolders"), "delivery begin must carry selected template folders");
assert(desktopBridge.includes('case "deliveryCancelBegin"'), "desktop bridge must accept cancellation before a session id exists");
assert(preload.includes("deliveryCancelBegin"), "preload must expose begin-stage cancellation");
assert(appSource.includes("deliveryCancelBegin") && appSource.includes("beginRequestId"), "renderer must cancel the begin stage without a session id");
assert(appSource.includes("delivery-options-confirm") && appSource.includes("selectedFolders"), "renderer must require template selection before starting delivery");
assert.match(runtimeStyles, /\.delivery-template-dialog\s*\{[^}]*height:\s*min\(calc\(100vh - 48px\), 900px\)[^}]*box-sizing:\s*border-box[^}]*overflow:\s*hidden/s, "delivery picker must fit inside the viewport");
assert.match(runtimeStyles, /\.delivery-template-options\s*\{[^}]*flex:\s*1 1 0[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto/s, "delivery picker options must scroll independently");
assert.match(runtimeStyles, /\.delivery-template-dialog footer\s*\{[^}]*flex:\s*0 0 auto/s, "delivery picker footer must remain visible");

assert.match(creationHost, /verifiedFingerprint:\s*verifyContent\s*\?\s*\{ sha256: recordedOriginal\.sha256, bytes: recordedOriginal\.bytes \}/, "resolver must expose the fingerprint it already verified");
assert.match(creationHost, /deliveryOriginalResolver\(\{ cacheOriginals: true(?:,|\})/, "delivery resolver must deduplicate source checks within one request");
assert(deliveryHost.includes("verified?.sha256 === source.sha256 && verified?.bytes === source.bytes"), "preflight must reuse a verified source fingerprint");
assert.match(deliveryHost, /copied\s*=\s*await fileFingerprint\(target, shouldCancel\)/, "post-copy destination checksum verification must remain");
assert(deliveryHost.includes("shouldCancel?.()"), "preflight/copy must check cancellation between large-file steps");

console.log(JSON.stringify({ result: "passed", checks: 13, details: [
  "destination picker opens before preflight",
  "cancelled picker creates no session",
  "begin request carries a cancellation token",
  "begin-stage cancellation is exposed through the desktop bridge",
  "delivery resolver deduplicates source verification",
  "preflight reuses verified source fingerprint",
  "large-file preflight and copy check cancellation",
  "copied originals remain checksum verified",
] }, null, 2));
