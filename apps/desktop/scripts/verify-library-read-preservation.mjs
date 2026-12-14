import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";

const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-library-read-preservation-"));
const dataRoot = path.join(sandbox, "data");
const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));
process.env.MORROW_DATA_ROOT = dataRoot;
const { createMorrowApiMiddleware } = await import(`${pathToFileURL(path.resolve("src/host/morrow-host.mjs")).href}?read-preservation=${Date.now()}`);
const middleware = createMorrowApiMiddleware({ licenseService });
const server = http.createServer((request, response) => Promise.resolve(middleware(request, response, () => {
  response.statusCode = 404;
  response.end("not found");
})).catch((error) => {
  response.statusCode = 500;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ error: error.message }));
}));

async function request(endpoint, options = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/morrow/${endpoint}`, options);
  const result = await response.json();
  return { response, result };
}

try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const created = await request("library-create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "读取保真回归" }),
  });
  assert.equal(created.response.status, 200, created.result.error);
  const directory = created.result.directory;
  const inline = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==";
  const state = {
    profile: {},
    theme: "dark",
    watermark: {},
    planner: {
      posts: [{ id: "post-1", assetId: "asset-1", images: ["/api/morrow/media/existing.jpg"] }],
      assets: [{ id: "asset-1", images: ["/api/morrow/media/existing.jpg"] }],
      tags: [],
      templates: [],
      publishEvents: [{ id: "event-1", postId: "post-1", snapshot: { images: [inline] } }],
    },
    savedAt: new Date().toISOString(),
  };
  await fs.writeFile(path.join(directory, "records", "library.json"), JSON.stringify(state), "utf8");
  const reopened = await request("library");
  assert.equal(reopened.response.status, 200, reopened.result.error);
  assert.equal(reopened.result.state.planner.posts.length, 1, "existing posts must be returned");
  assert.equal(reopened.result.state.planner.assets.length, 1, "existing assets must be returned");
  assert.equal(reopened.result.state.planner.publishEvents[0].snapshot.images[0], inline, "historical inline media must survive the read");
  await fs.writeFile(path.join(directory, "locks", "library-assets.lock"), JSON.stringify({ device: "other-device" }), "utf8");
  const saved = await request("library-save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      state: { ...reopened.result.state, theme: "dark" },
      sessionId: reopened.result.sessionId,
      expectedRevision: reopened.result.revision,
    }),
  });
  assert.equal(saved.response.status, 200, saved.result.error);
  assert.equal(saved.result.state.planner.publishEvents[0].snapshot.images[0], inline, "normal saves must preserve history bytes without acquiring the image index lock");
  console.log("Library read preservation regression passed: existing content is returned without synchronous history migration.");
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await fs.rm(sandbox, { recursive: true, force: true });
}
