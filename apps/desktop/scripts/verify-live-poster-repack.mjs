import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { zip } from "./lib/live-photo-fixtures.cjs";
import { readLivePhotoPackage, replaceLivePhotoPoster } from "../src/modules/shared/media/live-photo-package.mjs";

const video = await fs.readFile(new URL("./fixtures/live-photo-synthetic-audio.mov", import.meta.url));
assert.ok(video.includes("soun"));
const still = sharp({ create: { width: 240, height: 320, channels: 3, background: "blue" } });
const original = await still.clone().jpeg().toBuffer();
const mark = Buffer.from('<svg width="120" height="24"><rect width="120" height="24" fill="white" /></svg>');
const replacement = await still.clone().composite([{ input: mark }]).jpeg().toBuffer();
const movie = ["video/IMG.MOV", video];
const photo = bytes => ["image/IMG.JPG", bytes];
const sidecar = ["metadata.plist", Buffer.from("sidecar")];
const folder = ["image/", Buffer.alloc(0)];

// Independent expected archives also check all bytes outside the image, including
// the MOV/AAC, directory entries, sidecars and central offsets after contraction.
for (const pack of [
  bytes => zip([folder, photo(bytes), movie, sidecar]),
  bytes => zip([movie, folder, photo(bytes), sidecar]),
  bytes => zip([sidecar, movie, photo(bytes)]),
]) {
  const input = pack(original);
  const result = await replaceLivePhotoPoster(input, replacement, { sourceName: "01.LIBP" });
  assert.deepEqual(input, pack(original));
  assert.deepEqual(result, pack(replacement));
  assert.deepEqual(await replaceLivePhotoPoster(result, original), input);
  const decoded = await readLivePhotoPackage(result);
  assert.deepEqual(decoded.posterBuffer, replacement);
  assert.deepEqual(decoded.videoBuffer, video);
}

// Construct a ZIP whose final member was streamed by a deflating writer.
function deflated(bytes, descriptor) {
  const compressed = deflateRawSync(bytes);
  const fields = zip([photo(bytes)]).subarray(14, 26);
  fields.writeUInt32LE(compressed.length, 4);
  const data = zip([movie, photo(compressed)]);
  const end = data.length - 22;
  const directory = data.readUInt32LE(end + 16);
  const header = directory + 46 + movie[0].length;
  const local = data.readUInt32LE(header + 42);
  data.writeUInt16LE(8, local + 8);
  data.writeUInt16LE(8, header + 10);
  fields.copy(data, header + 16);
  if (!descriptor) {
    fields.copy(data, local + 14);
    return data;
  }
  data.writeUInt16LE(8, local + 6);
  data.writeUInt16LE(8, header + 8);
  data.fill(0, local + 14, local + 26);
  const signature = descriptor === "signed" ? Buffer.from([0x50, 0x4b, 7, 8]) : Buffer.alloc(0);
  data.writeUInt32LE(directory + signature.length + fields.length, end + 16);
  return Buffer.concat([data.subarray(0, directory), signature, fields, data.subarray(directory)]);
}
for (const descriptor of [null, "signed", "unsigned"]) {
  const source = deflated(original, descriptor);
  assert.deepEqual(await replaceLivePhotoPoster(source, replacement), deflated(replacement, descriptor));
}
const invalidDescriptor = deflated(original, "signed");
invalidDescriptor[invalidDescriptor.readUInt32LE(invalidDescriptor.length - 6) - 1] ^= 1;
await assert.rejects(replaceLivePhotoPoster(invalidDescriptor, replacement), /描述符/);
const input = zip([photo(original), movie, sidecar]);
for (const payload of [original, video, sidecar[1]]) {
  const corrupt = Buffer.from(input);
  corrupt[corrupt.indexOf(payload)] ^= 1;
  await assert.rejects(replaceLivePhotoPoster(corrupt, replacement), /校验失败/);
}
await assert.rejects(replaceLivePhotoPoster(zip([photo(original), movie, ["../x", video]]), replacement), /越界/);
await assert.rejects(replaceLivePhotoPoster(input, await still.clone().png().toBuffer()), /格式不匹配/);
await assert.rejects(replaceLivePhotoPoster(input, original.subarray(0, 16)), /JPEG 照片不完整/);
await assert.rejects(replaceLivePhotoPoster(input, Buffer.alloc(0)), /新封面为空/);
console.log("Live 封面替换检查通过，MOV 与音轨、附属文件、目录和条目顺序均保持原样。");
