import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = await fs.mkdtemp(path.join(root, "../../data/.media-context-test-"));
process.env.MORROW_DATA_ROOT = fixture;
const require = createRequire(import.meta.url);
const { registerMediaContextMenu } = require("../electron/media-context-menu.cjs");
const { resolveMorrowMediaFile } = await import("../src/host/morrow-host.mjs");
const { openCreationProjectFile } = await import("../src/modules/creation-studio/host/creation-host.mjs");

async function writeFixture(relative, value = "image-fixture") {
  const target = path.join(fixture, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, value);
  return target;
}

async function snapshot(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result = {};
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    result[entry.name] = entry.isDirectory()
      ? await snapshot(target)
      : entry.isSymbolicLink() ? await fs.readlink(target) : (await fs.readFile(target)).toString("base64");
  }
  return result;
}

function menuHarness({ resolveMediaFile = async () => "/MORROW/原图.jpg", requireValidLicense = async () => ({ valid: true }), popupError } = {}) {
  const window = new EventEmitter();
  window.destroyed = false;
  window.isDestroyed = () => window.destroyed;
  window.webContents = { mainFrame: {} };
  const calls = { revealed: [], errors: [], menus: [] };
  let handler;
  registerMediaContextMenu({
    ipcMain: { removeHandler() {}, handle(channel, callback) { assert.equal(channel, "morrow:show-media-context-menu"); handler = callback; } },
    Menu: { buildFromTemplate(template) {
      const menu = { template, popup(options) { if (popupError) throw popupError; this.options = options; } };
      calls.menus.push(menu);
      return menu;
    } },
    shell: { showItemInFolder(filePath) { calls.revealed.push(filePath); } },
    dialog: { showErrorBox(title, message) { calls.errors.push({ title, message }); } },
    getMainWindow: () => window,
    resolveMediaFile,
    requireValidLicense,
  });
  return { calls, window, invoke: (source = "/api/morrow/media/image.jpg", event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }) => handler(event, source) };
}

async function waitForMenu(harness) {
  await new Promise((resolve) => setImmediate(resolve));
  const menu = harness.calls.menus.at(-1);
  assert.ok(menu?.options, "native menu should open");
  assert.deepEqual(menu.template.map((item) => item.label), ["在访达中显示"]);
  return menu;
}

try {
  const hash = "a".repeat(64);
  const library = path.join(fixture, "MORROW.library");
  await writeFixture("MORROW.library/manifest.json", JSON.stringify({ libraryId: "media-test-library", application: "MORROW", format: "morrow-library" }));
  await writeFixture(".morrow-settings.json", JSON.stringify({ activeLibrary: library, activeLibraryId: "media-test-library" }));
  const master = await writeFixture(`MORROW.library/assets/sha256/aa/${hash}.jpg`);
  await writeFixture(`MORROW.library/derivatives/thumbnails/aa/${hash}.webp`, "thumbnail-fixture");
  const local = await writeFixture("本地 原图/网球 01.png");
  const unsupported = await writeFixture("本地 原图/说明.txt");
  const project = { projectId: "fixture-project", assetSchemaVersion: 1, posts: [{ id: "fixture-post", images: [{ id: "fixture-image", hash, assetId: `sha256:${hash}` }] }] };
  const projectFile = await writeFixture("MORROW.library/records/creation/moments/项目.json", JSON.stringify(project));
  const loaded = await openCreationProjectFile(projectFile);
  const creationImage = loaded.posts[0].images[0];
  await fs.symlink(local, path.join(library, "assets/sha256/linked.jpg"));
  const before = await snapshot(fixture);

  for (const source of [
    `/api/morrow/media/${hash}.jpg`,
    `/api/morrow/thumbnail/${hash}.jpg?cache=1`,
    `http://127.0.0.1:4178/api/morrow/media/${hash}.jpg`,
    `http://localhost:4178/api/morrow/thumbnail/${hash}.jpg`,
    `morrow-library://sha256/${hash}`,
    creationImage.src,
    creationImage.thumbSrc,
  ]) assert.equal(await resolveMorrowMediaFile(source), master, source);
  assert.equal(await resolveMorrowMediaFile(local), local);
  assert.equal(await resolveMorrowMediaFile(pathToFileURL(local).href), local);
  for (const source of [
    "", null, "data:image/png;base64,AA==", "blob:http://127.0.0.1/fixture",
    `https://example.com/api/morrow/media/${hash}.jpg`,
    `http://example.com/api/morrow/media/${hash}.jpg`,
    "/api/morrow/media/%2e%2e%2fsecret.jpg", "/api/morrow/media/%00.jpg", "/api/morrow/media/%ZZ.jpg",
    "/api/morrow/media/missing.jpg", "/api/morrow/media/linked.jpg", unsupported, path.dirname(local),
    `/api/morrow/creation/library-assets/${"b".repeat(32)}/master/${hash}`,
  ]) await assert.rejects(() => resolveMorrowMediaFile(source));
  assert.deepEqual(await snapshot(fixture), before, "resolving media must not write or generate files");

  const otherLibrary = path.join(fixture, "Other.library");
  await writeFixture("Other.library/manifest.json", JSON.stringify({ libraryId: "other-media-test-library", application: "MORROW", format: "morrow-library" }));
  await writeFixture(`Other.library/assets/sha256/aa/${hash}.jpg`);
  const otherProjectFile = await writeFixture("Other.library/records/creation/moments/项目.json", JSON.stringify(project));
  await writeFixture(".morrow-settings.json", JSON.stringify({ activeLibrary: otherLibrary, activeLibraryId: "other-media-test-library" }));
  const otherProject = await openCreationProjectFile(otherProjectFile);
  await assert.rejects(() => resolveMorrowMediaFile(creationImage.src), /会话已失效/, "a session from another Library must be rejected even for an identical hash");
  assert.equal(await resolveMorrowMediaFile(otherProject.posts[0].images[0].thumbSrc), path.join(otherLibrary, "assets/sha256/aa", `${hash}.jpg`));

  const legacy = path.join(fixture, "Legacy.morrow");
  const legacyImage = await writeFixture("Legacy.morrow/originals/old.png");
  await writeFixture("Legacy.morrow/records/library.json", "{}");
  await writeFixture(".morrow-settings.json", JSON.stringify({ activeLibrary: legacy }));
  assert.equal(await resolveMorrowMediaFile("/api/morrow/thumbnail/old.png"), legacyImage);

  let harness = menuHarness();
  await assert.rejects(() => harness.invoke("image", { sender: {}, senderFrame: {} }), /来源无效/);
  await assert.rejects(() => harness.invoke("image", { sender: harness.window.webContents, senderFrame: {} }), /来源无效/);
  assert.equal(harness.calls.menus.length, 0);

  let licenseChecks = 0;
  harness = menuHarness({ requireValidLicense: async () => { licenseChecks += 1; return { valid: true }; } });
  let pending = harness.invoke();
  let menu = await waitForMenu(harness);
  menu.template[0].click();
  menu.options.callback();
  assert.deepEqual(await pending, { revealed: true, filePath: "/MORROW/原图.jpg" });
  assert.equal(licenseChecks, 2, "license is checked when opening and choosing the action");
  assert.deepEqual(harness.calls.revealed, ["/MORROW/原图.jpg"]);
  assert.equal(harness.window.listenerCount("closed"), 0);

  harness = menuHarness({ resolveMediaFile: async () => { throw new Error("图片原文件不存在"); } });
  pending = harness.invoke();
  menu = await waitForMenu(harness);
  menu.options.callback();
  assert.deepEqual(await pending, { canceled: true });
  assert.equal(harness.calls.errors.length, 0);
  assert.equal(harness.calls.revealed.length, 0);

  pending = harness.invoke();
  menu = await waitForMenu(harness);
  menu.template[0].click();
  assert.deepEqual(await pending, { error: "图片原文件不存在" });
  assert.equal(harness.calls.errors[0].title, "无法在访达中显示");
  assert.equal(harness.calls.revealed.length, 0);
  assert.equal(harness.window.listenerCount("closed"), 0);

  const invalidLicense = Object.assign(new Error("授权已失效"), { code: "MORROW_LICENSE_INVALID", license: { valid: false } });
  harness = menuHarness({ requireValidLicense: async () => { throw invalidLicense; } });
  assert.equal((await harness.invoke()).__morrowLicenseError, true);
  assert.equal(harness.calls.menus.length, 0);

  licenseChecks = 0;
  harness = menuHarness({ requireValidLicense: async () => { if (++licenseChecks === 2) throw invalidLicense; return { valid: true }; } });
  pending = harness.invoke();
  menu = await waitForMenu(harness);
  menu.template[0].click();
  assert.equal((await pending).__morrowLicenseError, true);
  assert.equal(harness.calls.revealed.length, 0);
  assert.equal(harness.calls.errors.length, 0);

  harness = menuHarness();
  pending = harness.invoke();
  await waitForMenu(harness);
  harness.window.destroyed = true;
  harness.window.emit("closed");
  assert.deepEqual(await pending, { canceled: true });
  assert.equal(harness.window.listenerCount("closed"), 0);

  harness = menuHarness({ popupError: new Error("popup failed") });
  assert.deepEqual(await harness.invoke(), { error: "popup failed" });
  assert.equal(harness.calls.errors.length, 1);
  assert.equal(harness.window.listenerCount("closed"), 0);

  console.log("Media resolver and native context-menu regression passed, including read-only resolution, original/thumbnail mapping, URL rejection, sender/frame authorization, selection, dismissal and errors.");
} finally {
  await fs.rm(fixture, { recursive: true, force: true });
}
