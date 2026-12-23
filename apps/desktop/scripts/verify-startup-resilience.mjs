import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electron = path.join(root, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
const mainSource = await fs.readFile(path.join(root, "electron", "main.cjs"), "utf8");
const peopleSource = await fs.readFile(path.join(root, "src", "modules", "creation-studio", "runtime", "App.jsx"), "utf8");
const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));

assert.doesNotMatch(mainSource, /await Promise\.all\(\[warmMorrowHost\(\), warmCreationHost\(\)\]\)/);
assert.match(mainSource, /startup-failure\.json/);
// macOS must route a normal second launch to the existing app before a second
// AppKit registration is attempted. Electron then provides the in-process
// fallback for command-line / direct-executable launches.
assert.equal(packageJson.build?.mac?.extendInfo?.LSMultipleInstancesProhibited, true);
const singleInstanceLockIndex = mainSource.indexOf("app.requestSingleInstanceLock()");
const readyIndex = mainSource.indexOf("app.whenReady()");
assert.ok(singleInstanceLockIndex >= 0 && singleInstanceLockIndex < readyIndex, "单实例锁必须在 AppKit 就绪前申请");
assert.match(mainSource, /app\.on\("second-instance", \(\) => \{[\s\S]*?mainWindow\.focus\(\);[\s\S]*?\}\);/);
assert.match(peopleSource, /initialPeople: DEMO_PEOPLE,\s+loadOnMount: false,/);

async function runOnce(index) {
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-startup-resilience-"));
  const dataRoot = path.join(sandbox, "data");
  const userDataRoot = path.join(sandbox, "user-data");
  const readyFile = path.join(sandbox, "ready.json");
  await fs.mkdir(dataRoot, { recursive: true });
  // Deliberately unreachable Library: the desktop shell must still start.
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({
    activeLibrary: path.join(sandbox, "unavailable", "示例甲.library"),
    activeLibraryId: "test-library",
  }), "utf8");
  const child = spawn(electron, ["."], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      MORROW_DATA_ROOT: dataRoot,
      MORROW_USER_DATA_ROOT: userDataRoot,
      MORROW_LICENSE_STATE_ROOT: path.join(sandbox, "license-state"),
      MORROW_LICENSE_ADMIN_ROOT: path.join(sandbox, "no-admin"),
      MORROW_HOST_PORT: "0",
      MORROW_HEADLESS_STARTUP_TEST: "1",
      MORROW_READY_FILE: readyFile,
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    let ready = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      ready = await fs.readFile(readyFile, "utf8").then(JSON.parse).catch(() => null);
      if (ready?.url) break;
      await new Promise((resolve) => setTimeout(resolve, 125));
    }
    assert.ok(ready?.url, `第 ${index} 次未在 10 秒内就绪：${output}`);
    assert.equal(ready.hidden, true, `第 ${index} 次隔离启动的窗口必须保持隐藏且不抢焦点`);
    const home = await fetch(ready.url).then((response) => response.text());
    assert.match(home, /<div id="root"><\/div>/);
    assert.equal(child.exitCode, null, `第 ${index} 次启动后异常退出：${output}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      const terminate = setTimeout(() => child.kill("SIGKILL"), 3000);
      await stopped;
      clearTimeout(terminate);
    }
    await fs.rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

for (let index = 1; index <= 10; index += 1) await runOnce(index);
console.log("启动韧性验证通过：隔离不可用 Library 下连续 10 次桌面冷启动均可用，窗口均隐藏且未获取焦点。");
