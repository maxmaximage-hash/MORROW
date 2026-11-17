import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";

const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-schedule-restart-"));
process.env.MORROW_DATA_ROOT = path.join(sandbox, "data");
const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));

async function startHost(revision) {
  const { createMorrowApiMiddleware } = await import(`../src/host/morrow-host.mjs?schedule-restart=${revision}-${Date.now()}`);
  const middleware = createMorrowApiMiddleware({ licenseService });
  const server = http.createServer((request, response) => Promise.resolve(middleware(request, response, () => {
    response.statusCode = 404;
    response.end("not found");
  })).catch((error) => {
    response.statusCode = 500;
    response.end(JSON.stringify({ error: error.message }));
  }));
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

async function request(host, endpoint, { method = "GET", body } = {}) {
  const response = await fetch(`${host.baseUrl}/api/morrow/${endpoint}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, `${endpoint}: ${result.error || response.status}`);
  return result;
}

let host;
let restarted;
try {
  host = await startHost("first");
  const created = await request(host, "library-create", { method: "POST", body: { name: "排期重启隔离验收" } });
  assert(created.directory.startsWith(sandbox), "schedule validation must use an isolated Library");
  const state = structuredClone(created.state || {});
  state.planner = {
    ...(state.planner || {}),
    assets: [{ id: "scheduled-asset", contentType: "ad", adStatus: "active", text: "排期资产", images: [], tags: [], copyVariants: [{ id: "a", label: "A", text: "A" }] }],
    posts: [
      { id: "manual-27", assetId: "scheduled-asset", date: "2026-08-27", slot: "afternoon", order: 0, status: "pending", scheduleSnapshot: { date: "2026-08-27", slot: "afternoon", order: 0, status: "pending" } },
      { id: "manual-28", assetId: "scheduled-asset", date: "2026-08-28", slot: "afternoon", order: 0, status: "pending", scheduleSnapshot: { date: "2026-08-28", slot: "afternoon", order: 0, status: "pending" } },
      { id: "manual-28-collision", assetId: "scheduled-asset", date: "2026-08-28", slot: "afternoon", order: 1, status: "pending", scheduleSnapshot: { date: "2026-08-28", slot: "afternoon", order: 1, status: "pending" } },
    ],
    tags: [], templates: [], publishEvents: [], selectedId: "manual-28", selectedDate: "2026-08-28", managerMonth: "2026-08", planningEndDate: "2026-08-28",
  };
  const firstSave = await request(host, "library-save", { method: "POST", body: { sessionId: created.sessionId, expectedRevision: created.revision, state } });
  const moved = structuredClone(state);
  const record = moved.planner.posts.find((post) => post.id === "manual-28");
  record.date = "2026-09-01";
  record.slot = "evening";
  record.scheduleSnapshot.date = "2026-09-01";
  record.scheduleSnapshot.slot = "evening";
  moved.planner.selectedDate = "2026-09-01";
  moved.planner.managerMonth = "2026-09";
  moved.planner.planningEndDate = "2026-09-01";
  await request(host, "library-save", { method: "POST", body: { sessionId: created.sessionId, expectedRevision: firstSave.revision, state: moved } });
  await host.close(); host = null;
  restarted = await startHost("restart");
  const reopened = await request(restarted, "library");
  const posts = reopened.state.planner.posts;
  const movedAgain = posts.find((post) => post.id === "manual-28");
  assert.deepEqual({ date: movedAgain.date, slot: movedAgain.slot, snapshotDate: movedAgain.scheduleSnapshot.date, snapshotSlot: movedAgain.scheduleSnapshot.slot }, { date: "2026-09-01", slot: "evening", snapshotDate: "2026-09-01", snapshotSlot: "evening" }, "editing a scheduled item must persist an exact cross-month date and slot after Host restart");
  assert.equal(movedAgain.assetId, "scheduled-asset", "a moved pending schedule must retain its canonical asset identity after Host restart");
  assert.equal(movedAgain.scheduleSnapshot.status, "pending", "a moved pending schedule must retain its schedule snapshot after Host restart");
  assert.equal(reopened.state.planner.assets.filter((asset) => asset.id === "scheduled-asset").length, 1, "moving a schedule must not clone or remove its canonical asset");
  assert.equal(posts.filter((post) => post.id === "manual-28" && post.date === "2026-08-28").length, 0, "the original schedule position must disappear after moving");
  assert.equal(posts.filter((post) => post.date === "2026-08-28" && post.slot === "afternoon").length, 1, "moving one co-located schedule must leave the other record in its original position");
  console.log("planner schedule restart regression passed: 8/27 afternoon, 8/28 collision, cross-month move, exact snapshot, and Host restart");
} finally {
  if (host) await host.close().catch(() => {});
  if (restarted) await restarted.close().catch(() => {});
  await fs.rm(sandbox, { recursive: true, force: true });
}
