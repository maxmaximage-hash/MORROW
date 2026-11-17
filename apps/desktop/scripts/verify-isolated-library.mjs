import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";

const root = await fs.mkdtemp("/private/tmp/morrow-library-license-regression-");
const previousRoot = process.env.MORROW_DATA_ROOT;
process.env.MORROW_DATA_ROOT = path.join(root, "data");
let server;
try {
  const licenseService = await createIsolatedLicenseService(path.join(root, "license"));
  const { createMorrowApiMiddleware } = await import("../src/host/morrow-host.mjs");
  const { createCreationApiMiddleware } = await import("../src/modules/creation-studio/host/creation-host.mjs");
  const middleware = createMorrowApiMiddleware({ licenseService });
  const creation = createCreationApiMiddleware();
  server = http.createServer((req, res) => {
    Promise.resolve(middleware(req, res, () => creation(req, res, () => {
      res.statusCode = 404;
      res.end("not found");
    }))).catch((error) => { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(4187, "127.0.0.1", resolve);
  });
  for (const script of ["verify-unified-library-layout.mjs", "verify-library-integrity.mjs"]) {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join("scripts", script), "http://127.0.0.1:4187"], { maxBuffer: 10 * 1024 * 1024 });
    process.stdout.write(stdout);
  }
  console.log("4187 隔离 Library 回归通过：使用真实签名临时授权，无测试环境放行或真实状态访问。");
} finally {
  if (server?.listening) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (previousRoot === undefined) delete process.env.MORROW_DATA_ROOT; else process.env.MORROW_DATA_ROOT = previousRoot;
  await fs.rm(root, { recursive: true, force: true });
}
