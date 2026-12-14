import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-legacy-project-"));
const dataRoot = path.join(sandbox, "data");
const library = path.join(sandbox, "示例甲验证.library");
const projectDirectory = path.join(library, "records", "creation", "moments", "示例甲");
const projectPath = path.join(projectDirectory, "示例甲-朋友圈搭建方案.json");
const require = createRequire(import.meta.url);
const watermarkRuntimeRequire = createRequire(require.resolve("@gravity/watermark-editor"));
const sharp = watermarkRuntimeRequire("sharp");
const validJpeg = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#7289ab" } }).jpeg().toBuffer();
const image = `data:image/jpeg;base64,${Buffer.concat([validJpeg, Buffer.alloc(13 * 1024 * 1024)]).toString("base64")}`;
const thumbnail = `data:image/jpeg;base64,${validJpeg.toString("base64")}`;
const fixture = {
  schemaVersion: 8,
  projectId: "legacy-example-fixture",
  projectName: "示例甲",
  profile: { nickname: "示例甲", avatar: image, avatarOriginal: image, cover: "", coverOriginal: "", signature: "初始签名" },
  posts: Array.from({ length: 12 }, (_, postIndex) => ({
    id: `post-${postIndex + 1}`,
    text: `内容 ${postIndex + 1}`,
    datetime: `2026-08-${String(10 - Math.min(postIndex, 9)).padStart(2, "0")}T12:00`,
    images: Array.from({ length: (postIndex % 3) + 1 }, (_, imageIndex) => ({
      id: `image-${postIndex + 1}-${imageIndex + 1}`,
      src: postIndex === 0 && imageIndex === 0 ? image : thumbnail,
      thumbSrc: postIndex === 3 && imageIndex === 0 ? "" : thumbnail,
      thumbVersion: 2,
    })),
  })),
};

function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function request(middleware, endpoint, { method = "GET", body } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const requestValue = Readable.from(payload ? [Buffer.from(payload)] : []);
  requestValue.method = method;
  requestValue.url = `/api/morrow/creation/${endpoint}`;
  requestValue.headers = {};
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    const responseValue = {
      statusCode: 200,
      setHeader() {},
      end(chunk = "") {
        const result = JSON.parse(String(chunk || "{}"));
        if (this.statusCode >= 400) {
          finish(reject, new Error(`${endpoint}: ${result.error || this.statusCode}`));
          return;
        }
        finish(resolve, result);
      },
    };
    Promise.resolve(middleware(requestValue, responseValue, () => {
      finish(reject, new Error(`${endpoint}: handler did not match`));
    })).catch((error) => finish(reject, error));
  });
}

async function requestAsset(middleware, assetPath) {
  const requestValue = Readable.from([]);
  requestValue.method = "GET";
  requestValue.url = assetPath;
  requestValue.headers = {};
  return new Promise((resolve, reject) => {
    const headers = {};
    const responseValue = {
      statusCode: 200,
      setHeader(name, value) { headers[String(name).toLowerCase()] = String(value); },
      end(chunk = "") { resolve({ statusCode: this.statusCode, headers, body: Buffer.from(chunk) }); },
    };
    Promise.resolve(middleware(requestValue, responseValue, () => reject(new Error("asset handler did not match")))).catch(reject);
  });
}

try {
  await fs.mkdir(projectDirectory, { recursive: true });
  await fs.writeFile(path.join(library, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }), "utf8");
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: library }), "utf8");
  await fs.writeFile(projectPath, JSON.stringify(fixture), "utf8");
  const originalHash = digest(await fs.readFile(projectPath));

  process.env.MORROW_DATA_ROOT = dataRoot;
  process.env.MORROW_LEGACY_SHADOW_ROOT = path.join(sandbox, "shadow-cache");
  const { createCreationApiMiddleware } = await import(`../src/modules/creation-studio/host/creation-host.mjs?legacy-shadow-test=${Date.now()}`);
  const middleware = createCreationApiMiddleware();
  {
    const projects = await request(middleware, "projects");
    assert.deepEqual(projects, [{
      projectId: fixture.projectId,
      projectName: "示例甲",
      nickname: "示例甲",
      postCount: 12,
      updatedAt: "",
      categoryId: "",
      categoryName: "",
      pinned: false,
      needsShadowCache: true,
      shadowCacheReady: false,
      filePath: projectPath,
    }], "The project list must use the child-process summary and surface the one-time shadow-cache state for an oversized legacy file");

    const opened = await request(middleware, "open-project", {
      method: "POST",
      body: { projectId: fixture.projectId, filePath: projectPath },
    });
    assert.equal(opened.__morrowReadOnlySource?.kind, "legacy-inline-assets");
    assert.equal(opened.posts.length, 12, "mixed-field fixture must retain all posts");
    assert.equal(opened.posts[3].images[0].thumbSrc, "", "missing legacy thumbnails must not erase their source image");
    assert.match(opened.posts[0].images[0].src, /^\/api\/morrow\/creation\/legacy-project-assets\//);
    assert.match(opened.posts[0].images[0].thumbSrc, /^\/api\/morrow\/creation\/legacy-project-assets\//);
    const thumbnailResponse = await requestAsset(middleware, opened.posts[0].images[0].thumbSrc);
    assert.equal(thumbnailResponse.statusCode, 200);
    assert.equal(thumbnailResponse.headers["content-type"], "image/jpeg", "legacy thumbnails must be served with an image MIME type");
    assert.equal(thumbnailResponse.body.length, validJpeg.length);
    const missingResponse = await requestAsset(middleware, "/api/morrow/creation/legacy-project-assets/00000000000000000000000000000000/missing.jpg");
    assert.equal(missingResponse.statusCode, 404, "invalid sessions must not expose a file path");
    assert.equal(digest(await fs.readFile(projectPath)), originalHash, "Opening must not rewrite the original project");

    const reopenedFromShadow = await request(middleware, "open-project", {
      method: "POST",
      body: { projectId: fixture.projectId, filePath: projectPath },
    });
    assert.equal(reopenedFromShadow.__morrowReadOnlySource?.cacheHit, true, "a second open must reuse the light shadow index instead of parsing the legacy blob again");

    const restartedHost = await import(`../src/modules/creation-studio/host/creation-host.mjs?legacy-shadow-restart=${Date.now()}`);
    const restartedMiddleware = restartedHost.createCreationApiMiddleware();
    const reopenedAfterRestart = await request(restartedMiddleware, "open-project", {
      method: "POST",
      body: { projectId: fixture.projectId, filePath: projectPath },
    });
    assert.equal(reopenedAfterRestart.__morrowReadOnlySource?.cacheHit, true, "a fresh host session must restore the persisted shadow index without reparsing the legacy blob");
    const restartedThumbnail = await requestAsset(restartedMiddleware, reopenedAfterRestart.posts[0].images[0].thumbSrc);
    assert.equal(restartedThumbnail.statusCode, 200, "a fresh host session must rebuild the asset route for persisted thumbnails");
    assert.equal(restartedThumbnail.body.length, validJpeg.length);

    const previewSource = await fs.readFile(path.join(root, "src", "modules", "shared", "moments-preview", "index.jsx"), "utf8");
    assert.doesNotMatch(previewSource, /new IntersectionObserver/, "timeline thumbnails must not depend on an observer inside the transformed phone scroller");
    assert.match(previewSource, /const preferredSource = src \|\| fallbackSrc/, "missing thumbnails must request the original fallback instead of rendering an empty tile");
    assert.match(previewSource, /data-morrow-image-state=\{failed \? "failed" : loaded \? "loaded"/, "visual acceptance needs an observable loaded/failed image state");

    opened.profile.signature = "已修改";
    const saved = await request(middleware, "save-project", {
      method: "POST",
      body: { project: { ...opened, __morrowLegacyUpgrade: opened.__morrowReadOnlySource }, filePath: projectPath, expectedHash: opened.__morrowSaveGuard.expectedHash },
    });
    assert.equal(saved.legacyProjectUpgraded, true);
    assert.ok(saved.backupPath, "The old inline project needs a recoverable backup");
    assert.equal(await fs.stat(saved.backupPath).then((stat) => stat.size > 16 * 1024 * 1024), true);
    assert.equal(digest(await fs.readFile(saved.backupPath)), originalHash, "The backup must preserve the original inline project exactly");
    assert.equal(await fs.stat(projectPath).then((stat) => stat.size < 100_000), true, "The upgraded index must not keep inline image payloads");
    assert.equal((await fs.readdir(projectDirectory)).some((name) => name.includes(".next-")), false, "Atomic save must not leave a partial JSON file behind");

    const reopened = await request(middleware, "open-project", {
      method: "POST",
      body: { projectId: fixture.projectId, filePath: projectPath },
    });
    assert.equal(reopened.__morrowReadOnlySource, undefined);
    assert.match(reopened.posts[0].images[0].src, /^\/api\/morrow\/creation\/library-assets\//);
    const reopenedAsset = await requestAsset(middleware, reopened.posts[0].images[0].src);
    assert.equal(reopenedAsset.statusCode, 200, "canonical Library assets must resolve in a fresh project session");
    assert.equal(reopenedAsset.headers["content-type"], "image/jpeg");
    assert.equal(reopened.profile.signature, "已修改");
  }
  console.log("大项目影子索引缓存、12 条混合图片、受控素材路由与可恢复升级保存验证通过。");
} finally {
  await fs.rm(sandbox, { recursive: true, force: true });
}
