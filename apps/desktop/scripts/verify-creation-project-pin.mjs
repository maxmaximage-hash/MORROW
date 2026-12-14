import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";

// A real, licensed HTTP Host with only disposable Library data. Never use 4178.
const sandbox = await fs.mkdtemp("/private/tmp/morrow-project-pin-");
const previousDataRoot = process.env.MORROW_DATA_ROOT;
const dataRoot = path.join(sandbox, "data");
const library = path.join(sandbox, "pin.library");
const moments = path.join(library, "records", "creation", "moments");
const sidecar = path.join(library, ".morrow-project-categories.json");
process.env.MORROW_DATA_ROOT = dataRoot;
let server;
let creation;

async function api(endpoint, body) {
  const response = await fetch(`http://127.0.0.1:4187/api/morrow/creation/${endpoint}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.ok(response.ok, `${endpoint}: ${JSON.stringify(result)}`);
  return result;
}
const listIds = async () => (await api("projects")).map((project) => project.projectId);
const snapshots = new Map();
try {
  await fs.mkdir(moments, { recursive: true });
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: library }));
  await fs.writeFile(path.join(library, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }));
  for (const [index, id] of ["a", "b", "c"].entries()) {
    const directory = path.join(moments, `客户-${id}`);
    await fs.mkdir(directory, { recursive: true });
    const filePath = path.join(directory, `客户-${id}-朋友圈搭建方案.json`);
    const contents = JSON.stringify({
      schemaVersion: 8, projectId: id, projectName: `客户-${id}`,
      createdAt: "2026-12-01T00:00:00.000Z", updatedAt: `2026-12-0${index + 1}T00:00:00.000Z`,
      profile: { nickname: `客户-${id}`, avatar: "", cover: "", signature: "保留资料" },
      posts: [{ id: `post-${id}`, text: `保留正文-${id}`, images: [] }],
    });
    await fs.writeFile(filePath, contents);
    snapshots.set(filePath, contents);
  }
  const categories = [{ id: "cat-1", name: "分类一" }, { id: "cat-2", name: "分类二" }];
  const assignments = { a: "cat-1", b: "cat-2", c: "cat-1" };
  await fs.writeFile(sidecar, JSON.stringify({ schemaVersion: 1, categories, assignments, projectOrder: ["a", "b", "c"] }));
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));
  const { createMorrowApiMiddleware } = await import("../src/host/morrow-host.mjs");
  const middleware = createMorrowApiMiddleware({ licenseService });
  async function reloadCreationHost() {
    const host = await import(`../src/modules/creation-studio/host/creation-host.mjs?pin-test=${Date.now()}-${Math.random()}`);
    creation = host.createCreationApiMiddleware();
    return host;
  }
  await reloadCreationHost();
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

  assert.deepEqual(await listIds(), ["a", "b", "c"], "legacy manual order is preserved");
  assert.deepEqual((await api("project-categories")).pinnedProjectIds, []);
  await api("project-pin", { projectId: "c", pinned: true });
  assert.deepEqual(await listIds(), ["c", "a", "b"]);
  await api("project-pin", { projectId: "b", pinned: true });
  assert.deepEqual(await listIds(), ["b", "c", "a"], "most recently pinned project leads");
  assert.deepEqual((await api("project-categories")).assignments, assignments, "pinning does not reclassify projects");
  assert.deepEqual((await api("project-categories")).projectOrder, ["a", "b", "c"]);

  const reloadedHost = await reloadCreationHost();
  assert.deepEqual(await listIds(), ["b", "c", "a"], "pins survive a fresh Host instance");
  assert.deepEqual((await reloadedHost.listCreationProjectCategories()).pinnedProjectIds, ["b", "c"]);
  assert.deepEqual((await api("projects")).map((project) => project.pinned), [true, true, false]);
  await api("project-reorder", { projectId: "a", beforeProjectId: "c", categoryId: "cat-2" });
  assert.deepEqual(await listIds(), ["b", "c", "a"], "manual reorder keeps pins ahead");
  await api("project-pin", { projectId: "b", pinned: false });
  await api("project-pin", { projectId: "c", pinned: false });
  assert.deepEqual(await listIds(), ["b", "a", "c"], "unpin restores the manual ordering");
  assert.deepEqual((await api("project-categories")).assignments, { ...assignments, a: "cat-2" });

  const beforeInvalid = await fs.readFile(sidecar, "utf8");
  for (const body of [{ projectId: "" }, { projectId: " " }, { projectId: 12 }, { projectId: "missing" }, { projectId: "a", pinned: "false" }]) {
    const response = await fetch("http://127.0.0.1:4187/api/morrow/creation/project-pin", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    assert.ok(!response.ok, `invalid pin must fail: ${JSON.stringify(body)}`);
    assert.ok((await response.json()).error);
  }
  assert.equal(await fs.readFile(sidecar, "utf8"), beforeInvalid, "invalid calls must not mutate the Library");
  await Promise.all([api("project-pin", { projectId: "a", pinned: true }), api("project-pin", { projectId: "c", pinned: true })]);
  assert.deepEqual(new Set((await api("project-categories")).pinnedProjectIds), new Set(["a", "c"]), "queued writes keep both pins");
  for (const [filePath, original] of snapshots) assert.equal(await fs.readFile(filePath, "utf8"), original, "pin/reorder must not modify project content");
  console.log("4187 project pin regression passed: persistence, newest-first order, unpin/manual order, categories, concurrent writes, invalid input, unchanged project contents");
} finally {
  if (server?.listening) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (previousDataRoot === undefined) delete process.env.MORROW_DATA_ROOT;
  else process.env.MORROW_DATA_ROOT = previousDataRoot;
  await fs.rm(sandbox, { recursive: true, force: true });
}
