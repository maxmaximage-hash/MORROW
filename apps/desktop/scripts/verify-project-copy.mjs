import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostModule = pathToFileURL(path.join(workspace, "src/modules/creation-studio/host/creation-host.mjs")).href;
const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-project-copy-"));
const libraryDirectory = path.join(dataRoot, "验收.library");
const projectDirectory = path.join(libraryDirectory, "records", "creation", "moments", "示例甲");
const sourceFile = path.join(projectDirectory, "示例甲-朋友圈搭建方案.json");
const sourceProject = {
  schemaVersion: 7,
  projectId: "source-project-id",
  projectName: "示例甲",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  theme: "light",
  profile: { nickname: "示例甲", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "测试" },
  posts: [{ id: "post-a", text: "完整内容", datetime: "2026-08-02", visibility: "公开", layoutMode: "standard", images: [], social: { likeIds: ["person-a"], comments: [] } }],
};

try {
  await fs.mkdir(projectDirectory, { recursive: true });
  await fs.writeFile(path.join(libraryDirectory, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }), "utf8");
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: libraryDirectory }), "utf8");
  await fs.writeFile(sourceFile, JSON.stringify(sourceProject, null, 2), "utf8");
  const program = `
    import assert from "node:assert/strict";
    import fs from "node:fs/promises";
    import path from "node:path";
    const { duplicateCreationProject } = await import(${JSON.stringify(hostModule)});
    const result = await duplicateCreationProject({ projectId: "source-project-id", filePath: ${JSON.stringify(sourceFile)}, projectName: "示例甲客户二号" });
    assert.notEqual(result.projectId, "source-project-id");
    assert.equal(result.sourceProjectId, "source-project-id");
    assert.equal(result.project.projectName, "示例甲客户二号");
    assert.equal(result.project.sourceProjectId, "source-project-id");
    assert.equal(result.project.posts[0].text, "完整内容");
    assert.notEqual(result.filePath, ${JSON.stringify(sourceFile)});
    const original = JSON.parse(await fs.readFile(${JSON.stringify(sourceFile)}, "utf8"));
    assert.deepEqual(original, ${JSON.stringify(sourceProject)});
    await assert.rejects(() => duplicateCreationProject({ projectId: "source-project-id", filePath: ${JSON.stringify(sourceFile)}, projectName: "示例甲客户二号" }), /已存在/);
    await assert.rejects(() => duplicateCreationProject({ projectId: "source-project-id", filePath: ${JSON.stringify(sourceFile)}, projectName: "../逃逸" }), /特殊字符/);
    console.log("project copy regression passed");
  `;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", program], {
      cwd: workspace,
      env: { ...process.env, MORROW_DATA_ROOT: dataRoot },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`project copy regression exited ${code}`)));
  });
} finally {
  await fs.rm(dataRoot, { recursive: true, force: true });
}
