// Local, read-only catalog contract v1. Only the caller selects a category path.
// No background sync, app launch, library changes, metadata files or write API.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const idValid = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const normalize = name => String(name ?? "").normalize("NFC").trim();
const pageSize = 200;

function unique(entries, names) {
  const matches = entries.filter(folder => names.includes(normalize(folder?.name)));
  if (matches.length !== 1 || !idValid(matches[0]?.id)) {
    throw new Error(`Eagle 中${matches.length ? "存在同名或无效分类" : "未找到分类"}「${names[0]}」，请核对当前素材库和分类层级`);
  }
  return matches[0];
}

function descendants(roots) {
  return roots.flatMap(node => [node, ...descendants(node.children || [])]);
}

// Public thumbnail locations identify the item's folder only. Resolve the
// original using the item ID, extension and exact byte count from the catalog.
async function resolveOriginal(root, item) {
  const folder = path.join(root, item.id + ".info");
  const files = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  const matches = [];
  for (const entry of files) {
    if (!entry.isFile() || entry.name.startsWith(".") || /[_-](?:thumb|thumbnail)\.[^.]+$/i.test(entry.name) ||
        path.extname(entry.name).slice(1).toLowerCase() !== item.ext) continue;
    const file = path.join(folder, entry.name);
    const stat = await fs.lstat(file);
    if (stat.isFile() && stat.size === item.size) matches.push(file);
  }
  if (matches.length !== 1 || normalize(await fs.realpath(matches[0])) !== normalize(matches[0])) {
    throw new Error(`Eagle 素材「${item.name}」的原件缺失、大小不符或存在多个候选，请核对后重试`);
  }
  return matches[0];
}

export function createReadOnlyCatalog({ fetchImpl = globalThis.fetch, shouldCancel = () => false } = {}) {
  function check() {
    if (shouldCancel()) throw new Error("交付输出已取消");
  }
  async function get(endpoint, query) {
    check();
    const url = new URL("http://127.0.0.1:41595/api/" + endpoint);
    if (query) url.search = new URLSearchParams(query);
    let result;
    try {
      const response = await fetchImpl(url, {
        method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(String(response.status));
      result = await response.json();
    } catch (cause) {
      check();
      throw new Error("无法读取 Eagle，请打开 Eagle 并切到交付素材所在的库，然后重试", { cause });
    }
    check();
    if (result?.status !== "success" || result.data == null) throw new Error("Eagle 未返回有效分类或素材，请确认已打开正确的库");
    return result.data;
  }
  async function items(folder) {
    if (!idValid(folder.id)) throw new Error("Eagle 分类标识无效");
    const entries = new Map();
    for (let offset = 0; ; ) {
      const page = await get("item/list", { folders: folder.id, limit: pageSize, offset, orderBy: "CREATEDATE" });
      if (!Array.isArray(page) || page.length > pageSize) throw new Error("Eagle 素材列表不完整");
      for (const item of page) {
        if (item.isDeleted) continue;
        if (!Array.isArray(item.folders) || !item.folders.includes(folder.id)) throw new Error("Eagle 素材所属分类不匹配");
        if (!idValid(item.id) || entries.has(item.id) || !Number.isSafeInteger(item.size) || item.size <= 0 ||
            !/^[a-z0-9]{1,10}$/i.test(item.ext || "")) throw new Error("Eagle 素材标识、大小或分页不完整，请重新读取");
        entries.set(item.id, { id: item.id, size: item.size, ext: item.ext.toLowerCase(), name: normalize(item.name) });
      }
      offset += page.length;
      if (page.length < pageSize) break;
    }
    if (Number.isSafeInteger(folder.imageCount) && folder.imageCount !== entries.size) {
      throw new Error(`Eagle「${folder.name}」数量不一致，分类显示 ${folder.imageCount} 项，读取到 ${entries.size} 项，请等待同步完成`);
    }
    return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
  async function imagesRoot(item) {
    // Some Live formats have no preview. A locator for one item is sufficient
    // for the current catalog, as all items are keyed by a unique folder ID.
    const location = await get("item/thumbnail", { id: item.id });
    if (typeof location !== "string") throw new Error("Eagle 未返回本地素材位置");
    const file = location.startsWith("file:") ? fileURLToPath(location) : location;
    const folder = path.dirname(file);
    const root = path.dirname(folder);
    if (!path.isAbsolute(file) || path.resolve(file) !== file || path.basename(folder) !== item.id + ".info" ||
        path.basename(root) !== "images" || !/\.library$/i.test(path.dirname(root))) {
      throw new Error("Eagle 返回的原件路径与素材标识不匹配");
    }
    return root;
  }
  async function select(branch, leaves) {
    const tree = await get("folder/list");
    if (!Array.isArray(tree)) throw new Error("Eagle 分类列表无效");
    const lineage = [];
    let level = descendants(tree);
    for (const names of branch) {
      const node = unique(level, names);
      lineage.push(node.id);
      level = node.children || [];
    }
    const groups = [];
    const used = new Set();
    for (const name of leaves) {
      const leaf = unique(level, [name]);
      const data = [];
      for (const folder of descendants([leaf])) {
        lineage.push(folder.id);
        for (const item of await items(folder)) {
          if (used.has(item.id)) throw new Error(`Eagle 素材「${item.name}」重复出现在多个分类中，请核对`);
          used.add(item.id);
          data.push(item);
        }
      }
      if (!data.length) throw new Error(`Eagle「${name}」没有素材，请先补齐`);
      groups.push(data);
    }
    const all = groups.flat();
    const anchor = all.find(item => /^(jpg|jpeg|heic|png|webp)$/i.test(item.ext)) || all[0];
    const root = await imagesRoot(anchor);
    const fingerprint = JSON.stringify([root, lineage, groups]);
    return { root, groups, fingerprint };
  }
  async function read({ branch, leaves, progress }) {
    const snapshot = await select(branch, leaves);
    const files = [];
    let current = 0;
    const total = snapshot.groups.reduce((count, group) => count + group.length, 0);
    for (const group of snapshot.groups) {
      const resolved = [];
      for (const item of group) {
        check();
        resolved.push(await resolveOriginal(snapshot.root, item));
        progress?.(++current, total);
      }
      files.push(resolved);
    }
    return {
      files,
      async verify() {
        const latest = await select(branch, leaves);
        if (latest.fingerprint !== snapshot.fingerprint) throw new Error("归集期间 Eagle 素材库或分类发生变化，请重新交付");
      },
    };
  }
  return { read };
}
