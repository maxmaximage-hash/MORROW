import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:4187";

async function request(endpoint, options = {}) {
  const response = await fetch(`${baseUrl}/api/morrow/${endpoint}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${endpoint}: ${result.error || response.status}`);
  return result;
}

const initialResponse = await fetch(`${baseUrl}/api/morrow/library`);
assert.equal(initialResponse.ok, false, "First launch without a selected Library must fail closed");
const firstManager = await request("libraries");
assert(firstManager.root.includes("/tmp/"), "Unified Library verification must use an isolated temporary Host");
assert.equal(firstManager.active, "", "No local fallback Library may be silently created");

const created = await request("library-create", {
  method: "POST",
  body: JSON.stringify({ name: `统一库验收-${Date.now()}` }),
});

assert(created.directory.endsWith(".library"), "New Libraries must use the .library suffix");
assert.equal(created.revision, 0, "A new Library starts at revision 0");
const manifest = JSON.parse(await fs.readFile(path.join(created.directory, "manifest.json"), "utf8"));
assert.equal(manifest.schemaVersion, 5, "Structured Library must use schema version 5");
for (const relativePath of [
  "records/creation/moments",
  "records/creation/chats",
  "records/revisions",
  "assets/sha256",
  "derivatives/thumbnails",
  "exports/phone-screenshots",
  "exports/发布文件夹",
  "external-sources",
  "locks",
  "backups",
]) {
  const stat = await fs.stat(path.join(created.directory, relativePath));
  assert(stat.isDirectory(), `Missing structured Library directory: ${relativePath}`);
}

const state = structuredClone(created.state);
const firstSave = await request("library-save", {
  method: "POST",
  body: JSON.stringify({ sessionId: created.sessionId, expectedRevision: created.revision, state }),
});
assert.equal(firstSave.revision, 1, "A successful save must advance the Library revision");

const staleResponse = await fetch(`${baseUrl}/api/morrow/library-save`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sessionId: created.sessionId, expectedRevision: 0, state }),
});
assert.equal(staleResponse.status, 409, "A stale writer must be rejected instead of overwriting a newer revision");
const afterConflict = JSON.parse(await fs.readFile(path.join(created.directory, "manifest.json"), "utf8"));
assert.equal(afterConflict.revision, 1, "A rejected stale write must not change the Library revision");

const legacyDirectory = path.join(firstManager.root, `旧版兼容验收-${Date.now()}.morrow`);
await fs.mkdir(legacyDirectory, { recursive: true });
// A remembered path or an empty directory is not a usable Library. A failed
// open must leave the published settings and the original save session intact.
const settingsPath = path.join(firstManager.root, ".morrow-settings.json");
const before = await fs.readFile(settingsPath, "utf8");
const legacyRecord = path.join(legacyDirectory, "records", "library.json");
for (const invalid of [null, "{", '{"planner":{"posts":[]}}']) {
  if (invalid !== null) {
    await fs.mkdir(path.dirname(legacyRecord), { recursive: true });
    await fs.writeFile(legacyRecord, invalid);
  }
  const failed = await fetch(`${baseUrl}/api/morrow/library-open`, {
    method: "POST", body: JSON.stringify({ directory: legacyDirectory }),
  });
  assert.equal(failed.ok, false, "missing or broken records must not activate a blank Library");
  assert.equal(await fs.readFile(settingsPath, "utf8"), before);
  assert.equal((await request("library")).sessionId, created.sessionId);
  assert.equal(await fs.stat(path.join(legacyDirectory, "manifest.json")).catch(() => null), null);
}
await fs.writeFile(legacyRecord, JSON.stringify(state));
const legacyOpened = await request("library-open", {
  method: "POST",
  body: JSON.stringify({ directory: legacyDirectory }),
});
assert.equal(legacyOpened.directory, legacyDirectory, "An existing .morrow Library must remain openable during the .library transition");
assert.deepEqual(legacyOpened.state, state, "A valid legacy record must reopen unchanged");
const legacySocialResponse = await fetch(`${baseUrl}/api/morrow/creation/social-library`);
assert.equal(legacySocialResponse.ok, true, "Creation and people-library APIs must remain available for an active legacy .morrow Library");
await request("library-open", {
  method: "POST",
  body: JSON.stringify({ directory: created.directory }),
});

console.log("Unified Library layout verification passed");
