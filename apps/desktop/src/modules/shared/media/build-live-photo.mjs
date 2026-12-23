import { crc32 } from "node:zlib";
import { LIVE_PHOTO_PACKAGE_LIMIT, readLivePhotoPackage, staticJpegBytes } from "./live-photo-package.mjs";

// LIVP is a standard two-member ZIP. STORE preserves both files byte for
// byte, including the Apple identifiers, motion audio and any JPEG trailer.
export async function buildLivePhoto(poster, movie) {
  if (poster.length + movie.length > LIVE_PHOTO_PACKAGE_LIMIT) throw new Error("Live 原包超过 256 MB");
  const jpeg = poster[0] === 0xff && poster[1] === 0xd8;
  if (jpeg) staticJpegBytes(poster);
  else if (poster.toString("latin1", 4, 8) !== "ftyp" || !/^(?:he[iv][csxm]|m[is]f1)$/.test(poster.toString("latin1", 8, 12))) {
    throw new Error("Live 封面需要完整的 JPEG 或 HEIC 原件");
  }
  const local = [], directory = [];
  let offset = 0;
  for (const [filename, bytes] of [[jpeg ? "IMG.JPG" : "IMG.HEIC", poster], ["IMG.MOV", movie]]) {
    const name = Buffer.from(filename);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // DOS epoch, 1980-01-01
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, bytes);
    directory.push(entry, name);
    offset += header.length + name.length + bytes.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  const archive = Buffer.concat([...local, index, end]);
  const pair = await readLivePhotoPackage(archive, { sourceName: ".livp" });
  if (!pair.posterBuffer.equals(poster) || !pair.videoBuffer.equals(movie)) throw new Error("Live 原件核验失败");
  return archive;
}
