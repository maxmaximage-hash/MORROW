import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";

const execFileAsync = promisify(execFile);
const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const resourcesDirectory = path.join(projectRoot, "assets", "branding");
const sourceFile = path.join(resourcesDirectory, "morrow-app-icon.png");
const icnsFile = path.join(resourcesDirectory, "morrow-app-icon.icns");
const source = await fs.readFile(sourceFile);

const outputs = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];

// Build the bundle icon from the same approved PNG used by the running Dock icon.
const temporaryDirectory = await fs.mkdtemp(path.join(resourcesDirectory, ".morrow-icon-"));
const iconsetDirectory = path.join(temporaryDirectory, "MORROW.iconset");
try {
  await fs.mkdir(iconsetDirectory);
  for (const [name, size] of outputs) {
    await sharp(source).resize(size, size).png().toFile(path.join(iconsetDirectory, name));
  }
  await execFileAsync("/usr/bin/iconutil", ["-c", "icns", iconsetDirectory, "-o", icnsFile]);
} finally {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}

console.log(`MORROW icon generated: ${icnsFile}`);
