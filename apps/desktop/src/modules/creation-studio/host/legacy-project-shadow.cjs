const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

function safeFileName(value) {
  return String(value || "asset").replace(/[^a-zA-Z0-9._-]/g, "-");
}

function extensionFromDataUrl(value) {
  const mime = String(value || "").match(/^data:image\/([a-zA-Z0-9.+-]+);base64,/i)?.[1]?.toLowerCase();
  if (mime === "png") return ".png";
  if (mime === "webp") return ".webp";
  if (mime === "gif") return ".gif";
  if (mime === "avif") return ".avif";
  if (mime === "heic" || mime === "heif") return `.${mime}`;
  return ".jpg";
}

const shadowIndexFileName = "project.index.json";

async function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.next-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  try {
    await fs.writeFile(temporaryPath, JSON.stringify(value), { flag: "wx" });
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

async function readCachedShadow(cacheDirectory) {
  try {
    const cached = JSON.parse(await fs.readFile(path.join(cacheDirectory, shadowIndexFileName), "utf8"));
    if (cached?.__morrowLegacyShadow?.cacheVersion !== 1) return null;
    cached.__morrowLegacyShadow = { ...cached.__morrowLegacyShadow, cacheHit: true };
    return cached;
  } catch {
    return null;
  }
}

async function materializeDataUrl(value, directory, stem, assets) {
  const match = String(value || "").match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/);
  if (!match) return value;
  const binary = Buffer.from(match[1], "base64");
  const digest = crypto.createHash("sha256").update(binary).digest("hex");
  const fileName = `${safeFileName(stem)}-${digest.slice(0, 16)}${extensionFromDataUrl(value)}`;
  const outputPath = path.join(directory, fileName);
  try {
    await fs.access(outputPath);
  } catch {
    const temporaryPath = path.join(directory, `.${fileName}.next-${process.pid}-${crypto.randomBytes(3).toString("hex")}`);
    try {
      await fs.writeFile(temporaryPath, binary, { flag: "wx" });
      await fs.rename(temporaryPath, outputPath);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    } finally {
      await fs.unlink(temporaryPath).catch(() => {});
    }
  }
  assets.push(fileName);
  return `__MORROW_LEGACY_ASSET__/${fileName}`;
}

async function externalizeProject(sourcePath, cacheDirectory) {
  const cached = await readCachedShadow(cacheDirectory);
  if (cached) return cached;
  const source = await fs.readFile(sourcePath, "utf8");
  const project = JSON.parse(source);
  const assets = [];
  await fs.mkdir(cacheDirectory, { recursive: true });
  if (project.profile && typeof project.profile === "object") {
    for (const field of ["avatar", "avatarOriginal", "cover", "coverOriginal"]) {
      project.profile[field] = await materializeDataUrl(project.profile[field], cacheDirectory, `profile-${field}`, assets);
    }
  }
  for (const [postIndex, post] of (Array.isArray(project.posts) ? project.posts : []).entries()) {
    for (const [imageIndex, image] of (Array.isArray(post?.images) ? post.images : []).entries()) {
      if (!image || typeof image !== "object") continue;
      image.src = await materializeDataUrl(image.src, cacheDirectory, `post-${postIndex + 1}-${imageIndex + 1}`, assets);
      image.thumbSrc = await materializeDataUrl(image.thumbSrc, cacheDirectory, `post-${postIndex + 1}-${imageIndex + 1}-thumb`, assets);
    }
  }
  project.__morrowLegacyShadow = { assetCount: assets.length, cacheVersion: 1, cacheHit: false };
  await writeJsonAtomic(path.join(cacheDirectory, shadowIndexFileName), project);
  return project;
}

function projectSummary(project) {
  return {
    projectId: String(project?.projectId || ""),
    projectName: String(project?.projectName || "未命名项目"),
    nickname: String(project?.profile?.nickname || ""),
    postCount: Array.isArray(project?.posts) ? project.posts.length : 0,
    updatedAt: String(project?.updatedAt || project?.createdAt || ""),
  };
}

async function main() {
  const [sourcePath, cacheDirectory, mode = "open"] = process.argv.slice(2);
  if (!sourcePath || !cacheDirectory) throw new Error("Missing source or cache directory");
  if (mode === "summary") {
    const source = await fs.readFile(sourcePath, "utf8");
    process.stdout.write(JSON.stringify(projectSummary(JSON.parse(source))));
    return;
  }
  process.stdout.write(JSON.stringify(await externalizeProject(sourcePath, cacheDirectory)));
}

main().catch((error) => {
  process.stderr.write(error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
