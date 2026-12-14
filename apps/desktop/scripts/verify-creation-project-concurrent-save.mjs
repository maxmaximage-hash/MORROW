import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-project-concurrent-save-"));
const dataRoot = path.join(sandbox, "data");
const library = path.join(sandbox, "并发.library");
const moments = path.join(library, "records", "creation", "moments");
process.env.MORROW_DATA_ROOT = dataRoot;

function request(middleware, endpoint, body) {
  const payload = JSON.stringify(body);
  const requestValue = Readable.from([Buffer.from(payload)]);
  requestValue.method = "POST";
  requestValue.url = `/api/morrow/creation/${endpoint}`;
  requestValue.headers = {};
  return new Promise((resolve, reject) => {
    const responseValue = {
      statusCode: 200,
      setHeader() {},
      end(chunk = "") { resolve({ statusCode: this.statusCode, result: JSON.parse(String(chunk || "{}")) }); },
    };
    Promise.resolve(middleware(requestValue, responseValue, () => reject(new Error(`${endpoint}: handler did not match`)))).catch(reject);
  });
}

try {
  await fs.mkdir(moments, { recursive: true });
  await fs.writeFile(path.join(library, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }), "utf8");
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: library }), "utf8");
  const host = await import(`${pathToFileURL(path.join(root, "src/modules/creation-studio/host/creation-host.mjs")).href}?concurrent-save-test=${Date.now()}`);
  const middleware = host.createCreationApiMiddleware();
  const projectDirectory = path.join(moments, "并发客户");
  const projectPath = path.join(projectDirectory, "并发客户-朋友圈搭建方案.json");
  const base = {
    schemaVersion: 8,
    projectId: "concurrent-project",
    projectName: "并发客户",
    createdAt: "2026-11-28T00:00:00.000Z",
    profile: { nickname: "并发客户", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "基础签名" },
    posts: [{ id: "post-a", text: "基础正文", location: "", datetime: "2026-11-28", visibility: "公开", images: [] }],
  };
  await fs.mkdir(projectDirectory, { recursive: true });
  await fs.writeFile(projectPath, JSON.stringify(base, null, 2), "utf8");
  const opened = await host.openCreationProjectFile(projectPath);
  const expectedHash = opened.__morrowSaveGuard.expectedHash;
  const external = { ...base, profile: { ...base.profile, signature: "另一台电脑的签名" } };
  await fs.writeFile(projectPath, JSON.stringify(external, null, 2), "utf8");
  const local = { ...base, posts: [{ ...base.posts[0], text: "本机正文" }] };
  const merged = await request(middleware, "save-project", { project: local, baseProject: base, filePath: projectPath, expectedHash });
  assert.equal(merged.statusCode, 200, merged.result.error);
  assert.equal(merged.result.merged, true);
  assert.equal(merged.result.project.profile.signature, "另一台电脑的签名");
  assert.equal(merged.result.project.posts[0].text, "本机正文");

  const stale = await request(middleware, "save-project", { project: { ...base, posts: [{ ...base.posts[0], text: "旧客户端" }] }, filePath: projectPath, expectedHash });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.result.code, "PROJECT_REVISION_CONFLICT");
  console.log("creation project concurrent save regression passed");
} finally {
  await fs.rm(sandbox, { recursive: true, force: true });
}
