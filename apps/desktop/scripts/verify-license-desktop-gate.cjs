const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const bridgeSource = fs.readFileSync(path.join(__dirname, "../electron/creation-desktop.cjs"), "utf8");
const preloadSource = fs.readFileSync(path.join(__dirname, "../electron/preload.cjs"), "utf8");
const operations = [...preloadSource.matchAll(/invokeCreation\("([^\"]+)"/g)].map((match) => match[1]);

function bridgeFixture(requireValidLicense) {
  let handler;
  const calls = [];
  const webContents = { mainFrame: {} };
  const mainWindow = { webContents, isDestroyed: () => false };
  const mockedFs = {
    mkdir: async (...args) => calls.push(["mkdir", ...args]),
    writeFile: async (...args) => calls.push(["writeFile", ...args]),
    open: async (...args) => {
      calls.push(["open", ...args]);
      return { writeFile: async (buffer) => calls.push(["write", buffer.length]), close: async () => {} };
    },
  };
  const electron = {
    app: { getPath: () => "/mock-downloads" },
    BrowserWindow: { getFocusedWindow: () => { throw new Error("Unexpected focused window fallback"); } },
    ipcMain: { removeHandler() {}, handle: (_name, callback) => { handler = callback; } },
    dialog: { showSaveDialog: async () => { calls.push(["dialog"]); return { canceled: false, filePath: "/mock/project.json" }; } },
    nativeImage: {}, shell: {},
  };
  const context = { module: { exports: {} }, Buffer, URL, console, require: (name) => {
    if (name === "electron") return electron;
    if (name === "node:fs/promises") return mockedFs;
    if (name === "node:http") return { request: () => { calls.push(["http"]); throw new Error("Unexpected HTTP request"); } };
    return require(name);
  } };
  vm.runInNewContext(bridgeSource, context, { filename: "creation-desktop.cjs" });
  context.module.exports.registerCreationDesktopBridge({
    baseUrl: "http://127.0.0.1:1/", getMainWindow: () => mainWindow, requireValidLicense,
    creationHost: {
      getCreationHostPaths: async () => { calls.push(["paths"]); return { projectLibraryDirectory: "/mock" }; },
      abortCreationDelivery: async (sessionId) => { calls.push(["abortDelivery", sessionId]); return { canceled: true }; },
      inspectCreationOriginals: async (payload) => { calls.push(["inspectOriginals", payload]); return { results: payload.images.map(({ key }) => ({ key, status: "linked" })) }; },
    },
  });
  return { calls, invoke: (operation, payload, event = { sender: webContents, senderFrame: webContents.mainFrame }) => handler(event, operation, payload) };
}

async function main() {
  for (const reason of ["missing", "expired", "revoked", "clock_rollback"]) {
    const fixture = bridgeFixture(async () => ({ valid: false, reason, message: reason }));
    for (const operation of operations) {
      if (operation === "deliveryAbort") continue;
      const result = await fixture.invoke(operation, {});
      assert.equal(result.__morrowLicenseError, true, `${operation}: invalid license must be serialized`);
      assert.equal(result.license.reason, reason);
    }
    assert.equal(fixture.calls.length, 0, "Invalid license must be rejected before filesystem, dialogs, HTTP or capture");
    assert.equal((await fixture.invoke("deliveryAbort", { sessionId: "owned-stage" })).canceled, true, "Expiry must still allow cleanup of an existing delivery, never new exports");
    assert.deepEqual(fixture.calls, [["abortDelivery", "owned-stage"]]);
    await assert.rejects(fixture.invoke("deliveryAbort", {}, { sender: {}, senderFrame: {} }), /请求来源无效/, "Cleanup still requires the trusted renderer");
  }
  const unconfigured = bridgeFixture(undefined);
  assert.equal((await unconfigured.invoke("capturePreviewPixels", {})).license.reason, "service", "Missing checker must fail closed");
  assert.equal(unconfigured.calls.length, 0);

  let checks = 0;
  const valid = bridgeFixture(async () => { checks += 1; return { valid: true, reason: "active" }; });
  const output = await valid.invoke("saveSimulatorExport", { dataUrl: "data:image/png;base64,YQ==", name: "license-test.png" });
  assert.equal(output.filePath, "/mock-downloads/license-test.png");
  assert.equal(checks, 3, "Native export must recheck before creating and opening its output");
  assert.equal(valid.calls.filter(([name]) => name === "write").length, 1);
  const checksBeforeWrongSender = checks;
  await assert.rejects(valid.invoke("saveSimulatorExport", {}, { sender: {}, senderFrame: {} }), /请求来源无效/);
  assert.equal(checks, checksBeforeWrongSender, "Foreign renderer must fail before authorization and effects");
  const inspectCallsBefore = valid.calls.length;
  const inspected = await valid.invoke("inspectOriginals", { images: [{ key: "p1/image1", image: { hash: "fixture" } }] });
  assert.equal(inspected.results[0].key, "p1/image1");
  assert.equal(inspected.results[0].status, "linked");
  assert.equal(valid.calls.length, inspectCallsBefore + 1, "Inspection calls only the read-only Host, never filesystem writes or dialogs");
  assert.equal(valid.calls.at(-1)[0], "inspectOriginals");
  await assert.rejects(valid.invoke("inspectOriginals", {}, { sender: {}, senderFrame: {} }), /请求来源无效/);
  assert.equal(valid.calls.length, inspectCallsBefore + 1);

  let dialogChecks = 0;
  const expiredWhileChoosing = bridgeFixture(async () => ({ valid: ++dialogChecks === 1, reason: "expired" }));
  assert.equal((await expiredWhileChoosing.invoke("saveProject", { project: {}, name: "test.json" })).__morrowLicenseError, true);
  assert(expiredWhileChoosing.calls.some(([name]) => name === "dialog"));
  assert(!expiredWhileChoosing.calls.some(([name]) => name === "writeFile"), "Expiry while a dialog is open must block its final write");

  let exportChecks = 0;
  const expiredBeforeOutput = bridgeFixture(async () => ({ valid: ++exportChecks < 3, reason: "expired" }));
  assert.equal((await expiredBeforeOutput.invoke("saveSimulatorExport", { dataUrl: "data:image/png;base64,YQ==", name: "test.png" })).__morrowLicenseError, true);
  assert(!expiredBeforeOutput.calls.some(([name]) => name === "open" || name === "write"), "Expiry before output creation must not leave a file");

  const exposed = {};
  const events = [];
  let ipcResult = { __morrowLicenseError: true, error: "expired", license: { valid: false, reason: "expired" } };
  let monotonicNow = 25;
  vm.runInNewContext(preloadSource, {
    process: { platform: "darwin" },
    performance: { timeOrigin: 1_700_000_000_000, now: () => monotonicNow },
    window: { dispatchEvent: (event) => events.push(event) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    require: () => ({ contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } }, ipcRenderer: { invoke: async () => { monotonicNow = 125; return ipcResult; } } }),
  });
  await assert.rejects(exposed.desktop.capturePreviewPixels({}), (error) => error.code === "MORROW_LICENSE_INVALID" && error.status === 423 && error.license.reason === "expired");
  assert.equal(events[0].type, "morrow:license-invalid");
  assert.equal(events[0].detail.license.reason, "expired");
  assert.equal(events[0].detail.requestStartedAt, 1_700_000_000_025, "IPC denial must carry monotonic request start time, not late response time");
  ipcResult = { filePath: "/mock/success.jpg" };
  assert.equal((await exposed.desktop.saveSimulatorExport("", "")).filePath, "/mock/success.jpg");
  ipcResult = { results: [{ key: "p1/image1", status: "missing", message: "原图缺失" }] };
  assert.equal((await exposed.desktop.inspectOriginals({ images: [] })).results[0].status, "missing");
  console.log(`Desktop license gate passed: ${operations.length} operations, invalid states before effects, trusted sender, mid-operation expiry and preload event propagation`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
