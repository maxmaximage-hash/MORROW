// Synthetic, non-user test media. The checked-in 1.5 second H.264 MOV was made with:
// ffmpeg -f lavfi -i color=c=0x1683c4:s=320x480:r=12:d=1.5 \
//   -vf drawbox=x=40:y=80:w=110:h=110:color=yellow:t=fill \
//   -c:v libx264 -pix_fmt yuv420p -movflags +faststart live-photo-synthetic-motion.mov
// The quiet audio variant adds a synthetic AAC track for playback checks:
// ffmpeg -i live-photo-synthetic-motion.mov -f lavfi -i sine=frequency=330:duration=1.5:sample_rate=44100 \
//   -af volume=0.125,afade=t=in:d=0.05,afade=t=out:st=1.45:d=0.05 -c:v copy -c:a aac -b:a 32k \
//   -map_metadata -1 -movflags +faststart live-photo-synthetic-audio.mov
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Ordinary ZIP STORE records, including the central directory. No platform ZIP
// executable, external media, or application fixture stubs are needed at runtime.
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [filename, bytes] of entries) {
    const name = Buffer.from(filename), header = Buffer.alloc(30), directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc32(bytes), 16); directory.writeUInt32LE(bytes.length, 20); directory.writeUInt32LE(bytes.length, 24); directory.writeUInt16LE(name.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, name, bytes); central.push(directory, name); offset += header.length + name.length + bytes.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

async function createLivePhotoFixtures(directory, { audio = false } = {}) {
  await fs.mkdir(directory, { recursive: true });
  const poster = await sharp({ create: { width: 320, height: 480, channels: 3, background: '#1683c4' } }).jpeg({ quality: 95 }).toBuffer();
  const motion = await fs.readFile(path.join(__dirname, audio ? '../fixtures/live-photo-synthetic-audio.mov' : '../fixtures/live-photo-synthetic-motion.mov'));
  const packageBytes = zip([['photo/PHOTO.JPG', poster], ['motion/PHOTO.MOV', motion]]);
  const fixtures = {
    livp: { path: path.join(directory, '合成动态照片.livp'), bytes: packageBytes },
    libp: { path: path.join(directory, '兼容动态照片.libp'), bytes: packageBytes },
    jpeg: { path: path.join(directory, '普通照片.jpg'), bytes: poster },
    broken: { path: path.join(directory, '损坏动态照片.livp'), bytes: Buffer.from('Not a Live Photo package') },
  };
  await Promise.all(Object.values(fixtures).map(({ path: filePath, bytes }) => fs.writeFile(filePath, bytes)));
  return fixtures;
}

module.exports = { createLivePhotoFixtures, zip };
