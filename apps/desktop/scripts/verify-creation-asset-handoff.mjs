import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";
import {
  creationAssetTransferReference,
  creationLibraryAssetHash,
} from "../src/modules/shared/media/creation-asset-transfer.mjs";
import {
  libraryMasterRef,
  storeLibraryImageBuffer,
} from "../src/modules/shared/media/library-image-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve("@gravity/watermark-editor"))("sharp");
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-creation-handoff-"));
const dataRoot = path.join(sandbox, "data");
let libraryDirectory = "";

function request(middleware, endpoint, { method = "GET", body } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const requestValue = Readable.from(payload ? [Buffer.from(payload)] : []);
  requestValue.method = method;
  requestValue.url = `/api/morrow/${endpoint}`;
  requestValue.headers = {};
  return new Promise((resolve, reject) => {
    const responseValue = {
      statusCode: 200,
      setHeader() {},
      end(chunk = "") {
        const result = JSON.parse(String(chunk || "{}"));
        if (this.statusCode >= 400) reject(new Error(result.error || String(this.statusCode)));
        else resolve(result);
      },
    };
    Promise.resolve(middleware(requestValue, responseValue, () => reject(new Error(`${endpoint}: handler did not match`)))).catch(reject);
  });
}

try {
  await fs.mkdir(dataRoot, { recursive: true });

  process.env.MORROW_DATA_ROOT = dataRoot;
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));
  const hostModule = await import(`${pathToFileURL(path.join(root, "src", "host", "morrow-host.mjs")).href}?creation-handoff-test=${Date.now()}`);
  const middleware = hostModule.createMorrowApiMiddleware({ licenseService });
  const created = await request(middleware, "library-create", { method: "POST", body: { name: "验收" } });
  libraryDirectory = created.directory;
  const source = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 72, g: 121, b: 176 } },
  }).jpeg().toBuffer();
  const stored = await storeLibraryImageBuffer({ libraryDirectory, buffer: source, kind: "content" });
  const transferRef = creationAssetTransferReference({ assetId: `sha256:${stored.hash}`, hash: stored.hash, src: "/api/morrow/creation/library-assets/preview-only/master/ignored" });
  assert.equal(transferRef, `morrow-library://sha256/${stored.hash}`, "handoff must use the Library hash, never a creation preview session URL");
  assert.equal(creationLibraryAssetHash(transferRef), stored.hash);
  assert.equal(creationAssetTransferReference("data:image/jpeg;base64,Zm9v"), "data:image/jpeg;base64,Zm9v", "new unsaved images must still be accepted through the existing data-URL path");
  const imported = await request(middleware, "creation-asset-import", { method: "POST", body: { images: [transferRef] } });
  assert.deepEqual(imported.images, [`/api/morrow/media/${stored.hash}.jpg`], "the content library must receive a canonical MORROW media URL");
  const master = await fs.readFile(path.join(libraryDirectory, libraryMasterRef(stored.hash)));
  assert.ok(master.length > 0, "the stable source asset must remain available after handoff");
  await assert.rejects(
    request(middleware, "creation-asset-import", { method: "POST", body: { images: ["/api/morrow/creation/library-assets/preview-only/master/not-a-stable-ref"] } }),
    /无法读取|图片/,
    "a preview-session URL must never silently enter the content library",
  );
  console.log("模拟器→内容库图片交接验证通过：稳定哈希、正式媒体地址、临时预览地址拒绝均已覆盖。");
} finally {
  await fs.rm(sandbox, { recursive: true, force: true });
}
