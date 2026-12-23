import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { baiduDeliveryFilePart, MOMENTS_DELIVERY_FOLDERS } from "../../shared/moments-delivery-plan.js";
import { buildLivePhoto } from "../../shared/media/build-live-photo.mjs";
import { LIVE_PHOTO_PACKAGE_LIMIT, readLivePhotoPackage } from "../../shared/media/live-photo-package.mjs";

const run = promisify(execFile);
const inspector = fileURLToPath(new URL("../../../../native/bin/morrow-delivery-inspect", import.meta.url));
const [, portraitsFolder, environmentsFolder, , originalsFolder] = MOMENTS_DELIVERY_FOLDERS;
const image = /\.(jpe?g|heic|heif|png|webp|tiff?|gif|bmp|avif|dng|cr[23]|arw|nef|raf|orf|rw2|livp|libp)$/i;
const packageFile = /\.(livp|libp)$/i;
const video = /\.(mov|mp4|m4v)$/i;
const pairable = /\.(jpe?g|heic|heif|mov)$/i;
const key = value => value.normalize("NFC").toLowerCase();
const number = (a, b) => a.localeCompare(b, "zh-Hans", { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function component(value) {
  if (typeof value !== "string" || !value.trim() || /^[.]/.test(value.trim()) || /[\\/\x00-\x1f]/.test(value)) {
    throw new Error("请确认套餐和客户名称，名称中不能有路径分隔符");
  }
  return value.trim().normalize("NFC");
}

async function physicalPath(input, label) {
  if (typeof input !== "string" || !path.isAbsolute(input) || path.resolve(input) === path.parse(input).root) {
    throw new Error(`请先选择${label}`);
  }
  const expected = path.resolve(input);
  const actual = await fs.realpath(expected).catch(() => { throw new Error(`${label}不存在或无法访问，请重新选择`); });
  if (actual.normalize("NFC") !== expected.normalize("NFC")) throw new Error(`${label}不能是符号链接，请选择真实目录或文件`);
  return actual;
}

async function foldersAt(parent) {
  return (await fs.readdir(parent, { withFileTypes: true }))
    .filter(entry => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()));
}

async function matchFolder(root, names) {
  const matches = (await foldersAt(root)).filter(item => names.includes(item.name.normalize("NFC")));
  if (!matches.length) throw new Error(`未找到「${names[0]}」文件夹，请检查交付素材目录和项目分类`);
  if (matches.length !== 1) throw new Error(`存在多个「${names[0]}」文件夹，无法确定素材来源`);
  if (matches[0].isSymbolicLink()) throw new Error(`「${names[0]}」不能是符号链接`);
  return path.join(root, matches[0].name);
}

const datePrefix = /^(?:\d{8}|(?:\d{4}[年._-])?\d{1,2}[月._-]\d{1,2}日?)[ _-]*$/;
const dateFolder = /^[0-9年月日 ._-]+$/;
async function originalFolder(input, customer, check) {
  const root = await physicalPath(input, "客户待修汇总").catch(() => {
    throw new Error("无法打开「客户待修汇总」，请确认 max ssd 990 pro 已连接");
  });
  const matchesName = name => {
    const text = name.normalize("NFC").trim();
    if (!text.endsWith("人物图")) return false;
    const stem = text.slice(0, -3).trim();
    return stem === customer || (stem.endsWith(customer) && datePrefix.test(stem.slice(0, -customer.length)));
  };
  if (matchesName(path.basename(root))) return root;
  const matches = [];
  // Only descend through date buckets, never through another customer's tree.
  async function visit(parent, depth) {
    check();
    for (const entry of await foldersAt(parent)) {
      const full = path.join(parent, entry.name);
      if (matchesName(entry.name)) {
        if (entry.isSymbolicLink()) throw new Error("人物原片文件夹不能是符号链接");
        matches.push(full);
      } else if (depth < 3 && entry.isDirectory() && dateFolder.test(entry.name)) await visit(full, depth + 1);
    }
  }
  await visit(root, 0);
  if (matches.length !== 1) throw new Error(`${matches.length ? "找到多份" : "未找到"}「${customer}人物图」，请核对「客户待修汇总」里的客户名称和日期`);
  return matches[0];
}

async function mediaPaths(folder, check) {
  const files = [];
  async function walk(parent) {
    check();
    for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
      const full = path.join(parent, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`素材中存在符号链接「${entry.name}」，请移除链接或改用原件`);
      if (entry.isDirectory()) {
        if (/\.(library|app|morrow|lrcat|photoslibrary)$/i.test(entry.name)) throw new Error("请选择素材目录，不能包含应用或图库");
        await walk(full);
      } else if (!entry.isFile()) throw new Error(`素材类型不支持「${entry.name}」`);
      else if (!/\.(xmp|aae|dop|json|ini|db)$/i.test(entry.name)) files.push(full);
    }
  }
  await walk(folder);
  return files.sort(number);
}

// The shared adapter supplies already matched, read-only file references.
// Never use a missing or incomplete adapter response to select another client.
async function materialPaths({ materials, materialRoot, packageName, customer }, check) {
  if (materials != null) {
    if (!Array.isArray(materials.portraits) || !Array.isArray(materials.environments) ||
      (materials.customer != null && materials.customer !== customer) ||
      (materials.packageName != null && materials.packageName !== packageName)) throw new Error("共享素材客户、套餐或清单不匹配");
    return [materials.portraits, materials.environments];
  }
  const root = await physicalPath(materialRoot, "交付文件夹");
  const aliases = ["私人订制", "私人定制"];
  const category = await matchFolder(root, aliases.includes(packageName) ? aliases : [packageName]);
  const subject = await matchFolder(category, [customer]);
  const portraits = await mediaPaths(await matchFolder(subject, ["人物图"]), check);
  const environments = await mediaPaths(await matchFolder(subject, ["环境图"]), check);
  return [portraits, environments];
}

async function inspect(files, check, onProgress) {
  const candidates = files.filter(item => !packageFile.test(item.name));
  for (let start = 0; start < candidates.length; start += 48) {
    check();
    const batch = candidates.slice(start, start + 48);
    const { stdout } = await run(inspector, batch.map(item => item.file), { timeout: 60_000, maxBuffer: 1024 * 1024 })
      .catch(error => { throw new Error(error.code === "ENOENT" ? "缺少交付素材检测组件，请使用完整桌面安装版" : "读取交付素材失败，请检查原文件", { cause: error }); });
    const metadata = JSON.parse(stdout);
    for (const [index, entry] of batch.entries()) {
      if (!metadata[index]?.valid) throw new Error(`「${entry.name}」图片或视频无法读取，请检查原文件`);
      entry.identifier = metadata[index].identifier?.trim().toLowerCase();
    }
    onProgress({ label: "正在核对原片及 Live 配对", current: start + batch.length, total: candidates.length });
  }
}

function pairOriginals(files) {
  const paired = new Set();
  const pairs = new Map();
  // A unique Apple identifier survives a rename. Without it use only an
  // unambiguous stem in the same folder. Never override disagreeing ids.
  for (const byId of [true, false]) {
    const groups = new Map();
    for (const file of files) {
      if (paired.has(file) || !pairable.test(file.name)) continue;
      const id = byId ? file.identifier : path.join(path.dirname(file.file), key(path.parse(file.name).name));
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, { photos: [], movies: [] });
      groups.get(id)[file.video ? "movies" : "photos"].push(file);
    }
    for (const { photos, movies } of groups.values()) {
      if (photos.length !== 1 || movies.length !== 1) continue;
      const [photo] = photos, [movie] = movies;
      if (photo.identifier && movie.identifier && photo.identifier !== movie.identifier) continue;
      pairs.set(photo, movie);
      paired.add(photo);
      paired.add(movie);
    }
  }
  return pairs;
}

function outputName(file, pair, used, compatible) {
  const { name, ext } = path.parse(file.name);
  const extension = pair ? ".livp" : ext;
  const base = compatible ? baiduDeliveryFilePart(name, "照片") : name;
  let n = 1;
  for (;;) {
    const suffix = n === 1 ? "" : `-${n}`;
    let stem = base;
    while (Buffer.byteLength(stem + suffix + extension) > 255) stem = Array.from(stem).slice(0, -1).join("");
    const relative = `${file.folder}/${stem}${suffix}${extension}`;
    if (!used.has(key(relative))) {
      used.add(key(relative));
      return relative;
    }
    n++;
  }
}

function assertSame(file, stat) {
  const old = file.stat;
  if (!stat.isFile() || stat.ino !== old.ino || stat.dev !== old.dev || stat.size !== old.size || stat.mtimeMs !== old.mtimeMs) {
    throw new Error(`交付过程中「${file.name}」有变动，请重新导出`);
  }
}

async function readBuffer(file) {
  const handle = await fs.open(file.file, fileFlags);
  try {
    assertSame(file, await handle.stat());
    const bytes = await handle.readFile();
    if (bytes.length !== file.stat.size) throw new Error(`「${file.name}」原件读取不完整`);
    assertSame(file, await handle.stat());
    return bytes;
  } finally { await handle.close(); }
}

async function writeFile(task, directory, check) {
  const { file, pair, relativePath } = task;
  const target = path.join(directory, relativePath);
  let bytes = file.stat.size;
  const hash = createHash("sha256");
  if (pair || packageFile.test(file.name)) {
    if (bytes + (pair?.stat.size || 0) > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error(`「${file.name}」Live 原包超过 256 MB`);
    let content = await readBuffer(file);
    if (pair) content = await buildLivePhoto(content, await readBuffer(pair));
    else await readLivePhotoPackage(content, { sourceName: file.name });
    check();
    bytes = content.length;
    hash.update(content);
    await fs.writeFile(target, content, { flag: "wx" });
  } else {
    const source = await fs.open(file.file, fileFlags);
    try {
      assertSame(file, await source.stat());
      const output = await fs.open(target, "wx");
      try {
        for await (const chunk of source.createReadStream({ highWaterMark: 1024 * 1024, autoClose: false })) {
          check();
          hash.update(chunk);
          await output.writeFile(chunk);
        }
      } finally { await output.close(); }
      assertSame(file, await source.stat());
    } finally { await source.close(); }
  }
  const sha256 = hash.digest("hex");
  const verify = createHash("sha256");
  let written = 0;
  for await (const chunk of createReadStream(target, { flags: fileFlags, highWaterMark: 1024 * 1024 })) {
    check();
    written += chunk.length;
    verify.update(chunk);
  }
  if (written !== bytes || verify.digest("hex") !== sha256) throw new Error(`交付文件核验失败「${relativePath}」`);
  return { relativePath, bytes, sha256 };
}

function sourceSnapshot(files) {
  const hash = createHash("sha256");
  for (const { folder, file, stat } of files) {
    hash.update(JSON.stringify([folder, file, stat.dev, stat.ino, stat.size, stat.mtimeMs]));
  }
  return hash.digest("hex");
}

// A retry may reuse a complete local output, but only if both material
// categories and the original photo folder still contain the same sources.
export async function deliverySourceSnapshot({ materials, customer, packageName, originalsRoot, shouldCancel }) {
  const check = () => { if (shouldCancel()) throw new Error("交付输出已取消"); };
  const lists = await materialPaths({ materials, customer, packageName }, check);
  lists.push(await mediaPaths(await originalFolder(originalsRoot, customer, check), check));
  const files = [];
  for (const [i, paths] of lists.entries()) {
    const folder = [portraitsFolder, environmentsFolder, originalsFolder][i];
    for (const input of paths) {
      check();
      const file = await physicalPath(input, folder);
      files.push({ folder, file, stat: await fs.lstat(file) });
    }
  }
  return sourceSnapshot(files);
}

export async function collectDeliveryAssets({
  directory, packageName, customer, materialRoot, originalsRoot, materials, baiduCompatible = false,
  onProgress = () => {}, shouldCancel = () => false, pendingBytes = 0,
}) {
  const check = () => { if (shouldCancel()) throw new Error("交付输出已取消"); };
  check();
  packageName = component(packageName);
  customer = component(customer);
  directory = await physicalPath(directory, "交付暂存目录");
  const targets = [portraitsFolder, environmentsFolder, originalsFolder];
  for (const folder of targets) {
    const target = path.join(directory, folder);
    if (!(await fs.lstat(target)).isDirectory() || (await fs.readdir(target)).length) {
      throw new Error(`「${folder}」不是空的交付暂存目录`);
    }
  }
  onProgress({ label: "正在按套餐和客户匹配交付素材", current: 0, total: 0 });
  const listSources = async () => {
    const sources = await materialPaths({ materialRoot, packageName, customer, materials }, check);
    sources.push(await mediaPaths(await originalFolder(originalsRoot, customer, check), check));
    return sources;
  };
  const sources = await listSources();
  const all = [], seen = new Set(), counts = [];
  for (const [i, paths] of sources.entries()) {
    const folder = targets[i];
    let photos = 0;
    for (const input of paths) {
      check();
      const file = await physicalPath(input, folder);
      const name = path.basename(file);
      if (name.startsWith(".") || (!image.test(name) && !video.test(name))) throw new Error(`「${folder}」包含不支持的文件「${name}」`);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || !stat.size) throw new Error(`「${name}」不是完整的素材文件`);
      if (seen.has(file)) throw new Error(`素材清单中重复引用了「${name}」，请核对交付分类`);
      seen.add(file);
      if (image.test(name)) photos++;
      all.push({ file, name, stat, folder, video: video.test(name) });
    }
    if (!photos) throw new Error(`「${folder}」缺少照片，请先补齐素材`);
    counts.push(photos);
  }
  const space = await fs.statfs(directory);
  const requiredBytes = all.reduce((total, item) => total + item.stat.size, pendingBytes);
  const available = space.bavail * space.bsize;
  if (available < requiredBytes) {
    const gb = bytes => (bytes / 1e9).toFixed(1);
    throw new Error(`下载磁盘空间不足，本次至少需要 ${gb(requiredBytes)} GB，当前可用 ${gb(available)} GB`);
  }
  await inspect(all, check, onProgress);
  const pairs = pairOriginals(all.filter(file => file.folder === originalsFolder));
  const movies = new Set(pairs.values());
  const orphans = all.filter(file => file.folder === originalsFolder && file.video && !movies.has(file));
  const warnings = orphans.length ? [`5 号文件夹有 ${orphans.length} 个未配对视频，已保留独立原件。请核对「${orphans.slice(0, 3).map(file => file.name).join("」「")}」`] : [];
  const used = new Set();
  const tasks = all.filter(file => !movies.has(file)).map(file => {
    const pair = pairs.get(file);
    return { file, pair, relativePath: outputName(file, pair, used, baiduCompatible) };
  });
  const files = new Array(tasks.length);
  let next = 0, current = 0, failure;
  const worker = async () => {
    while (!failure && next < tasks.length) {
      const index = next++;
      try {
        check();
        const task = tasks[index];
        files[index] = await writeFile(task, directory, check);
        onProgress({ label: `正在归集${task.file.folder.slice(2)}`, current: ++current, total: tasks.length });
      } catch (error) { failure ??= error; }
    }
  };
  const large = tasks.some(({ file, pair }) => (pair || packageFile.test(file.name)) && file.stat.size + (pair?.stat.size || 0) > 32 * 1024 * 1024);
  await Promise.all(Array.from({ length: large ? 1 : 3 }, worker));
  if (failure) throw failure;
  check();
  // The Lightroom export may still be running when a large batch starts.
  // Do not treat the initial snapshot as complete if anything has changed.
  const finalSources = await listSources();
  for (const [i, paths] of sources.entries()) {
    if (paths.length !== finalSources[i].length || paths.some((file, j) => file !== finalSources[i][j])) {
      throw new Error(`「${targets[i]}」来源目录发生变化，请等待全部素材就绪后重新导出`);
    }
  }
  for (const file of all) {
    check();
    assertSame(file, await fs.lstat(file.file));
  }
  const [portraits, environments, originals] = counts;
  return { portraits, environments, originals, livePairs: pairs.size, warnings, files, sourceSnapshot: sourceSnapshot(all) };
}
