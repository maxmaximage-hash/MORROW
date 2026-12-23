import { constants, createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { LIVE_PHOTO_PACKAGE_LIMIT, readLivePhotoPackage, staticJpegBytes } from "../modules/shared/media/live-photo-package.mjs";

const metadata = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PFVideoComplementMetadataVersionKey</key>
  <string>1</string>
</dict>
</plist>
`);

async function readOriginal(sourcePath) {
  if (!path.isAbsolute(sourcePath) || !/\.(livp|libp)$/i.test(sourcePath)) throw new Error("请选择已归集的 Live 原包");
  const file = await fs.open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error("Live 原包为空、无效或超过 256 MB");
    const buffer = await file.readFile();
    if (buffer.length !== stat.size) throw new Error("Live 原包读取不完整，请重新归集");
    return await readLivePhotoPackage(buffer, { sourceName: sourcePath });
  } finally {
    await file.close();
  }
}

function photoExtension(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    staticJpegBytes(bytes); // Validate the JPEG without trimming the original or its metadata.
    return ".JPG";
  }
  if (bytes.toString("latin1", 4, 8) === "ftyp") {
    const end = bytes.readUInt32BE(0);
    if (end >= 16 && end <= bytes.length) {
      for (let offset = 8; offset + 4 <= end; offset += 4) {
        if (offset !== 12 && /^hei[csxm]$/.test(bytes.toString("latin1", offset, offset + 4))) return ".HEIC";
      }
    }
  }
  throw new Error("iPhone 实况照片需要 JPEG 或 HEIC 原图");
}

async function writeVerified(filePath, bytes) {
  await fs.writeFile(filePath, bytes, { flag: "wx", mode: 0o600 });
  let offset = 0;
  for await (const chunk of createReadStream(filePath)) {
    if (!chunk.equals(bytes.subarray(offset, offset + chunk.length))) throw new Error("实况照片写入校验失败");
    offset += chunk.length;
  }
  if (offset !== bytes.length) throw new Error("实况照片写入不完整");
}

// A Finder Live Photo bundle is a directory, not a renamed ZIP. Always keep
// the original media bytes, including the Apple identifiers and audio track.
export async function writeIphoneLivePackage(sourcePath, targetPath) {
  const { name, ext } = path.parse(targetPath);
  if (!path.isAbsolute(targetPath) || ext.toLowerCase() !== ".pvt" || name.startsWith(".")) {
    throw new Error("iPhone 实况照片目标路径无效");
  }
  const { posterBuffer, videoBuffer } = await readOriginal(sourcePath);
  const photoPath = path.join(targetPath, name + photoExtension(posterBuffer));
  const videoPath = path.join(targetPath, name + ".MOV");
  const metadataPath = path.join(targetPath, "metadata.plist");
  if (videoBuffer.toString("latin1", 4, 12) !== "ftypqt  " ||
      !videoBuffer.includes("moov") || !videoBuffer.includes("mdat") || !videoBuffer.includes("vide")) {
    throw new Error("iPhone 实况照片需要完整的 QuickTime MOV 原片");
  }

  // Only clean up a directory we created. A pre-existing package is untouched.
  await fs.mkdir(targetPath, { mode: 0o700 });
  try {
    await writeVerified(photoPath, posterBuffer);
    await writeVerified(videoPath, videoBuffer);
    await writeVerified(metadataPath, metadata);
    return { packagePath: targetPath, photoPath, videoPath, metadataPath };
  } catch (error) {
    await fs.rm(targetPath, { recursive: true, force: true });
    throw error;
  }
}
