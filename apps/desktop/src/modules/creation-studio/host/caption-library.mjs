import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

export const captionLibraryFileName = ".morrow-caption-library.json";
const normalizeText = (text) => String(text).replace(/\r\n?/g, "\n").trim();
const textDigest = (text) => crypto.createHash("sha256").update(normalizeText(text)).digest("hex");
const failure = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const nextUpdatedAt = (previous) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
const validUsageEventId = (value) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/.test(value);

function validateCategoryName(value) {
  if (typeof value !== "string" || !value.trim()) throw failure("请填写分类名称");
  const name = value.trim();
  if (name.length > 80) throw failure("分类名称不能超过 80 个字");
  if (["全部", "未分类"].includes(name) || /[\u0000-\u001f\u007f]/.test(name)) throw failure("请使用其他分类名称，全部和未分类为系统分类");
  return name;
}

function validateText(value) {
  if (typeof value !== "string" || !normalizeText(value)) throw failure("请填写文案内容");
  if (value.length > 100000) throw failure("文案内容过长，请控制在 100000 字以内");
  return normalizeText(value);
}

function postCounts(posts) {
  const counts = new Map();
  for (const post of posts) {
    if (typeof post?.text !== "string") continue;
    const text = normalizeText(post.text);
    if (text) counts.set(text, (counts.get(text) || 0) + 1);
  }
  return counts;
}

// Keep only a digest when the user removes or rewrites a library entry.
// The original post may still exist and must not undo that decision.
function excludeFromCollection(store, text) {
  const digest = textDigest(text);
  if (!store.excludedCaptionHashes.includes(digest)) store.excludedCaptionHashes.push(digest);
}

function collectMissing(store, counts) {
  const known = new Set(store.entries.map((entry) => normalizeText(entry.text)));
  const excluded = new Set(store.excludedCaptionHashes);
  const now = new Date().toISOString();
  const additions = [];
  for (const [text, count] of counts) {
    if (known.has(text) || excluded.has(textDigest(text))) continue;
    additions.push({ id: crypto.randomUUID(), text, categoryId: "", usageCount: count, historyUsageCount: count, lastUsedAt: "", createdAt: now, updatedAt: now });
  }
  store.entries.unshift(...additions);
  return additions.length;
}

async function previousExclusions(directory, store) {
  // 5.40 saved an exact copy of the pre-counting library. If an entry was
  // removed or rewritten since then, its old wording is not a missed import.
  const name = store.usageHistory.backupFile;
  if (!/^\.morrow-caption-library\.json\.history-v1-\d+-[\da-f-]+\.backup$/.test(name)) return;
  const backup = await readStore(path.join(directory, name));
  if (!backup || backup.initializedAt !== store.initializedAt) return;
  const retained = new Set(store.entries.map((entry) => normalizeText(entry.text)));
  for (const entry of backup.entries) if (!retained.has(normalizeText(entry.text))) excludeFromCollection(store, entry.text);
}

async function collectProjectCaptions(files) {
  const projects = new Map();
  for (const file of files) {
    let project;
    try { project = JSON.parse(await fs.readFile(file, "utf8")); }
    catch { throw new Error(`无法读取项目「${path.basename(file)}」，首次文案汇总与历史引用统计尚未完成，请修复项目后重试`); }
    if (!project?.projectId) continue;
    if (typeof project.projectId !== "string" || !Array.isArray(project.posts)) throw new Error(`项目「${path.basename(file)}」内容不完整，首次文案汇总与历史引用统计尚未完成`);
    const counts = postCounts(project.posts);
    const snapshot = { projectId: project.projectId, counts: [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), postCount: project.posts.length, updatedAt: Date.parse(project.updatedAt) || 0, ambiguous: false };
    const previous = projects.get(project.projectId);
    // Copied project files are one project, not extra uses. A newer saved
    // snapshot wins; ambiguous divergent copies must be resolved, not guessed.
    if (previous && previous.updatedAt === snapshot.updatedAt) {
      previous.ambiguous ||= JSON.stringify(previous.counts) !== JSON.stringify(snapshot.counts);
      previous.postCount = Math.max(previous.postCount, snapshot.postCount);
    }
    if (!previous || snapshot.updatedAt > previous.updatedAt) projects.set(project.projectId, snapshot);
  }
  const counts = new Map();
  let postCount = 0;
  const snapshots = [...projects.values()].sort((a, b) => a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0);
  for (const project of snapshots) {
    if (project.ambiguous) throw new Error(`项目「${project.projectId}」存在同版本但配文不同的副本，历史引用统计尚未完成`);
    postCount += project.postCount;
    for (const [text, count] of project.counts) counts.set(text, (counts.get(text) || 0) + count);
  }
  return { counts: [...counts], projectCount: projects.size, postCount, sourceDigest: crypto.createHash("sha256").update(JSON.stringify(snapshots)).digest("hex") };
}

// Historical projects can contain hundreds of MB of inline photos. Parse them
// away from Electron's main thread, one project at a time, and return only text.
if (!isMainThread && workerData?.operation === "morrow-caption-bootstrap") {
  collectProjectCaptions(workerData.files).then(
    (history) => parentPort.postMessage({ history }),
    (error) => parentPort.postMessage({ error: error.message }),
  );
}

function collectInWorker(files) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { operation: "morrow-caption-bootstrap", files } });
    const timer = setTimeout(() => { void worker.terminate(); reject(failure("首次文案汇总超时，尚未写入文案库，请稍后重试", 503)); }, 110000);
    let completed = false;
    const finish = (error, texts) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(texts);
    };
    worker.once("message", (result) => finish(result.error ? failure(result.error, 500) : null, result.history));
    worker.once("error", (error) => finish(error));
    worker.once("exit", () => { if (!completed) finish(failure("首次文案汇总中断，尚未写入文案库，请重试", 503)); });
  });
}

async function readStore(filePath) {
  let content;
  try { content = await fs.readFile(filePath, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  let store;
  try { store = JSON.parse(content); } catch { throw failure("文案库文件损坏，已停止写入，请从备份恢复", 500); }
  const ids = new Set();
  const texts = new Set();
  if (store?.schemaVersion !== 1 || !Number.isFinite(Date.parse(store.initializedAt)) || !Array.isArray(store.entries)) throw failure("文案库格式无效，已停止写入", 500);
  // Additive schema 1 fields keep 5.37 clients compatible: their mutations
  // preserve unknown properties, while their new entries have no categoryId.
  // Missing fields normalize in memory; the bootstrap marker is never reset.
  const categories = store.categories === undefined ? [] : store.categories;
  if (!Array.isArray(categories)) throw failure("文案库分类格式无效，已停止写入", 500);
  const categoryIds = new Set();
  const categoryNames = new Set();
  for (const category of categories) {
    let name;
    try { name = validateCategoryName(category?.name); } catch { throw failure("文案库分类记录无效，已停止写入", 500); }
    if (typeof category.id !== "string" || !category.id || categoryIds.has(category.id) || categoryNames.has(name.toLocaleLowerCase()) || !Number.isFinite(Date.parse(category.createdAt)) || !Number.isFinite(Date.parse(category.updatedAt))) throw failure("文案库分类记录无效，已停止写入", 500);
    categoryIds.add(category.id);
    categoryNames.add(name.toLocaleLowerCase());
  }
  const entries = store.entries.map((entry) => ({
    ...entry,
    categoryId: entry?.categoryId === undefined ? "" : entry.categoryId,
    usageCount: entry?.usageCount === undefined ? 0 : entry.usageCount,
    lastUsedAt: entry?.lastUsedAt === undefined ? "" : entry.lastUsedAt,
  }));
  for (const entry of entries) {
    if (!entry?.id || typeof entry.text !== "string" || !normalizeText(entry.text) || !Number.isFinite(Date.parse(entry.createdAt)) || !Number.isFinite(Date.parse(entry.updatedAt)) || ids.has(entry.id) || texts.has(normalizeText(entry.text))) throw failure("文案库记录无效，已停止写入", 500);
    ids.add(entry.id);
    texts.add(normalizeText(entry.text));
    if (typeof entry.categoryId !== "string" || (entry.categoryId && !categoryIds.has(entry.categoryId))) throw failure("文案库归类记录无效，已停止写入", 500);
    if (!Number.isSafeInteger(entry.usageCount) || entry.usageCount < 0 || typeof entry.lastUsedAt !== "string" || (entry.lastUsedAt && !Number.isFinite(Date.parse(entry.lastUsedAt)))) throw failure("文案库引用统计无效，已停止写入", 500);
  }
  const usageEvents = store.usageEvents === undefined ? {} : store.usageEvents;
  if (!usageEvents || typeof usageEvents !== "object" || Array.isArray(usageEvents)) throw failure("文案库引用记录无效，已停止写入", 500);
  for (const [eventId, event] of Object.entries(usageEvents)) {
    if (!validUsageEventId(eventId) || typeof event?.entryId !== "string" || !event.entryId || !Number.isFinite(Date.parse(event.usedAt))) throw failure("文案库引用记录无效，已停止写入", 500);
  }
  if (store.usageHistory !== undefined && (store.usageHistory?.version !== 1 || store.usageHistory.policy !== "saved-project-snapshot" || !Number.isFinite(Date.parse(store.usageHistory.completedAt)))) throw failure("文案库历史引用统计标记无效，已停止写入", 500);
  const excludedCaptionHashes = store.excludedCaptionHashes === undefined ? [] : store.excludedCaptionHashes;
  if (!Array.isArray(excludedCaptionHashes) || excludedCaptionHashes.some((hash) => typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) throw failure("文案库排除记录无效，已停止写入", 500);
  return { ...store, categories, entries, usageEvents, excludedCaptionHashes };
}

export function createCaptionLibraryStore({ directory, listProjectFiles, withLock, writeJsonAtomic }) {
  const filePath = path.join(directory, captionLibraryFileName);
  const libraryId = crypto.createHash("sha256").update(path.resolve(directory)).digest("hex").slice(0, 24);
  const result = (store) => ({ libraryId, initializedAt: store.initializedAt, categories: store.categories, entries: store.entries });
  let checkedProjects = false;
  const pending = new Map();
  let timer;
  let collecting;
  async function initialize() {
    const existing = await readStore(filePath);
    if (existing?.usageHistory) return existing;
    const history = await collectInWorker(await listProjectFiles());
    const now = new Date().toISOString();
    const counts = new Map(history.counts);
    const store = existing || { schemaVersion: 1, initializedAt: now, categories: [], usageEvents: {}, excludedCaptionHashes: [], entries: history.counts.map(([text]) => ({ id: crypto.randomUUID(), text, categoryId: "", usageCount: 0, lastUsedAt: "", createdAt: now, updatedAt: now })) };
    const previousRecordedUsageCount = store.entries.reduce((total, entry) => total + entry.usageCount, 0);
    let backupFile = "";
    if (existing) {
      // Pre-5.40 libraries have no deletion log. Preserve the exclusions of
      // their original usage migration rather than restoring removed seeds.
      const retained = new Set(store.entries.map((entry) => normalizeText(entry.text)));
      for (const [text] of counts) if (!retained.has(text)) excludeFromCollection(store, text);
      // Preserve exact pre-migration bytes, including unknown fields, only
      // after every project has been read successfully. Never overwrite an
      // earlier recovery point or expose this backup as another project JSON.
      const original = await fs.readFile(filePath);
      backupFile = `${captionLibraryFileName}.history-v1-${Date.now()}-${crypto.randomUUID()}.backup`;
      const backupPath = path.join(directory, backupFile);
      const backup = await fs.open(backupPath, "wx", 0o600);
      try { await backup.writeFile(original); await backup.sync(); }
      catch (error) { await backup.close(); await fs.unlink(backupPath).catch(() => {}); throw error; }
      await backup.close();
    }
    let matchedOccurrences = 0;
    for (const entry of store.entries) {
      entry.historyUsageCount = counts.get(normalizeText(entry.text)) || 0;
      // The first saved-project snapshot establishes the new baseline. Old
      // 5.39 event counts may overlap with it; retain receipts but never add
      // those counts blindly. Future unique events increment this baseline.
      entry.usageCount = entry.historyUsageCount;
      matchedOccurrences += entry.historyUsageCount;
    }
    store.usageHistory = { version: 1, policy: "saved-project-snapshot", completedAt: now, projectCount: history.projectCount, postCount: history.postCount, sourceDigest: history.sourceDigest, matchedOccurrences, previousRecordedUsageCount, retainedEventCount: Object.keys(store.usageEvents).length, backupFile };
    await writeJsonAtomic(filePath, store);
    checkedProjects = true;
    return store;
  }

  async function collectSaved() {
    return withLock(filePath, async () => {
      const batch = new Map(pending);
      const store = await initialize();
      if (!checkedProjects) {
        // One reconciliation on first use per host covers older clients,
        // existing 5.40–5.47 libraries and a quit during a pending autosave.
        const history = await collectInWorker(await listProjectFiles());
        const exclusions = store.excludedCaptionHashes.length;
        await previousExclusions(directory, store);
        if (collectMissing(store, history.counts) || store.excludedCaptionHashes.length !== exclusions) await writeJsonAtomic(filePath, store);
        checkedProjects = true;
      } else if (batch.size) {
        const counts = new Map();
        for (const saved of batch.values()) {
          for (const [text, count] of saved) counts.set(text, (counts.get(text) || 0) + count);
        }
        if (collectMissing(store, counts)) await writeJsonAtomic(filePath, store);
      }
      for (const [id, saved] of batch) if (pending.get(id) === saved) pending.delete(id);
      return store;
    });
  }

  async function flushCollection() {
    clearTimeout(timer);
    if (collecting) {
      const store = await collecting;
      if (!pending.size) return store;
    }
    collecting ||= collectSaved().finally(() => { collecting = null; });
    return collecting;
  }
  function assertLibrary(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw failure("文案库请求内容无效");
    if (payload.libraryId && payload.libraryId !== libraryId) throw failure("当前 Library 已切换，请重新打开文案库", 409);
  }
  function findEntry(store, id, expectedUpdatedAt) {
    const entry = store.entries.find((item) => item.id === id);
    if (!entry) throw failure("这条文案已被删除，请刷新文案库", 404);
    if (!expectedUpdatedAt || expectedUpdatedAt !== entry.updatedAt) throw failure("这条文案已被更新，请刷新后再编辑或删除", 409);
    return entry;
  }
  function validateCategoryId(store, id) {
    if (typeof id !== "string" || (id && !store.categories.some((category) => category.id === id))) throw failure("所选分类已不存在，请刷新文案库");
    return id;
  }
  function findCategory(store, id, expectedUpdatedAt) {
    const category = store.categories.find((item) => item.id === id);
    if (!category) throw failure("这个分类已被删除，请刷新文案库", 404);
    if (!expectedUpdatedAt || expectedUpdatedAt !== category.updatedAt) throw failure("这个分类已被更新，请刷新后再编辑或删除", 409);
    return category;
  }
  function assertUniqueCategoryName(store, name, exceptId = "") {
    if (store.categories.some((category) => category.id !== exceptId && category.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw failure("该分类名称已存在", 409);
  }
  return {
    projectSaved(project) {
      // Autosave writes at 400 ms. Replace earlier snapshots of the same
      // project, never retain photos and never hold up the project save.
      pending.set(project.projectId, postCounts(project.posts));
      clearTimeout(timer);
      timer = setTimeout(() => {
        flushCollection().catch((error) => console.warn("[MORROW] 文案自动收录待重试", error.message));
      }, 5000);
      timer.unref();
    },
    async list() {
      if (!checkedProjects || pending.size) {
        try { return result(await flushCollection()); }
        catch (error) {
          // A damaged project or a busy share must not disable an existing
          // library. Don't mark the failed scan as complete.
          const previous = await readStore(filePath);
          if (!previous?.usageHistory) throw error;
          return { ...result(previous), collectionError: error.message };
        }
      }
      const store = await readStore(filePath);
      return result(store?.usageHistory ? store : await withLock(filePath, initialize));
    },
    async add(payload) {
      assertLibrary(payload);
      const text = validateText(payload.text);
      return withLock(filePath, async () => {
        const store = await initialize();
        const categoryId = validateCategoryId(store, hasOwn(payload, "categoryId") ? payload.categoryId : "");
        const existing = store.entries.find((entry) => normalizeText(entry.text) === text);
        if (existing) return { entry: existing, duplicate: true };
        const now = new Date().toISOString();
        const entry = { id: crypto.randomUUID(), text, categoryId, usageCount: 0, lastUsedAt: "", createdAt: now, updatedAt: now };
        store.entries.unshift(entry);
        await writeJsonAtomic(filePath, store);
        return { entry, duplicate: false };
      });
    },
    async edit(id, payload) {
      assertLibrary(payload);
      const changesText = hasOwn(payload, "text");
      const changesCategory = hasOwn(payload, "categoryId");
      if (!changesText && !changesCategory) throw failure("请提供要修改的文案内容或分类");
      const text = changesText ? validateText(payload.text) : undefined;
      return withLock(filePath, async () => {
        const store = await initialize();
        const entry = findEntry(store, id, payload.expectedUpdatedAt);
        const categoryId = changesCategory ? validateCategoryId(store, payload.categoryId) : entry.categoryId;
        if (changesText && store.entries.some((item) => item.id !== id && normalizeText(item.text) === text)) throw failure("文案库中已存在相同内容，请保留其中一条", 409);
        if (changesText && text !== normalizeText(entry.text)) {
          excludeFromCollection(store, entry.text);
          entry.text = text;
        }
        entry.categoryId = categoryId;
        entry.updatedAt = nextUpdatedAt(entry.updatedAt);
        await writeJsonAtomic(filePath, store);
        return { entry };
      });
    },
    async remove(id, payload) {
      assertLibrary(payload);
      return withLock(filePath, async () => {
        const store = await initialize();
        const entry = findEntry(store, id, payload.expectedUpdatedAt);
        excludeFromCollection(store, entry.text);
        store.entries = store.entries.filter((entry) => entry.id !== id);
        await writeJsonAtomic(filePath, store);
        return { ok: true };
      });
    },
    async recordUsage(id, payload) {
      assertLibrary(payload);
      if (payload.libraryId !== libraryId) throw failure("当前 Library 已切换，请重新打开文案库", 409);
      if (!validUsageEventId(payload.eventId)) throw failure("文案引用事件标识无效");
      if (hasOwn(payload, "includedInHistory") && typeof payload.includedInHistory !== "boolean") throw failure("文案引用历史标识无效");
      return withLock(filePath, async () => {
        const store = await initialize();
        const previous = hasOwn(store.usageEvents, payload.eventId) ? store.usageEvents[payload.eventId] : null;
        if (previous && previous.entryId !== id) throw failure("这次引用已记录到其他文案，请使用新的引用事件", 409);
        const entry = store.entries.find((item) => item.id === id);
        if (!entry) throw failure("这条文案已被删除，请刷新文案库", 404);
        if (previous) return { entry, duplicate: true };
        if (payload.includedInHistory === true) {
          // A pre-migration client outbox item refers to a save already in the
          // snapshot. Acknowledge it durably without counting it a second time.
          store.usageEvents[payload.eventId] = { entryId: id, usedAt: new Date().toISOString(), includedInHistory: true };
          await writeJsonAtomic(filePath, store);
          return { entry, duplicate: false };
        }
        if (entry.usageCount >= Number.MAX_SAFE_INTEGER) throw failure("文案引用次数已达到支持的上限", 409);
        const usedAt = new Date(Math.max(Date.now(), Date.parse(entry.lastUsedAt) || 0)).toISOString();
        // Keep the text/category revision unchanged: selecting a caption must
        // not make another device's in-progress wording edit look stale.
        entry.usageCount += 1;
        entry.lastUsedAt = usedAt;
        store.usageEvents[payload.eventId] = { entryId: id, usedAt };
        await writeJsonAtomic(filePath, store);
        return { entry, duplicate: false };
      });
    },
    async addCategory(payload) {
      assertLibrary(payload);
      const name = validateCategoryName(payload.name);
      return withLock(filePath, async () => {
        const store = await initialize();
        assertUniqueCategoryName(store, name);
        const now = new Date().toISOString();
        const category = { id: crypto.randomUUID(), name, createdAt: now, updatedAt: now };
        store.categories.push(category);
        await writeJsonAtomic(filePath, store);
        return { category };
      });
    },
    async editCategory(id, payload) {
      assertLibrary(payload);
      const name = validateCategoryName(payload.name);
      return withLock(filePath, async () => {
        const store = await initialize();
        const category = findCategory(store, id, payload.expectedUpdatedAt);
        assertUniqueCategoryName(store, name, id);
        category.name = name;
        category.updatedAt = nextUpdatedAt(category.updatedAt);
        await writeJsonAtomic(filePath, store);
        return { category };
      });
    },
    async removeCategory(id, payload) {
      assertLibrary(payload);
      return withLock(filePath, async () => {
        const store = await initialize();
        findCategory(store, id, payload.expectedUpdatedAt);
        store.categories = store.categories.filter((category) => category.id !== id);
        for (const entry of store.entries) {
          if (entry.categoryId !== id) continue;
          entry.categoryId = "";
          entry.updatedAt = nextUpdatedAt(entry.updatedAt);
        }
        await writeJsonAtomic(filePath, store);
        return { ok: true };
      });
    },
  };
}
