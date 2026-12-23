import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(decodeURIComponent(new URL("..", import.meta.url).pathname));
const host = fs.readFileSync(path.join(root, "src/host/morrow-host.mjs"), "utf8");

const exportPath = host.slice(host.indexOf("async function exportWatermarkedImages"), host.indexOf("async function replacePublishStaging"));
const collect = host.slice(host.indexOf("async function collectPublishOriginals"), host.indexOf("async function streamPublishStaging"));
assert.match(exportPath, /renderMediaAnnotationBuffer\(sourceBuffer, annotation\)/);
assert.match(exportPath, /forceFormat: true/);
assert.match(collect, /payload\.metadata\?\.mediaAnnotations/);
assert.match(collect, /stableMediaIdentity\(value, index/);
assert.match(collect, /privacy\?\.enabled !== false && privacy\?\.regions\?\.length/);
assert.match(collect, /if \(masked\.length\) \{\s*throw new Error/);
assert.doesNotMatch(collect, /renderMediaAnnotationBuffer|prepareMorrowPublishedImage/);
console.log("已验证单独导出仍合成标注，发布归集遇到隐私打码会阻止原件外发。");
