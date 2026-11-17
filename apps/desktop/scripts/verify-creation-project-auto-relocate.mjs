import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-project-auto-relocate-"));
const dataRoot = path.join(sandbox, "data");
const library = path.join(sandbox, "验收.library");
const moments = path.join(library, "records", "creation", "moments");
process.env.MORROW_DATA_ROOT = dataRoot;

function request(middleware, endpoint, { method = "GET", body } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const requestValue = Readable.from(payload ? [Buffer.from(payload)] : []);
  requestValue.method = method;
  requestValue.url = `/api/morrow/creation/${endpoint}`;
  requestValue.headers = {};
  return new Promise((resolve, reject) => {
    const responseValue = {
      statusCode: 200,
      setHeader() {},
      end(chunk = "") {
        resolve({ statusCode: this.statusCode, result: JSON.parse(String(chunk || "{}")) });
      },
    };
    Promise.resolve(middleware(requestValue, responseValue, () => reject(new Error(`${endpoint}: handler did not match`)))).catch(reject);
  });
}

try {
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(moments, { recursive: true });
  await fs.writeFile(path.join(library, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }), "utf8");
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: library }), "utf8");
  const hostModule = await import(`${pathToFileURL(path.join(root, "src/modules/creation-studio/host/creation-host.mjs")).href}?auto-relocate-test=${Date.now()}`);
  const middleware = hostModule.createCreationApiMiddleware();

  const oldDirectory = path.join(moments, "未命名客户");
  const oldPath = path.join(oldDirectory, "未命名客户-朋友圈搭建方案.json");
  const draft = {
    schemaVersion: 8,
    projectId: "auto-relocate-project",
    projectName: "",
    createdAt: "2026-10-28T00:00:00.000Z",
    profile: { nickname: "未命名客户", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "" },
    posts: [{ id: "post-a", text: "旧内容", datetime: "2026-10-28", images: [] }],
  };
  await fs.mkdir(oldDirectory, { recursive: true });
  await fs.writeFile(oldPath, JSON.stringify(draft, null, 2), "utf8");
  const oldHash = (await hostModule.openCreationProjectFile(oldPath)).__morrowSaveGuard.expectedHash;
  const renamed = await request(middleware, "save-project", {
    method: "POST",
    body: {
      project: { ...draft, projectName: "正式客户", posts: [{ ...draft.posts[0], text: "正式内容" }] },
      filePath: oldPath,
      expectedHash: oldHash,
    },
  });
  assert.equal(renamed.statusCode, 200, renamed.result.error);
  assert.equal(renamed.result.autoRelocated, true);
  assert.equal(renamed.result.project.projectName, "正式客户");
  assert.equal(renamed.result.project.posts[0].text, "正式内容");
  assert.equal(await fs.access(oldDirectory).then(() => true).catch(() => false), false, "旧未命名目录必须消失");
  const newPath = path.join(moments, "正式客户", "正式客户-朋友圈搭建方案.json");
  assert.equal(await fs.access(newPath).then(() => true).catch(() => false), true, "新项目目录必须存在");

  const namedDirectory = path.join(moments, "已有命名");
  const namedPath = path.join(namedDirectory, "已有命名-朋友圈搭建方案.json");
  const named = { ...draft, projectId: "named-project", projectName: "已有命名", profile: { ...draft.profile, nickname: "已有命名" } };
  await fs.mkdir(namedDirectory, { recursive: true });
  await fs.writeFile(namedPath, JSON.stringify(named, null, 2), "utf8");
  const namedHash = (await hostModule.openCreationProjectFile(namedPath)).__morrowSaveGuard.expectedHash;
  const renamedNamed = await request(middleware, "save-project", {
    method: "POST",
    body: { project: { ...named, projectName: "改名项目" }, filePath: namedPath, expectedHash: namedHash },
  });
  assert.equal(renamedNamed.statusCode, 200, renamedNamed.result.error);
  assert.equal(renamedNamed.result.autoRelocated, true);
  assert.equal(renamedNamed.result.project.projectName, "改名项目");
  assert.equal(await fs.access(namedPath).then(() => true).catch(() => false), false, "已命名项目旧路径必须消失");
  const renamedNamedPath = path.join(moments, "改名项目", "改名项目-朋友圈搭建方案.json");
  assert.equal(await fs.access(renamedNamedPath).then(() => true).catch(() => false), true, "已命名项目新路径必须存在");

  const occupiedDirectory = path.join(moments, "占用名称");
  const occupiedPath = path.join(occupiedDirectory, "占用名称-朋友圈搭建方案.json");
  const occupied = { ...draft, projectId: "occupied-project", projectName: "占用名称", profile: { ...draft.profile, nickname: "占用名称" } };
  await fs.mkdir(occupiedDirectory, { recursive: true });
  await fs.writeFile(occupiedPath, JSON.stringify(occupied, null, 2), "utf8");
  const occupiedSourceDirectory = path.join(moments, "待改名");
  const occupiedSourcePath = path.join(occupiedSourceDirectory, "待改名-朋友圈搭建方案.json");
  const occupiedSource = { ...draft, projectId: "occupied-source", projectName: "待改名", profile: { ...draft.profile, nickname: "待改名" } };
  await fs.mkdir(occupiedSourceDirectory, { recursive: true });
  await fs.writeFile(occupiedSourcePath, JSON.stringify(occupiedSource, null, 2), "utf8");
  const occupiedSourceHash = (await hostModule.openCreationProjectFile(occupiedSourcePath)).__morrowSaveGuard.expectedHash;
  const occupiedResult = await request(middleware, "save-project", {
    method: "POST",
    body: { project: { ...occupiedSource, projectName: "占用名称" }, filePath: occupiedSourcePath, expectedHash: occupiedSourceHash },
  });
  assert.equal(occupiedResult.statusCode, 409);
  assert.equal(occupiedResult.result.code, "PROJECT_RENAME_CONFLICT");
  assert.equal(await fs.access(occupiedSourcePath).then(() => true).catch(() => false), true, "目标冲突时源项目必须保留");

  const conflictDirectory = path.join(moments, "冲突客户");
  const conflictPath = path.join(conflictDirectory, "冲突客户-朋友圈搭建方案.json");
  const conflict = { ...draft, projectId: "conflict-project", profile: { ...draft.profile, nickname: "冲突客户" } };
  await fs.mkdir(conflictDirectory, { recursive: true });
  await fs.writeFile(conflictPath, JSON.stringify(conflict, null, 2), "utf8");
  const conflictHash = (await hostModule.openCreationProjectFile(conflictPath)).__morrowSaveGuard.expectedHash;
  await fs.writeFile(conflictPath, JSON.stringify({ ...conflict, posts: [{ ...conflict.posts[0], text: "外部修改" }] }, null, 2), "utf8");
  const stale = await request(middleware, "save-project", {
    method: "POST",
    body: { project: { ...conflict, projectName: "冲突正式客户" }, filePath: conflictPath, expectedHash: conflictHash },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.result.code, "PROJECT_REVISION_CONFLICT");
  assert.equal(await fs.access(conflictDirectory).then(() => true).catch(() => false), true, "revision 冲突时旧目录必须保留");
  assert.equal(await fs.access(path.join(moments, "冲突正式客户")).then(() => true).catch(() => false), false, "revision 冲突时不得先迁移目录");
  console.log("creation project auto-relocate regression passed");
} finally {
  await fs.rm(sandbox, { recursive: true, force: true });
}
