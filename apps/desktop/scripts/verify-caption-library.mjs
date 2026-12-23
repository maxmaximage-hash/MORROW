import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createIsolatedLicenseService } from "./lib/isolated-license.mjs";
import { captionSortStorageKey, captionUsageCount, readCaptionSortPreference, sortCaptions, writeCaptionSortPreference } from "../src/modules/shared/caption-library/sort.mjs";

function verifyCaptionSorting() {
  const entries = Object.freeze([
    Object.freeze({ id: "unused", createdAt: "2026-01-01T00:00:00Z" }),
    Object.freeze({ id: "popular-first", usageCount: 8, lastUsedAt: "2026-11-20T00:00:00Z", createdAt: "2026-01-02T00:00:00Z" }),
    Object.freeze({ id: "popular-second", usageCount: 8, lastUsedAt: "2026-11-18T00:00:00Z", createdAt: "2026-01-02T00:00:00Z" }),
    Object.freeze({ id: "recent", usageCount: 1, lastUsedAt: "2026-11-25T00:00:00Z", createdAt: "2026-02-01T00:00:00Z" }),
  ]);
  const ids = (items) => items.map((item) => item.id);
  assert.deepEqual(ids(sortCaptions(entries)), ["popular-first", "popular-second", "recent", "unused"]);
  assert.deepEqual(ids(sortCaptions(entries, "recently-used")), ["recent", "popular-first", "popular-second", "unused"]);
  assert.deepEqual(ids(sortCaptions(entries, "newest")), ["recent", "popular-first", "popular-second", "unused"], "equal dates retain the Library's source order");
  assert.deepEqual(ids(sortCaptions(entries, "original")), ids(entries));
  assert.notEqual(sortCaptions(entries, "original"), entries, "default-order view must not expose the mutable source array");
  assert.deepEqual(ids(sortCaptions(entries, "unsupported")), ids(sortCaptions(entries)), "unknown preferences fall back to most-used");
  const filtered = entries.filter((entry) => ["unused", "popular-second"].includes(entry.id));
  assert.deepEqual(ids(sortCaptions(filtered)), ["popular-second", "unused"]);
  assert.deepEqual(ids(filtered), ["unused", "popular-second"], "sorting a search/category subset must not mutate that subset");
  for (const usageCount of [undefined, null, -1, 1.2, "8", Infinity, NaN]) assert.equal(captionUsageCount({ usageCount }), 0);
  assert.equal(captionUsageCount({ usageCount: 0 }), 0);
  assert.equal(captionUsageCount({ usageCount: 23 }), 23);
  assert.deepEqual(ids(sortCaptions([{ id: "bad", lastUsedAt: "bad-date" }, { id: "missing" }], "recently-used")), ["bad", "missing"]);

  const preferences = new Map();
  const storage = { getItem: (key) => preferences.get(key) ?? null, setItem: (key, value) => preferences.set(key, value) };
  writeCaptionSortPreference("library-a", "category-one", "recently-used", storage);
  writeCaptionSortPreference("library-a", "category-two", "newest", storage);
  assert.equal(readCaptionSortPreference("library-a", "category-one", storage), "recently-used");
  assert.equal(readCaptionSortPreference("library-a", "category-two", storage), "newest");
  assert.equal(readCaptionSortPreference("library-b", "category-one", storage), "most-used", "another Library must not inherit a view preference");
  assert.equal(readCaptionSortPreference("library-a", "all", storage), "most-used", "category preference must not change the all-items view");
  assert.notEqual(captionSortStorageKey("a:b", "c"), captionSortStorageKey("a", "b:c"));
  assert.notEqual(captionSortStorageKey("library-a", "all"), captionSortStorageKey("library-a", "unclassified"));
  writeCaptionSortPreference("library-a", "category-one", "unknown", storage);
  assert.equal(readCaptionSortPreference("library-a", "category-one", storage), "most-used");
  const brokenStorage = { getItem() { throw new Error("storage unavailable"); }, setItem() { throw new Error("storage unavailable"); } };
  assert.equal(readCaptionSortPreference("library-a", "all", brokenStorage), "most-used");
  assert.doesNotThrow(() => writeCaptionSortPreference("library-a", "all", "newest", brokenStorage));
}

verifyCaptionSorting();
if (process.argv.includes("--sort-only")) {
  console.log("Caption sorting regression passed: stable ties, all modes, immutable subsets, legacy stats, per-Library/category preferences and unavailable storage.");
  process.exit(0);
}

const qaRoot = fileURLToPath(new URL("../../../data/qa/", import.meta.url));
await fs.mkdir(qaRoot, { recursive: true });
const sandbox = await fs.mkdtemp(path.join(qaRoot, "caption-host-"));
const previousRoot = process.env.MORROW_DATA_ROOT;
const dataRoot = path.join(sandbox, "data");
const library = path.join(dataRoot, "first.library");
const otherLibrary = path.join(dataRoot, "second.library");
const projects = path.join(library, "records", "creation", "moments");
const sidecar = path.join(library, ".morrow-caption-library.json");
process.env.MORROW_DATA_ROOT = dataRoot;
let server;
let creation;
let middleware;
const sourceSnapshots = new Map();

async function request(endpoint = "", { method = "GET", body, status = 200 } = {}) {
  const response = await fetch(`http://127.0.0.1:4187/api/morrow/creation/caption-library${endpoint}`, {
    method, headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120000),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
async function writeProject(name, texts, extra = {}, rootDirectory = projects) {
  const file = path.join(rootDirectory, name, `${name}.json`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const content = JSON.stringify({ projectId: name, projectName: name, profile: {}, posts: texts.map((text, index) => ({ id: `${name}-${index}`, text, images: [] })), ...extra });
  await fs.writeFile(file, content);
  sourceSnapshots.set(file, content);
  return file;
}
async function chooseLibrary(directory) {
  await fs.writeFile(path.join(dataRoot, ".morrow-settings.json"), JSON.stringify({ activeLibrary: directory }));
}
async function savePost(text, previous, status = 200) {
  const id = "auto-collection";
  const project = { projectId: id, projectName: id, profile: {}, posts: [{ id: "auto-post", text, images: [] }] };
  const response = await fetch("http://127.0.0.1:4187/api/morrow/creation/save-project", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project, filePath: previous?.filePath, expectedHash: previous?.saveGuard.expectedHash }),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
async function reloadHost() {
  const host = await import(`../src/modules/creation-studio/host/creation-host.mjs?caption-test=${Date.now()}-${Math.random()}`);
  creation = host.createCreationApiMiddleware();
}

try {
  for (const directory of [library, otherLibrary]) {
    await fs.mkdir(path.join(directory, "records", "creation", "moments"), { recursive: true });
    await fs.writeFile(path.join(directory, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }));
  }
  await chooseLibrary(library);
  await writeProject("甲", ["同一句", "多行\r\n第二行🎾", "  ", "𝑯𝒆𝒍𝒍𝒐 ✨", "同一句"], { draft: { text: "未保存的草稿不能导入" } });
  await writeProject("乙", [" 同一句 ", "多行\n第二行🎾", "Hello ✨"]);
  await writeProject("乙的重复副本", [" 同一句 ", "多行\n第二行🎾", "Hello ✨"], { projectId: "乙" });
  const broken = path.join(projects, "损坏.json");
  await fs.writeFile(broken, "{not json");
  await fs.writeFile(path.join(projects, "旧项目.legacy-inline-2026.json"), "invalid backup ignored");
  const licenseService = await createIsolatedLicenseService(path.join(sandbox, "license"));
  const { createMorrowApiMiddleware } = await import("../src/host/morrow-host.mjs");
  middleware = createMorrowApiMiddleware({ licenseService });
  await reloadHost();
  server = http.createServer((req, res) => {
    Promise.resolve(middleware(req, res, () => creation(req, res, () => {
      res.statusCode = 404; res.end("{}");
    }))).catch((error) => { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(4187, "127.0.0.1", resolve); });

  assert.match((await request("", { status: 500 })).error, /无法读取项目/);
  assert.equal(await fs.access(sidecar).then(() => true, () => false), false, "partial seed must never be marked complete");
  await fs.unlink(broken);
  const first = await request();
  assert.equal(first.entries.length, 4);
  assert.deepEqual(new Set(first.entries.map((entry) => entry.text)), new Set(["同一句", "多行\n第二行🎾", "𝑯𝒆𝒍𝒍𝒐 ✨", "Hello ✨"]));
  assert.ok(first.libraryId && first.initializedAt);
  assert.deepEqual(Object.fromEntries(first.entries.map((item) => [item.text, item.usageCount])), { "同一句": 3, "多行\n第二行🎾": 2, "𝑯𝒆𝒍𝒍𝒐 ✨": 1, "Hello ✨": 1 }, "count each saved occurrence, while duplicate project IDs count only once");
  assert.ok(first.entries.every((item) => item.lastUsedAt === ""), "historical use counts must not invent last-used timestamps");
  const seededStore = JSON.parse(await fs.readFile(sidecar, "utf8"));
  assert.equal(seededStore.usageHistory.projectCount, 2);
  assert.equal(seededStore.usageHistory.postCount, 8);
  assert.equal(seededStore.usageHistory.matchedOccurrences, 7);
  const duplicate = await request("", { method: "POST", body: { text: " 同一句 \n", libraryId: first.libraryId } });
  assert.equal(duplicate.duplicate, true);
  assert.equal((await request()).entries.length, 4);
  const entry = first.entries.find((item) => item.text === "同一句");
  await request(`/${entry.id}`, { method: "DELETE", body: { expectedUpdatedAt: entry.updatedAt, libraryId: first.libraryId } });
  await writeProject("丙", ["新增项目自动导入", " 新增项目自动导入 ", "同一句", ""]);
  await reloadHost();
  const beforeRecovery = await fs.readFile(sidecar, "utf8");
  await fs.writeFile(broken, "{invalid");
  const stillUsable = await request();
  assert.match(stillUsable.collectionError, /无法读取项目/);
  assert.equal(stillUsable.entries.length, 3);
  assert.equal(await fs.readFile(sidecar, "utf8"), beforeRecovery, "failed backfill must not rewrite an existing library");
  await fs.unlink(broken);
  const afterRestart = await request();
  assert.equal(afterRestart.initializedAt, first.initializedAt);
  assert.equal(afterRestart.entries.length, 4, "catch up missing captions from earlier clients when the Host restarts");
  assert.ok(!afterRestart.entries.some((item) => item.text === "同一句"));
  const recovered = afterRestart.entries.find((item) => item.text === "新增项目自动导入");
  assert.equal(recovered.usageCount, 2);
  assert.equal(recovered.categoryId, "");
  assert.deepEqual(JSON.parse(await fs.readFile(sidecar, "utf8")).usageHistory, seededStore.usageHistory);
  await request(`/${recovered.id}`, { method: "DELETE", body: { expectedUpdatedAt: recovered.updatedAt, libraryId: first.libraryId } });

  const oldStore = JSON.parse(await fs.readFile(sidecar, "utf8"));
  delete oldStore.categories;
  delete oldStore.usageEvents;
  delete oldStore.usageHistory;
  for (const item of oldStore.entries) {
    delete item.categoryId;
    delete item.usageCount;
    delete item.lastUsedAt;
  }
  const beforeHistoryUpgrade = JSON.stringify(oldStore);
  await fs.writeFile(sidecar, beforeHistoryUpgrade);
  await fs.writeFile(broken, "{cannot finish migration");
  assert.match((await request("", { status: 500 })).error, /无法读取项目/);
  assert.equal(await fs.readFile(sidecar, "utf8"), beforeHistoryUpgrade, "failed scan must not write any counts or completion marker");
  assert.deepEqual((await fs.readdir(library)).filter((name) => name.includes(".history-v1-")), [], "failed scan must not create a misleading recovery point");
  await fs.unlink(broken);
  const upgradedView = await request();
  assert.deepEqual(upgradedView.categories, []);
  assert.ok(upgradedView.entries.every((item) => item.categoryId === ""));
  assert.deepEqual(Object.fromEntries(upgradedView.entries.map((item) => [item.text, item.usageCount])), { "多行\n第二行🎾": 2, "𝑯𝒆𝒍𝒍𝒐 ✨": 1, "Hello ✨": 1 });
  const historyUpgradedStore = JSON.parse(await fs.readFile(sidecar, "utf8"));
  assert.equal(await fs.readFile(path.join(library, historyUpgradedStore.usageHistory.backupFile), "utf8"), beforeHistoryUpgrade, "recovery backup preserves exact original bytes");
  assert.equal(historyUpgradedStore.usageHistory.matchedOccurrences, 4);
  assert.equal(upgradedView.initializedAt, first.initializedAt);
  assert.equal(upgradedView.entries.length, 3, "old stores must not re-import deleted captions when categories become available");

  const added = await request("", { method: "POST", body: { text: "外部新增\n保留表情✨", libraryId: first.libraryId } });
  const edited = await request(`/${added.entry.id}`, { method: "PATCH", body: { text: "修改后\n𝑯𝒆𝒍𝒍𝒐 🎾", expectedUpdatedAt: added.entry.updatedAt, libraryId: first.libraryId } });
  assert.equal(edited.entry.text, "修改后\n𝑯𝒆𝒍𝒍𝒐 🎾");
  assert.notEqual(edited.entry.updatedAt, added.entry.updatedAt);
  for (const method of ["PATCH", "DELETE"]) await request(`/${added.entry.id}`, { method, body: { text: "过期编辑", expectedUpdatedAt: added.entry.updatedAt }, status: 409 });
  await request(`/${added.entry.id}`, { method: "PATCH", body: { text: "Hello ✨", expectedUpdatedAt: edited.entry.updatedAt }, status: 409 });
  await request("", { method: "POST", body: { text: "\n " }, status: 400 });
  await request("", { method: "POST", body: { text: 123 }, status: 400 });

  const categoryA = (await request("/categories", { method: "POST", body: { name: " 旅行 ", libraryId: first.libraryId } })).category;
  const categoryB = (await request("/categories", { method: "POST", body: { name: "Travel", libraryId: first.libraryId } })).category;
  assert.equal(categoryA.name, "旅行");
  await request("/categories", { method: "POST", body: { name: "travel" }, status: 409 });
  for (const name of ["全部", "未分类", " ", "换\n行", "字".repeat(81), 12]) await request("/categories", { method: "POST", body: { name }, status: 400 });
  await request("/categories", { method: "POST", body: { name: "错库分类", libraryId: "wrong-library" }, status: 409 });
  await request(`/categories/${categoryA.id}`, { method: "PATCH", body: { name: "Travel", expectedUpdatedAt: categoryA.updatedAt }, status: 409 });
  const renamed = (await request(`/categories/${categoryA.id}`, { method: "PATCH", body: { name: "旅行灵感", expectedUpdatedAt: categoryA.updatedAt } })).category;
  assert.notEqual(renamed.updatedAt, categoryA.updatedAt);
  for (const method of ["PATCH", "DELETE"]) await request(`/categories/${categoryA.id}`, { method, body: { name: "过期改名", expectedUpdatedAt: categoryA.updatedAt }, status: 409 });

  const classified = (await request(`/${edited.entry.id}`, { method: "PATCH", body: { categoryId: categoryA.id, expectedUpdatedAt: edited.entry.updatedAt } })).entry;
  assert.equal(classified.text, edited.entry.text, "classification must preserve caption content including fancy text and newlines");
  assert.equal(classified.categoryId, categoryA.id);
  const moved = (await request(`/${classified.id}`, { method: "PATCH", body: { categoryId: categoryB.id, expectedUpdatedAt: classified.updatedAt } })).entry;
  assert.equal(moved.text, classified.text);
  assert.equal(moved.categoryId, categoryB.id);
  await request(`/${moved.id}`, { method: "PATCH", body: { categoryId: categoryA.id, expectedUpdatedAt: classified.updatedAt }, status: 409 });
  const textOnlyEdit = (await request(`/${moved.id}`, { method: "PATCH", body: { text: moved.text, expectedUpdatedAt: moved.updatedAt } })).entry;
  assert.equal(textOnlyEdit.categoryId, categoryB.id, "text-only updates retain category");
  const duplicateInOtherCategory = await request("", { method: "POST", body: { text: moved.text, categoryId: categoryA.id } });
  assert.equal(duplicateInOtherCategory.duplicate, true);
  assert.equal(duplicateInOtherCategory.entry.categoryId, categoryB.id, "duplicate collection must not silently move the original caption");
  const beforeBadCategory = await fs.readFile(sidecar, "utf8");
  await request("", { method: "POST", body: { text: "不存在分类", categoryId: "missing" }, status: 400 });
  await request(`/${moved.id}`, { method: "PATCH", body: { categoryId: "missing", expectedUpdatedAt: textOnlyEdit.updatedAt }, status: 400 });
  assert.equal(await fs.readFile(sidecar, "utf8"), beforeBadCategory);
  const unclassified = (await request(`/${moved.id}`, { method: "PATCH", body: { categoryId: "", expectedUpdatedAt: textOnlyEdit.updatedAt } })).entry;
  assert.equal(unclassified.categoryId, "");
  assert.equal(unclassified.text, moved.text);
  const reassigned = (await request(`/${moved.id}`, { method: "PATCH", body: { categoryId: categoryB.id, expectedUpdatedAt: unclassified.updatedAt } })).entry;
  const newCategorized = (await request("", { method: "POST", body: { text: "旅行中的新文案🎾", categoryId: categoryA.id } })).entry;
  assert.equal(newCategorized.categoryId, categoryA.id);
  const filtered = await request();
  assert.deepEqual(filtered.entries.filter((item) => item.categoryId === categoryA.id).map((item) => item.id), [newCategorized.id]);
  assert.deepEqual(filtered.entries.filter((item) => item.categoryId === categoryB.id).map((item) => item.id), [reassigned.id]);
  await request(`/categories/${categoryB.id}`, { method: "DELETE", body: { expectedUpdatedAt: categoryB.updatedAt } });
  await reloadHost();
  const categoryState = await request();
  const afterCategoryDelete = categoryState.entries.find((item) => item.id === reassigned.id);
  assert.equal(afterCategoryDelete.categoryId, "");
  assert.equal(afterCategoryDelete.text, reassigned.text);
  assert.notEqual(afterCategoryDelete.updatedAt, reassigned.updatedAt, "category deletion invalidates stale caption updates");
  assert.equal(categoryState.entries.length, filtered.entries.length, "category deletion must not delete captions");
  assert.deepEqual(categoryState.categories, [renamed], "categories and assigned entries survive reopening");
  assert.equal(categoryState.entries.find((item) => item.id === newCategorized.id).categoryId, categoryA.id);

  // A 5.37 client preserves unknown properties when editing the JSON store,
  // but its newly added entries do not have categoryId. Accept that mixed shape.
  const mixedStore = JSON.parse(await fs.readFile(sidecar, "utf8"));
  assert.equal(mixedStore.schemaVersion, 1, "additive fields keep the installed 5.37 reader compatible");
  mixedStore.entries.push({ id: "old-client-entry", text: "旧版新增", createdAt: first.initializedAt, updatedAt: first.initializedAt });
  await fs.writeFile(sidecar, JSON.stringify(mixedStore));
  const mixedView = await request();
  assert.deepEqual(mixedView.categories, [renamed]);
  assert.equal(mixedView.entries.find((item) => item.id === "old-client-entry").categoryId, "");
  assert.equal(mixedView.entries.find((item) => item.id === newCategorized.id).categoryId, categoryA.id);
  assert.equal(mixedView.initializedAt, first.initializedAt);
  assert.ok(!mixedView.entries.some((item) => item.text === "同一句" || item.text === "新增项目不会自动导入"));

  const usageEntry = (await request("", { method: "POST", body: { text: "引用统计用文案", categoryId: categoryA.id } })).entry;
  assert.equal(usageEntry.usageCount, 0);
  assert.equal(usageEntry.lastUsedAt, "");
  await request();
  const collectedAgain = await request("", { method: "POST", body: { text: usageEntry.text } });
  assert.equal(collectedAgain.entry.usageCount, 0, "viewing and collecting existing text do not count as selection");
  const usagePath = `/${usageEntry.id}/usage`;
  const validUsage = { eventId: "selection-event-first", libraryId: first.libraryId };
  const beforeBadUsage = await fs.readFile(sidecar, "utf8");
  for (const libraryId of [undefined, "", "other-library"]) await request(usagePath, { method: "POST", body: { ...validUsage, libraryId }, status: 409 });
  for (const eventId of [undefined, "", "short", "contains spaces", "引用事件标识", "x".repeat(129), 123]) await request(usagePath, { method: "POST", body: { ...validUsage, eventId }, status: 400 });
  await request("/missing-caption/usage", { method: "POST", body: validUsage, status: 404 });
  assert.equal(await fs.readFile(sidecar, "utf8"), beforeBadUsage, "invalid usage requests must not change any counters");
  const firstUse = await request(usagePath, { method: "POST", body: validUsage });
  assert.equal(firstUse.duplicate, false);
  assert.equal(firstUse.entry.usageCount, 1);
  assert.ok(Number.isFinite(Date.parse(firstUse.entry.lastUsedAt)));
  assert.equal(firstUse.entry.updatedAt, usageEntry.updatedAt, "usage must not invalidate text/category edit revisions");
  const duplicateUses = await Promise.all(Array.from({ length: 5 }, () => request(usagePath, { method: "POST", body: validUsage })));
  assert.ok(duplicateUses.every((result) => result.duplicate && result.entry.usageCount === 1));
  await Promise.all(Array.from({ length: 8 }, (_, index) => request(usagePath, { method: "POST", body: { ...validUsage, eventId: `selection-event-concurrent-${index}` } })));
  await reloadHost();
  const retryAfterRestart = await request(usagePath, { method: "POST", body: validUsage });
  assert.equal(retryAfterRestart.duplicate, true);
  assert.equal(retryAfterRestart.entry.usageCount, 9, "event IDs stay durable across Host restarts");
  assert.equal(retryAfterRestart.entry.updatedAt, usageEntry.updatedAt);
  await request(`/${newCategorized.id}/usage`, { method: "POST", body: validUsage, status: 409 });
  await Promise.all([
    request(`/${usageEntry.id}`, { method: "PATCH", body: { text: "引用后的文字编辑", expectedUpdatedAt: usageEntry.updatedAt } }),
    request(usagePath, { method: "POST", body: { ...validUsage, eventId: "selection-event-during-edit" } }),
  ]);
  const editedUsageEntry = (await request()).entries.find((item) => item.id === usageEntry.id);
  assert.equal(editedUsageEntry.usageCount, 10, "concurrent text maintenance must preserve usage stats");
  assert.equal(editedUsageEntry.text, "引用后的文字编辑");
  const movedUsage = (await request(`/${usageEntry.id}`, { method: "PATCH", body: { categoryId: "", expectedUpdatedAt: editedUsageEntry.updatedAt } })).entry;
  assert.equal(movedUsage.usageCount, 10);
  await request(`/${usageEntry.id}`, { method: "DELETE", body: { expectedUpdatedAt: movedUsage.updatedAt } });
  const afterUsageDeletion = JSON.parse(await fs.readFile(sidecar, "utf8"));
  assert.equal(afterUsageDeletion.usageEvents[validUsage.eventId].entryId, usageEntry.id, "event dedup records are retained after caption deletion");
  await request(usagePath, { method: "POST", body: validUsage, status: 404 });
  const recreatedUsage = (await request("", { method: "POST", body: { text: movedUsage.text } })).entry;
  assert.equal(recreatedUsage.usageCount, 0, "a newly created entry cannot inherit usage by matching text");
  await request(`/${recreatedUsage.id}/usage`, { method: "POST", body: validUsage, status: 409 });
  await Promise.all(Array.from({ length: 8 }, (_, index) => request("", { method: "POST", body: { text: `并发新增-${index}` } })));
  assert.equal((await request()).entries.filter((item) => item.text.startsWith("并发新增-")).length, 8, "concurrent writes must retain all entries");

  const migrationLibrary = path.join(dataRoot, "migration.library");
  const migrationProjects = path.join(migrationLibrary, "records", "creation", "moments");
  const migrationSidecar = path.join(migrationLibrary, ".morrow-caption-library.json");
  await fs.mkdir(migrationProjects, { recursive: true });
  await fs.writeFile(path.join(migrationLibrary, "manifest.json"), JSON.stringify({ application: "MORROW", format: "morrow-library" }));
  const historicalDate = "2026-11-01T00:00:00.000Z";
  const latestDate = "2026-12-01T00:00:00.000Z";
  const historyCategory = { id: "historical-category", name: "原有分类", createdAt: historicalDate, updatedAt: historicalDate };
  const historicalEntry = (id, text, usageCount) => ({ id, text, usageCount, categoryId: historyCategory.id, lastUsedAt: historicalDate, createdAt: historicalDate, updatedAt: historicalDate, unrelatedMetadata: { keep: true } });
  const before539 = {
    schemaVersion: 1, initializedAt: historicalDate, categories: [historyCategory],
    entries: [historicalEntry("history-caption", "迁移配文", 8), historicalEntry("history-fancy", "𝑯𝒆𝒍𝒍𝒐\n🎾", 1), historicalEntry("history-unused", "未使用文案", 9)],
    usageEvents: { "old-recorded-event": { entryId: "history-caption", usedAt: historicalDate }, "deleted-caption-event": { entryId: "already-deleted", usedAt: historicalDate } },
    unknownLegacyMetadata: { keep: [1, 2, 3] },
  };
  const before539Bytes = JSON.stringify(before539, null, 2);
  await fs.writeFile(migrationSidecar, before539Bytes);
  await writeProject("历史甲", ["迁移配文", " 迁移配文 ", "𝑯𝒆𝒍𝒍𝒐\r\n🎾"], { updatedAt: latestDate }, migrationProjects);
  await writeProject("历史甲旧副本", ["旧版多余配文", "迁移配文"], { projectId: "历史甲", updatedAt: historicalDate }, migrationProjects);
  await writeProject("历史甲重复副本", ["迁移配文", " 迁移配文 ", "𝑯𝒆𝒍𝒍𝒐\r\n🎾"], { projectId: "历史甲", updatedAt: latestDate }, migrationProjects);
  await writeProject("历史乙", ["迁移配文", "已从文案库删除"], {}, migrationProjects);
  await chooseLibrary(migrationLibrary);
  const migrationLibraryId = (await import("node:crypto")).default.createHash("sha256").update(path.resolve(migrationLibrary)).digest("hex").slice(0, 24);
  const migrationUsagePath = "/history-caption/usage";
  const conflictingCopy = await writeProject("历史甲歧义副本", ["冲突正文"], { projectId: "历史甲", updatedAt: latestDate }, migrationProjects);
  assert.match((await request("", { status: 500 })).error, /同版本但配文不同/);
  assert.equal(await fs.readFile(migrationSidecar, "utf8"), before539Bytes);
  await fs.unlink(conflictingCopy);
  sourceSnapshots.delete(conflictingCopy);
  // The first request can be a mutation or a concurrent list. It still must
  // establish exactly one baseline before acknowledging/incrementing events.
  const migrationFirst = await Promise.all([
    request(migrationUsagePath, { method: "POST", body: { libraryId: migrationLibraryId, eventId: "old-recorded-event" } }),
    request(), request(),
  ]);
  assert.equal(migrationFirst[0].duplicate, true);
  assert.equal(migrationFirst[0].entry.usageCount, 3, "old live counts overlap the snapshot and must not be blindly added");
  const migrationView = await request();
  assert.deepEqual(migrationView.entries.map((item) => item.usageCount), [3, 1, 0]);
  assert.deepEqual(migrationView.categories, before539.categories);
  assert.equal(migrationView.initializedAt, historicalDate);
  for (const item of migrationView.entries) {
    const original = before539.entries.find((entry) => entry.id === item.id);
    for (const field of ["text", "categoryId", "createdAt", "updatedAt", "lastUsedAt", "unrelatedMetadata"]) assert.deepEqual(item[field], original[field], `migration preserves ${field}`);
  }
  assert.equal(migrationView.entries.length, 3, "migration must not re-import deleted or previously uncollected text");
  const migratedStore = JSON.parse(await fs.readFile(migrationSidecar, "utf8"));
  assert.deepEqual(migratedStore.usageEvents, before539.usageEvents);
  assert.deepEqual(migratedStore.unknownLegacyMetadata, before539.unknownLegacyMetadata);
  assert.equal(migratedStore.usageHistory.projectCount, 2);
  assert.equal(migratedStore.usageHistory.postCount, 5);
  assert.equal(migratedStore.usageHistory.matchedOccurrences, 4);
  assert.equal(migratedStore.usageHistory.previousRecordedUsageCount, 18);
  assert.equal(migratedStore.usageHistory.retainedEventCount, 2);
  assert.match(migratedStore.usageHistory.sourceDigest, /^[a-f0-9]{64}$/);
  assert.equal(await fs.readFile(path.join(migrationLibrary, migratedStore.usageHistory.backupFile), "utf8"), before539Bytes);
  assert.equal((await fs.readdir(migrationLibrary)).filter((name) => name.endsWith(".backup")).length, 1, "concurrent first requests create one completed migration");
  const newEvent = { libraryId: migrationLibraryId, eventId: "post-migration-selection" };
  const useAfterBaseline = await request(migrationUsagePath, { method: "POST", body: newEvent });
  assert.equal(useAfterBaseline.entry.usageCount, 4);
  const legacyOutbox = { libraryId: migrationLibraryId, eventId: "old-unrecorded-outbox", includedInHistory: true };
  const outboxReceipt = await request(migrationUsagePath, { method: "POST", body: legacyOutbox });
  assert.equal(outboxReceipt.entry.usageCount, 4, "pre-migration pending saves already in the snapshot are acknowledged without a second increment");
  assert.equal(outboxReceipt.entry.lastUsedAt, useAfterBaseline.entry.lastUsedAt);
  assert.equal(outboxReceipt.entry.updatedAt, historicalDate);
  const outboxReplay = await request(migrationUsagePath, { method: "POST", body: { ...legacyOutbox, includedInHistory: false } });
  assert.equal(outboxReplay.duplicate, true);
  assert.equal(outboxReplay.entry.usageCount, 4, "legacy outbox acknowledgement remains idempotent even if retried by an old client");
  assert.equal(JSON.parse(await fs.readFile(migrationSidecar, "utf8")).usageEvents[legacyOutbox.eventId].includedInHistory, true);
  await request(migrationUsagePath, { method: "POST", body: { ...newEvent, eventId: "invalid-history-flag", includedInHistory: "true" }, status: 400 });
  await writeProject("统计完成后新增", ["迁移配文", "迁移配文"], {}, migrationProjects);
  await reloadHost();
  const migrationReopened = await request();
  assert.deepEqual(migrationReopened.entries.map((item) => item.usageCount), [4, 1, 0]);
  assert.deepEqual(JSON.parse(await fs.readFile(migrationSidecar, "utf8")).usageHistory, migratedStore.usageHistory, "reopening after later project changes must never repeat the baseline scan");
  assert.equal((await request(migrationUsagePath, { method: "POST", body: newEvent })).entry.usageCount, 4);
  // Simulate a 5.47 client deleting an entry without recording a tombstone.
  const legacy = JSON.parse(await fs.readFile(migrationSidecar, "utf8"));
  legacy.entries = legacy.entries.filter((item) => item.id !== "history-fancy");
  await fs.writeFile(migrationSidecar, JSON.stringify(legacy));
  await writeProject("新增定制", ["需自动补录"], {}, migrationProjects);
  await reloadHost();
  const upgraded = await request();
  assert.ok(upgraded.entries.some((item) => item.text === "需自动补录"));
  assert.ok(!upgraded.entries.some((item) => item.text === before539.entries[1].text));

  await chooseLibrary(otherLibrary);
  assert.equal((await request()).entries.length, 0);
  await request("", { method: "POST", body: { text: "不能写错库", libraryId: first.libraryId }, status: 409 });
  const second = await request("", { method: "POST", body: { text: "第二个库专属" } });
  await chooseLibrary(library);
  assert.ok(!(await request()).entries.some((item) => item.id === second.entry.id));

  const safeSidecar = await fs.readFile(sidecar, "utf8");
  await fs.writeFile(sidecar, "{invalid");
  assert.match((await request("", { status: 500 })).error, /损坏/);
  await request("", { method: "POST", body: { text: "不允许覆盖损坏文件" }, status: 500 });
  assert.equal(await fs.readFile(sidecar, "utf8"), "{invalid");
  await fs.writeFile(sidecar, safeSidecar);

  const lockPath = `${sidecar}.morrow-save.lock`;
  await fs.mkdir(lockPath);
  const started = Date.now();
  await request("", { method: "POST", body: { text: "被锁住的修改" }, status: 500 });
  assert.ok(Date.now() - started < 8000, "lock contention must terminate promptly");
  await fs.rm(lockPath, { recursive: true });
  await request("", { method: "POST", body: { text: "解除锁后可正常写入" } });

  const partial = await savePost("尚未输入完成");
  const complete = await savePost("  完整配文🍜\r\n𝑭𝒊𝒏  ", partial);
  await savePost("保存失败不能收录", partial, 409);
  await chooseLibrary(otherLibrary);
  assert.ok(!(await request()).entries.some((item) => item.text.includes("完整配文")));
  // No reads of the original Library API until the background write finishes.
  const completeText = "完整配文🍜\n𝑭𝒊𝒏";
  const deadline = Date.now() + 10000;
  while (!JSON.parse(await fs.readFile(sidecar, "utf8")).entries.some((item) => item.text === completeText)) {
    assert.ok(Date.now() < deadline, "Saved caption did not reach the Library in the background");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  await chooseLibrary(library);
  const collected = (await request()).entries;
  const fresh = collected.find((item) => item.text === completeText);
  assert.ok(fresh && !fresh.categoryId);
  assert.ok(!collected.some((item) => ["尚未输入完成", "保存失败不能收录"].includes(item.text)));
  const repeated = await savePost(completeText, complete);
  const concurrent = await Promise.all([request(), request()]);
  for (const view of concurrent) assert.deepEqual(view.entries.filter((item) => item.text === completeText), [fresh]);
  const autoEdited = await request(`/${fresh.id}`, { method: "PATCH", body: { expectedUpdatedAt: fresh.updatedAt, text: "改写的独立文案" } });
  await savePost(completeText, repeated);
  assert.ok(!(await request()).entries.some((item) => item.text === completeText));
  await reloadHost();
  assert.deepEqual((await request()).entries.filter((item) => item.id === fresh.id), [autoEdited.entry]);
  assert.ok(!(await request()).entries.some((item) => item.text === completeText));

  // Old .morrow containers can share a legacy creation root; caption management
  // must nevertheless remain attached to each selected Library container.
  const legacyOne = path.join(dataRoot, "legacy-one.morrow");
  const legacyTwo = path.join(dataRoot, "legacy-two.morrow");
  await fs.mkdir(legacyOne);
  await fs.mkdir(legacyTwo);
  await chooseLibrary(legacyOne);
  assert.equal((await request()).entries.length, 0);
  await request("", { method: "POST", body: { text: "旧版库一的独立文案" } });
  await chooseLibrary(legacyTwo);
  assert.equal((await request()).entries.length, 0);
  await chooseLibrary(legacyOne);
  assert.equal((await request()).entries[0].text, "旧版库一的独立文案");
  await fs.access(path.join(legacyOne, ".morrow-caption-library.json"));
  await chooseLibrary(library);

  middleware = createMorrowApiMiddleware({ licenseService: { check: async () => ({ valid: false, message: "隔离授权拦截" }) } });
  await request("", { status: 423 });
  await request("", { method: "POST", body: { text: "无授权写入" }, status: 423 });
  for (const [file, original] of sourceSnapshots) assert.equal(await fs.readFile(file, "utf8"), original, "caption CRUD must never modify original project snapshots");
  console.log("4187 caption library regression passed: automatic collection, backfill, coalescing, deletion and edit protection, Unicode, CRUD/categories, migration, usage idempotence, concurrency, Library isolation, corruption protection, bounded lock and license guard.");
} finally {
  if (server?.listening) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (previousRoot === undefined) delete process.env.MORROW_DATA_ROOT; else process.env.MORROW_DATA_ROOT = previousRoot;
  await fs.rm(sandbox, { recursive: true, force: true });
}
