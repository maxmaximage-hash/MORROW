import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostModule = pathToFileURL(path.join(workspace, "src/modules/creation-studio/host/creation-host.mjs")).href;
const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-post-copy-"));
const libraryDirectory = path.join(dataRoot, "验收.library");
const momentsDirectory = path.join(libraryDirectory, "records", "creation", "moments");
const sourceDirectory = path.join(momentsDirectory, "源项目");
const targetDirectory = path.join(momentsDirectory, "目标项目");
const sourceFile = path.join(sourceDirectory, "源项目-朋友圈搭建方案.json");
const targetFile = path.join(targetDirectory, "目标项目-朋友圈搭建方案.json");
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const sourceProject = {
  schemaVersion: 8,
  projectId: "source-project-id",
  projectName: "源项目",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  theme: "light",
  profile: { nickname: "源用户", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "" },
  posts: [{ id: "post-a", text: "下次一起吃饭吗", datetime: "2026-08-02", visibility: "公开", layoutMode: "standard", images: [{ id: "image-a", src: pixel, thumbSrc: pixel, name: "one.png" }], social: { likeIds: ["person-a"], comments: [{ id: "comment-a", text: "源项目评论" }] } }],
};
const targetProject = {
  schemaVersion: 8,
  projectId: "target-project-id",
  projectName: "目标项目",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  theme: "light",
  profile: { nickname: "目标用户", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "" },
  posts: [],
};

try {
  await fs.mkdir(sourceDirectory, { recursive: true });
  await fs.mkdir(targetDirectory, { recursive: true });
  await fs.writeFile(path.join(libraryDirectory, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }), "utf8");
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: libraryDirectory }), "utf8");
  await fs.writeFile(sourceFile, JSON.stringify(sourceProject, null, 2), "utf8");
  await fs.writeFile(targetFile, JSON.stringify(targetProject, null, 2), "utf8");
  const program = `
    import assert from "node:assert/strict";
    import fs from "node:fs/promises";
    const { copyCreationPostToProject } = await import(${JSON.stringify(hostModule)});
    const result = await copyCreationPostToProject({
      sourceProjectId: "source-project-id",
      sourceFilePath: ${JSON.stringify(sourceFile)},
      postId: "post-a",
      targetProjectId: "target-project-id",
      targetFilePath: ${JSON.stringify(targetFile)},
    });
    assert.equal(result.sourceProjectId, "source-project-id");
    assert.equal(result.targetProjectId, "target-project-id");
    assert.notEqual(result.copiedPostId, "post-a");
    assert.equal(result.project.posts.length, 1);
    assert.equal(result.project.posts[0].text, "下次一起吃饭吗");
    assert.equal(result.project.posts[0].images.length, 1);
    assert.notEqual(result.project.posts[0].images[0].id, "image-a");
    assert.deepEqual(result.project.posts[0].social, { likeIds: [], comments: [] });
    const persisted = JSON.parse(await fs.readFile(${JSON.stringify(targetFile)}, "utf8"));
    assert.equal(persisted.posts.length, 1);
    assert.ok(persisted.posts[0].images[0].assetId);
    assert.match(persisted.posts[0].images[0].hash, /^[a-f0-9]{64}$/);
    const original = JSON.parse(await fs.readFile(${JSON.stringify(sourceFile)}, "utf8"));
    assert.deepEqual(original, ${JSON.stringify(sourceProject)});
    await assert.rejects(() => copyCreationPostToProject({ sourceProjectId: "source-project-id", sourceFilePath: ${JSON.stringify(sourceFile)}, postId: "post-a", targetProjectId: "source-project-id", targetFilePath: ${JSON.stringify(sourceFile)} }), /其他项目/);
    console.log("creation post copy regression passed");
  `;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", program], {
      cwd: workspace,
      env: { ...process.env, MORROW_DATA_ROOT: dataRoot },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`creation post copy regression exited ${code}`)));
  });
} finally {
  await fs.rm(dataRoot, { recursive: true, force: true });
}
