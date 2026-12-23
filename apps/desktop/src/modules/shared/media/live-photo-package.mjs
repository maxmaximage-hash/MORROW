import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { crc32, deflateRaw, inflateRaw } from "node:zlib";

const execFileAsync = promisify(execFile);
const deflateRawAsync = promisify(deflateRaw);
const inflateRawAsync = promisify(inflateRaw);
export const LIVE_PHOTO_PACKAGE_LIMIT = 256 * 1024 * 1024;
const expandedLimit = 512 * 1024 * 1024;
const entryLimit = 128;
const imageExtension = /\.(?:jpe?g|png|heic|heif|webp|tiff?)$/i;
const videoExtension = /\.(?:mov|mp4|m4v)$/i;
const packageExtension = /\.(?:livp|libp)$/i;

function invalid(message) { throw new Error(`Live Photo 包无效：${message}`); }

export function livePhotoOriginalExtension(sourceName) {
  const extension = path.extname(String(sourceName || ""));
  return packageExtension.test(extension) ? extension : ".livp";
}

// A phone can append motion data even to the JPEG member of a Live package.
// Skip length-prefixed segments (including EXIF thumbnails) and escaped scan
// bytes to find the outer EOI without decoding or re-encoding the photograph.
export function staticJpegBytes(jpeg) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) invalid("静态照片不是 JPEG");
  let cursor = 2;
  while (cursor < jpeg.length) {
    cursor = jpeg.indexOf(0xff, cursor);
    if (cursor < 0) break;
    while (jpeg[cursor] === 0xff) cursor++;
    const marker = jpeg[cursor++];
    if (marker === 0xd9) return jpeg.subarray(0, cursor);
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (cursor + 2 > jpeg.length) break;
    const length = jpeg.readUInt16BE(cursor);
    if (length < 2) break;
    cursor += length;
  }
  invalid("静态 JPEG 照片不完整");
}

/**
 * LIVP is a ZIP container holding one still photo and its paired movie. Read
 * only in memory, never extract archive paths to disk. Extension is a hint;
 * ZIP structure, lengths, compression and CRC are validated independently.
 */
function readDirectory(buffer, sourceName) {
  const namedLive = packageExtension.test(sourceName);
  const zipped = Buffer.isBuffer(buffer) && buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
  if (!zipped) {
    if (namedLive) invalid("未找到完整的图片与动态视频结构");
    return null;
  }
  if (buffer.length > LIVE_PHOTO_PACKAGE_LIMIT) invalid("文件超过 256 MB，请选择较小的 Live Photo");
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
    entries.push({ name, method, crc, compressedBytes, bytes, dataOffset, localOffset, flags, centralHeader: cursor });
    cursor = next;
  }
  if (cursor !== end) invalid("压缩包索引长度不一致");
  const media = entries.filter((entry) => !entry.name.endsWith("/") && !entry.name.startsWith("__MACOSX/") && !path.posix.basename(entry.name).startsWith("."));
  const images = media.filter((entry) => imageExtension.test(entry.name));
  const movies = media.filter((entry) => videoExtension.test(entry.name));
  if (images.length !== 1 || movies.length !== 1) invalid("需要且只能包含一张照片和一个动态视频");
  if (!images[0].bytes || !movies[0].bytes) invalid("图片或视频内容为空");
  return { entries, poster: images[0], movie: movies[0], centralOffset, end, expanded };
}

async function decode(buffer, entry) {
  const compressed = buffer.subarray(entry.dataOffset, entry.dataOffset + entry.compressedBytes);
  let content;
  try { content = entry.method === 0 ? compressed : await inflateRawAsync(compressed, { maxOutputLength: entry.bytes || 1 }); }
  catch { invalid("图片或视频无法解压"); }
  if (content.length !== entry.bytes || crc32(content) !== entry.crc) invalid("图片或视频校验失败");
  return content;
}

export async function readLivePhotoPackage(buffer, { sourceName = "" } = {}) {
  const directory = readDirectory(buffer, sourceName);
  if (!directory) return null;
  const { poster, movie } = directory;
  const [posterBuffer, videoBuffer] = await Promise.all([decode(buffer, poster), decode(buffer, movie)]);
  return { posterBuffer, videoBuffer, posterName: poster.name, videoName: movie.name, extension: livePhotoOriginalExtension(sourceName) };
}

// Streamed ZIP members can store the CRC and sizes after their payload, with
// or without a signature. Check these fields before changing any offsets.
function checksumOffset(buffer, entry, limit) {
  const end = entry.dataOffset + entry.compressedBytes;
  if (end > limit) invalid("文件内容重叠");
  const expected = buffer.subarray(entry.centralHeader + 16, entry.centralHeader + 28);
  if (!(entry.flags & 8)) {
    if (!buffer.subarray(entry.localOffset + 14, entry.localOffset + 26).equals(expected)) invalid("文件头校验失败");
    return entry.localOffset + 14;
  }
  if (end + 16 <= limit && buffer.readUInt32LE(end) === 0x08074b50 && buffer.subarray(end + 4, end + 16).equals(expected)) return end + 4;
  if (end + 12 <= limit && buffer.subarray(end, end + 12).equals(expected)) return end;
  invalid("文件数据描述符损坏");
}

function posterFormat(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  if (bytes.toString("latin1", 4, 8) === "ftyp" && /^(?:he[iv][csxm]|m[is]f1)$/.test(bytes.toString("latin1", 8, 12))) return "heif";
  if (bytes.toString("hex", 0, 8) === "89504e470d0a1a0a") return "png";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (["49492a00", "4d4d002a"].includes(bytes.toString("hex", 0, 4))) return "tiff";
  invalid("无法识别封面格式");
}

// Keep the movie (including audio), sidecars, names, order and ZIP metadata
// byte-for-byte. Only the photo payload, its checksums and affected offsets move.
export async function replaceLivePhotoPoster(buffer, newPoster, { sourceName = "" } = {}) {
  const directory = readDirectory(buffer, sourceName);
  if (!directory) invalid("未找到完整的图片与动态视频结构");
  const { entries, poster, centralOffset, end, expanded } = directory;
  if (!Buffer.isBuffer(newPoster) || !newPoster.length) invalid("新封面为空");
  if (expanded - poster.bytes + newPoster.length > expandedLimit) invalid("解包后内容超过 512 MB");
  const ordered = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  let posterChecksum;
  for (const [index, entry] of ordered.entries()) {
    const checksum = checksumOffset(buffer, entry, ordered[index + 1]?.localOffset ?? centralOffset);
    const bytes = await decode(buffer, entry);
    if (entry === poster) {
      posterChecksum = checksum;
      const format = posterFormat(bytes);
      if (format !== posterFormat(newPoster)) invalid("新封面与原图格式不匹配");
      if (format === "jpeg") staticJpegBytes(newPoster);
    }
  }
  const payload = poster.method === 0 ? newPoster : await deflateRawAsync(newPoster);
  const delta = payload.length - poster.compressedBytes;
  if (buffer.length + delta > LIVE_PHOTO_PACKAGE_LIMIT) invalid("添加水印后文件超过 256 MB");
  const result = Buffer.concat([buffer.subarray(0, poster.dataOffset), payload, buffer.subarray(poster.dataOffset + poster.compressedBytes)]);
  const centralHeader = poster.centralHeader + delta;
  const fields = result.subarray(centralHeader + 16, centralHeader + 28);
  fields.writeUInt32LE(crc32(newPoster), 0);
  fields.writeUInt32LE(payload.length, 4);
  fields.writeUInt32LE(newPoster.length, 8);
  if (poster.flags & 8) {
    fields.copy(result, posterChecksum + delta);
    result.fill(0, poster.localOffset + 14, poster.localOffset + 26);
  } else {
    fields.copy(result, posterChecksum);
  }
  for (const entry of entries) {
    if (entry.localOffset > poster.localOffset) result.writeUInt32LE(entry.localOffset + delta, entry.centralHeader + delta + 42);
  }
  result.writeUInt32LE(centralOffset + delta, end + delta + 16);
  return result;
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
    if (!converted.length || converted.length > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error("动态预览内容无效");
    return converted;
  } catch (error) {
    throw new Error(error?.killed ? "Live Photo 动态预览生成超时，请重新选择此文件" : "Live Photo 的动态视频无法读取，请确认包内视频完整");
  } finally {
    await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}
