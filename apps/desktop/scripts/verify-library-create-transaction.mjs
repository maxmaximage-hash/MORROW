import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";

const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-library-create-"));
const sourceHost = path.resolve("src/host/morrow-host.mjs");
const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));

async function startHost(dataRoot, revision) {
  process.env.MORROW_DATA_ROOT = dataRoot;
  const { createMorrowApiMiddleware } = await import(`${pathToFileURL(sourceHost).href}?library-create=${revision}-${Date.now()}`);
  const middleware = createMorrowApiMiddleware({ licenseService });
  const server = http.createServer((request, response) => Promise.resolve(middleware(request, response, () => {
    response.statusCode = 404;
    response.end("not found");
  })).catch((error) => {
    response.statusCode = 500;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ error: error.message }));
  }));
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function request(host, endpoint, { method = "GET", body } = {}) {
  const response = await fetch(`${host.baseUrl}/api/morrow/${endpoint}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  return { response, result };
}

let host;
let restarted;
let blockedHost;
try {
  const dataRoot = path.join(sandbox, "data");
  host = await startHost(dataRoot, "first");
  const created = await request(host, "library-create", { method: "POST", body: { name: "RAVEN 朋友圈" } });
  assert.equal(created.response.status, 200, created.result.error);
  assert.equal(path.basename(created.result.directory), "RAVEN 朋友圈.library");
  assert.deepEqual(created.result.state?.planner, { posts: [], assets: [], tags: [], templates: [], publishEvents: [] }, "new Library must return an initialized state");

  const manifest = JSON.parse(await fs.readFile(path.join(created.result.directory, "manifest.json"), "utf8"));
  assert.equal(manifest.name, "RAVEN 朋友圈");
  assert.equal(manifest.schemaVersion, 5);
  assert(manifest.libraryId && manifest.createdAt, "new Library manifest must have a stable identity");
  for (const relativePath of [
    "records/library.json",
    "records/creation/moments",
    "records/creation/chats",
    "records/revisions",
    "assets/sha256",
    "assets/watermarks",
    "derivatives/thumbnails",
    "derivatives/preview-cache",
    "exports/phone-screenshots",
    "external-sources",
    "locks",
    "backups",
    ".runtime/publish-staging",
  ]) {
    const stat = await fs.stat(path.join(created.result.directory, relativePath));
    assert(relativePath.endsWith("library.json") ? stat.isFile() : stat.isDirectory(), `missing ${relativePath}`);
  }

  const duplicate = await request(host, "library-create", { method: "POST", body: { name: "RAVEN 朋友圈" } });
  assert.equal(duplicate.response.status, 500);
  assert.match(duplicate.result.error || "", /同名 Library 已经存在/);

  const suffixName = await request(host, "library-create", { method: "POST", body: { name: "带后缀.library" } });
  assert.equal(suffixName.response.status, 200, suffixName.result.error);
  assert.equal(path.basename(suffixName.result.directory), "带后缀.library", "the suffix must not be duplicated");
  await host.close(); host = null;

  restarted = await startHost(dataRoot, "restart");
  const reopened = await request(restarted, "library");
  assert.equal(reopened.response.status, 200, reopened.result.error);
  assert.equal(reopened.result.directory, suffixName.result.directory, "the last created Library must reopen after Host restart");
  assert(reopened.result.state?.planner, "the reopened Library must retain its initialized record");

  const blockedRoot = path.join(sandbox, "blocked-root");
  await fs.writeFile(blockedRoot, "not a directory", "utf8");
  blockedHost = await startHost(blockedRoot, "write-failure");
  const blocked = await request(blockedHost, "library-create", { method: "POST", body: { name: "不能创建" } });
  assert.equal(blocked.response.status, 500, "an unwritable/invalid destination must not report success");
  assert.match(blocked.result.error || "", /^创建 Library 失败：/);
  const leftovers = await fs.readdir(sandbox);
  assert.equal(leftovers.some((name) => name.startsWith(".library-create-")), false, "failed creation must remove its staging directory");
  console.log("Library creation transaction regression passed: normal, Chinese/space, suffix, duplicate, restart, and failed destination.");
} finally {
  if (host) await host.close().catch(() => {});
  if (restarted) await restarted.close().catch(() => {});
  if (blockedHost) await blockedHost.close().catch(() => {});
  await fs.rm(sandbox, { recursive: true, force: true });
}
