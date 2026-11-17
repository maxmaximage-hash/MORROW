import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(decodeURIComponent(new URL("..", import.meta.url).pathname));
const host = fs.readFileSync(path.join(root, "src/host/morrow-host.mjs"), "utf8");

assert.match(host, /payload\.metadata\?\.mediaAnnotations/);
assert.match(host, /stableMediaIdentity\(imageValue, index/);
assert.match(host, /renderMediaAnnotationBuffer\(sourceBuffer, annotation\)/);
assert.match(host, /forceFormat: hasPrivacy \|\| hasText \? true/);
assert.match(host, /const privacyRendered = hasPrivacy \|\| hasText/);
console.log("媒体打码发布链路契约通过：发布归集消费每图四边形/文字 recipe，并在导出前强制合成。");
