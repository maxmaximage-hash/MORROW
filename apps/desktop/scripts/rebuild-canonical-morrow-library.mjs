import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { persistMomentsProjectAssets, projectContainsPersistedBase64, projectImageCount } from "../src/modules/creation-studio/host/moments-project-assets.mjs";
import { storeLibraryImageBuffer } from "../src/modules/shared/media/library-image-store.mjs";

const sourceLibrary = path.resolve(process.argv[2] || "");
const targetLibrary = path.resolve(process.argv[3] || "");
const execute = process.argv.includes("--execute");
const expectedWhitegourdHash = "c24b4ff0815749dac4d7dcb2d6542677b56eb4786888670065532a2cef99b5a7";
const whitegourdProjectId = "150424af-7fea-40bf-b87d-501965acbaa5";
const contentPostId = "plan-1785003096906";
const contentAssetId = "asset-1785003510207-d6qbk";
const expectedCounts = [4, 2, 4, 6, 3, 6, 6, 3, 4, 2, 6, 9];
const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

if (!sourceLibrary.endsWith(".library") || !targetLibrary.endsWith(".library")) throw new Error("source and target must be explicit .library paths");
if (sourceLibrary === targetLibrary) throw new Error("source and target Library must differ");
if (await fs.stat(targetLibrary).catch(() => null)) throw new Error(`target already exists: ${targetLibrary}`);

const whitegourdPath = path.join(sourceLibrary, "records", "creation", "moments", "白瓜", "白瓜-朋友圈搭建方案.json");
const libraryRecordPath = path.join(sourceLibrary, "records", "library.json");
const whitegourdBuffer = await fs.readFile(whitegourdPath);
if (digest(whitegourdBuffer) !== expectedWhitegourdHash) throw new Error("白瓜 SHA-256 与授权基线不一致");
const whitegourd = JSON.parse(whitegourdBuffer.toString("utf8"));
if (whitegourd.projectId !== whitegourdProjectId || whitegourd.posts?.length !== 12 || projectImageCount(whitegourd) !== 55) throw new Error("白瓜项目唯一性校验失败");
if (JSON.stringify(whitegourd.posts.map((post) => post.images?.length || 0)) !== JSON.stringify(expectedCounts)) throw new Error("白瓜图片排序计数不一致");

const sourceState = JSON.parse(await fs.readFile(libraryRecordPath, "utf8"));
const contentPosts = (sourceState.planner?.posts || []).filter((post) => post.id === contentPostId && (post.date === "2026-07-26" || post.scheduleSnapshot?.date === "2026-07-26"));
const contentAssets = (sourceState.planner?.assets || []).filter((asset) => asset.id === contentAssetId);
if (contentPosts.length !== 1 || contentAssets.length !== 1 || contentPosts[0].assetId !== contentAssetId) throw new Error("2026-07-26 白名单记录不再唯一");
if ((sourceState.planner?.posts || []).filter((post) => post.date === "2026-07-26" || post.scheduleSnapshot?.date === "2026-07-26").length !== 1) throw new Error("2026-07-26 存在多条内容，禁止重建");

const stage = path.join(path.dirname(targetLibrary), `.MORROW.staging-${process.pid}-${crypto.randomBytes(4).toString("hex")}.library`);
const summary = {
  sourceLibrary,
  targetLibrary,
  whitegourd: { projectId: whitegourdProjectId, sha256: expectedWhitegourdHash, posts: 12, images: 55, counts: expectedCounts },
  content: { postId: contentPostId, assetId: contentAssetId, images: contentAssets[0].images?.length || 0 },
};
if (!execute) {
  console.log(JSON.stringify({ ...summary, execute: false }, null, 2));
  process.exit(0);
}

try {
  const directories = [
    "assets/sha256", "assets/watermarks", "derivatives/thumbnails", "derivatives/preview-cache",
    "records/creation/moments", "records/creation/chats", "records/people", "records/revisions",
    "records/publish-history", "indexes", "exports/phone-screenshots", "exports/发布文件夹",
    "backups", "external-sources", "locks", ".runtime/publish-staging",
  ];
  await Promise.all(directories.map((relative) => fs.mkdir(path.join(stage, relative), { recursive: true })));
  const createdAt = new Date().toISOString();
  const manifest = {
    format: "morrow-library",
    schemaVersion: 5,
    libraryId: crypto.randomUUID(),
    name: "MORROW",
    createdAt,
    updatedAt: createdAt,
    application: "MORROW",
    revision: 0,
    canonicalAssetSchemaVersion: 1,
    whitelist: { momentsProjectIds: [whitegourdProjectId], contentPostIds: [contentPostId] },
  };
  await fs.writeFile(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });

  const { project: canonicalWhitegourd } = await persistMomentsProjectAssets(whitegourd, { libraryDirectory: stage });
  if (projectContainsPersistedBase64(canonicalWhitegourd) || projectImageCount(canonicalWhitegourd) !== 55) throw new Error("白瓜 canonical 转换失败");
  const targetWhitegourdPath = path.join(stage, "records", "creation", "moments", "白瓜", "白瓜-朋友圈搭建方案.json");
  await fs.mkdir(path.dirname(targetWhitegourdPath), { recursive: true });
  await fs.writeFile(targetWhitegourdPath, JSON.stringify(canonicalWhitegourd, null, 2), { flag: "wx" });

  const canonicalAsset = structuredClone(contentAssets[0]);
  const canonicalImages = [];
  const canonicalMediaFiles = [];
  for (const source of contentAssets[0].images || []) {
    const fileName = path.basename(decodeURIComponent(String(source).split("/").at(-1) || ""));
    const sourcePath = path.join(sourceLibrary, "assets", "sha256", fileName);
    const sourceBuffer = await fs.readFile(sourcePath);
    const asset = await storeLibraryImageBuffer({
      libraryDirectory: stage,
      buffer: sourceBuffer,
      kind: "content",
      provenance: { sourceId: "morrow.library.rebuild.v1", fingerprint: digest(sourceBuffer) },
    });
    const storedName = `${asset.hash}.jpg`;
    canonicalImages.push(`/api/morrow/media/${storedName}`);
    canonicalMediaFiles.push(storedName);
  }
  if (canonicalImages.length !== 9) throw new Error("2026-07-26 图片引用不完整");
  canonicalAsset.images = canonicalImages;
  canonicalAsset.mediaFiles = canonicalMediaFiles;
  const canonicalPost = structuredClone(contentPosts[0]);
  canonicalPost.mediaFiles = canonicalMediaFiles;
  if (canonicalPost.scheduleSnapshot?.images) canonicalPost.scheduleSnapshot.images = canonicalImages;
  if (canonicalPost.scheduleSnapshot?.mediaFiles) canonicalPost.scheduleSnapshot.mediaFiles = canonicalMediaFiles;
  const canonicalState = {
    profile: { nickname: "", avatar: "", avatarOriginal: "", cover: "", coverOriginal: "", signature: "" },
    theme: "light",
    watermark: { schemaVersion: 1, previewEnabled: false, settings: {}, presets: [], exportSettings: {} },
    planner: {
      posts: [canonicalPost],
      assets: [canonicalAsset],
      tags: [...new Set(canonicalAsset.tags || [])],
      templates: [],
      publishEvents: [],
      selectedId: canonicalPost.id,
      selectedDate: "2026-07-26",
      managerMonth: "2026-07",
      planningEndDate: "2026-07-26",
    },
    savedAt: createdAt,
  };
  const stateText = JSON.stringify(canonicalState, null, 2);
  if (/data:image\//.test(stateText)) throw new Error("Library state 仍含 Base64");
  await fs.writeFile(path.join(stage, "records", "library.json"), stateText, { flag: "wx" });
  await fs.writeFile(path.join(stage, "records", "publish-history", "events.json"), "[]\n", { flag: "wx" });
  await fs.writeFile(path.join(stage, "records", "operation-log.ndjson"), `${JSON.stringify({ type: "canonical-rebuild", at: createdAt, whitelist: manifest.whitelist })}\n`, { flag: "wx" });
  await fs.writeFile(path.join(stage, "records", "media-retention.json"), "{}\n", { flag: "wx" });

  const allJsonFiles = [];
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filePath);
      else if (entry.isFile() && /\.(?:json|ndjson)$/.test(entry.name)) allJsonFiles.push(filePath);
    }
  }
  await visit(stage);
  for (const filePath of allJsonFiles) {
    const text = await fs.readFile(filePath, "utf8");
    if (/data:image\//.test(text)) throw new Error(`Base64 remained in ${path.relative(stage, filePath)}`);
  }
  const index = JSON.parse(await fs.readFile(path.join(stage, "assets", "index.json"), "utf8"));
  const uniqueAssets = Object.keys(index.assets || {}).length;
  if (uniqueAssets < 9) throw new Error("canonical asset index is incomplete");
  await fs.rename(stage, targetLibrary);
  console.log(JSON.stringify({
    ...summary,
    execute: true,
    libraryId: manifest.libraryId,
    uniqueAssets,
    contentImages: canonicalImages.length,
    whitegourdJsonBytes: (await fs.stat(targetWhitegourdPath.replace(stage, targetLibrary))).size,
    libraryRecordBytes: (await fs.stat(path.join(targetLibrary, "records", "library.json"))).size,
    manifestSha256: digest(await fs.readFile(path.join(targetLibrary, "manifest.json"))),
  }, null, 2));
} catch (error) {
  await fs.rm(stage, { recursive: true, force: true });
  throw error;
}
