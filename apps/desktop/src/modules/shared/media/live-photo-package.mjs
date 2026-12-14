import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

const execFileAsync = promisify(execFile);
const inflateRawAsync = promisify(inflateRaw);
const packageLimit = 256 * 1024 * 1024;
const expandedLimit = 512 * 1024 * 1024;
const entryLimit = 128;
const imageExtension = /\.(?:jpe?g|png|heic|heif|webp|tiff?)$/i;
const videoExtension = /\.(?:mov|mp4|m4v)$/i;
const packageExtension = /\.(?:livp|libp)$/i;

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function invalid(message) { throw new Error(`Live Photo 包无效：${message}`); }

export function livePhotoOriginalExtension(sourceName) {
  const extension = path.extname(String(sourceName || ""));
  return packageExtension.test(extension) ? extension : ".livp";
}

/**
 * LIVP is a ZIP container holding one still photo and its paired movie. Read
 * only in memory, never extract archive paths to disk. Extension is a hint;
 * ZIP structure, lengths, compression and CRC are validated independently.
 */
export async function readLivePhotoPackage(buffer, { sourceName = "" } = {}) {
  const namedLive = packageExtension.test(sourceName);
  const zipped = Buffer.isBuffer(buffer) && buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
  if (!zipped) {
    if (namedLive) invalid("未找到完整的图片与动态视频结构");
    return null;
  }
  if (buffer.length > packageLimit) invalid("文件超过 256 MB，请选择较小的 Live Photo");
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50 && offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) { end = offset; break; }
  }
  if (end < 0) invalid("压缩包不完整");
  const count = buffer.readUInt16LE(end + 10);
  const centralBytes = buffer.readUInt32LE(end + 12);
  const centralOffset = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6) || buffer.readUInt16LE(end + 8) !== count) invalid("不支持分卷压缩包");
  if (!count || count > entryLimit || centralOffset === 0xffffffff || centralBytes === 0xffffffff) invalid("压缩包条目数量或格式不受支持");
  if (centralOffset + centralBytes !== end) invalid("压缩包索引不完整");
  const entries = [];
  const names = new Set();
  let cursor = centralOffset;
  let expanded = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) invalid("压缩包索引损坏");
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedBytes = buffer.readUInt32LE(cursor + 20);
    const bytes = buffer.readUInt32LE(cursor + 24);
    const nameBytes = buffer.readUInt16LE(cursor + 28);
    const extraBytes = buffer.readUInt16LE(cursor + 30);
    const commentBytes = buffer.readUInt16LE(cursor + 32);
    const startDisk = buffer.readUInt16LE(cursor + 34);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameBytes + extraBytes + commentBytes;
    if (!nameBytes || next > end) invalid("文件名或索引损坏");
    const nameBuffer = buffer.subarray(cursor + 46, cursor + 46 + nameBytes);
    const name = nameBuffer.toString("utf8");
    if (name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").includes("..")) invalid("文件路径越界");
    if (names.has(name)) invalid("存在重复文件名");
    names.add(name);
    if (flags & 0x41 || startDisk || ![0, 8].includes(method) || ((externalAttributes >>> 16) & 0xf000) === 0xa000) invalid("不支持加密、链接或此压缩格式");
    if (bytes === 0xffffffff || compressedBytes === 0xffffffff || localOffset === 0xffffffff) invalid("不支持 ZIP64 格式");
    expanded += bytes;
    if (expanded > expandedLimit) invalid("解包后内容超过 512 MB");
    if (localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) invalid("文件内容索引越界");
    const localNameBytes = buffer.readUInt16LE(localOffset + 26);
    const localExtraBytes = buffer.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameBytes + localExtraBytes;
    if (dataOffset + compressedBytes > centralOffset || buffer.readUInt16LE(localOffset + 6) !== flags || buffer.readUInt16LE(localOffset + 8) !== method || !buffer.subarray(localOffset + 30, localOffset + 30 + localNameBytes).equals(nameBuffer)) invalid("文件头与索引不一致");
    entries.push({ name, method, crc, compressedBytes, bytes, dataOffset });
    cursor = next;
  }
  if (cursor !== end) invalid("压缩包索引长度不一致");
  const media = entries.filter((entry) => !entry.name.endsWith("/") && !entry.name.startsWith("__MACOSX/") && !path.posix.basename(entry.name).startsWith("."));
  const images = media.filter((entry) => imageExtension.test(entry.name));
  const movies = media.filter((entry) => videoExtension.test(entry.name));
  if (images.length !== 1 || movies.length !== 1) invalid("需要且只能包含一张照片和一个动态视频");
  async function decode(entry) {
    if (!entry.bytes) invalid("图片或视频内容为空");
    const compressed = buffer.subarray(entry.dataOffset, entry.dataOffset + entry.compressedBytes);
    let content;
    try { content = entry.method === 0 ? compressed : await inflateRawAsync(compressed, { maxOutputLength: entry.bytes }); }
    catch { invalid("图片或视频无法解压"); }
    if (content.length !== entry.bytes || crc32(content) !== entry.crc) invalid("图片或视频校验失败");
    return content;
  }
  const [posterBuffer, videoBuffer] = await Promise.all([decode(images[0]), decode(movies[0])]);
  return { posterBuffer, videoBuffer, posterName: images[0].name, videoName: movies[0].name, extension: livePhotoOriginalExtension(sourceName) };
}

/** A browser-only derivative: the original ZIP and its two members stay intact. */
export async function createLivePhotoVideoPreview(videoBuffer, videoName) {
  if (process.platform !== "darwin") throw new Error("Live Photo 动态预览需要 macOS 媒体组件");
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-live-photo-"));
  const source = path.join(temporary, `motion${path.extname(videoName).toLowerCase()}`);
  const target = path.join(temporary, "preview.mp4");
  try {
    await fs.writeFile(source, videoBuffer);
    await execFileAsync("/usr/bin/avconvert", ["--source", source, "--preset", "Preset1920x1080", "--output", target, "--replace"], { timeout: 60_000, maxBuffer: 1024 * 1024 });
    const converted = await fs.readFile(target);
    if (!converted.length || converted.length > packageLimit) throw new Error("动态预览内容无效");
    return converted;
  } catch (error) {
    throw new Error(error?.killed ? "Live Photo 动态预览生成超时，请重新选择此文件" : "Live Photo 的动态视频无法读取，请确认包内视频完整");
  } finally {
    await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}
