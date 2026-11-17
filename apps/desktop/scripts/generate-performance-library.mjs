import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(scriptDirectory);
const dataRoot = path.join(process.env.HOME || "/Users/max", "引力环球", "软件开发中台", "MORROW", "data");
const args = new Map(process.argv.slice(2).map((value) => {
  const [key, raw = ""] = value.replace(/^--/, "").split("=");
  return [key, raw];
}));
const count = Math.max(1, Math.min(20_000, Number(args.get("count") || 1000)));
const libraryName = args.get("name") || `MORROW性能验收库-${count}`;
const libraryDirectory = path.join(dataRoot, `${libraryName}.morrow`);
const types = ["ad", "work", "case", "share"];
const slots = ["afternoon", "evening", "late"];
const tags = ["展示面", "私教", "学员反馈", "改造案例", "认知感悟", "海外作品", "国内作品", "日常分享"];
const sampleDirectory = path.join(projectRoot, "public", "demo");
const sampleNames = [
  "detail-post-01.jpg",
  "detail-post-02.png",
  "detail-post-03.png",
  "person-01.png",
  "person-02.png",
  "person-03.png",
  "person-04.png",
  "person-05.png",
  "person-06.png",
];

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(value, days) {
  const next = new Date(`${value}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return isoDate(next);
}

async function prepareMedia() {
  const originals = path.join(libraryDirectory, "originals");
  await fs.mkdir(originals, { recursive: true });
  const media = [];
  for (const sampleName of sampleNames) {
    const source = await fs.readFile(path.join(sampleDirectory, sampleName));
    const extension = path.extname(sampleName).toLowerCase();
    const fileName = `${crypto.createHash("sha256").update(source).digest("hex")}${extension}`;
    await fs.writeFile(path.join(originals, fileName), source);
    media.push(`/api/morrow/media/${fileName}`);
  }
  return media;
}

await fs.rm(libraryDirectory, { recursive: true, force: true });
await Promise.all([
  fs.mkdir(path.join(libraryDirectory, "records"), { recursive: true }),
  fs.mkdir(path.join(libraryDirectory, "thumbnails"), { recursive: true }),
  fs.mkdir(path.join(libraryDirectory, "publish-history"), { recursive: true }),
  fs.mkdir(path.join(libraryDirectory, "publish-staging"), { recursive: true }),
  fs.mkdir(path.join(libraryDirectory, "backups"), { recursive: true }),
]);

const media = await prepareMedia();
const now = new Date();
const today = isoDate(now);
const firstDate = addDays(today, -Math.floor(count / 3) + 30);
const assets = [];
const posts = [];
const publishEvents = [];

for (let index = 0; index < count; index += 1) {
  const sequence = index + 1;
  const contentType = types[index % types.length];
  const date = addDays(firstDate, Math.floor(index / 3));
  const imageCount = index % 9 + 1;
  const images = Array.from({ length: imageCount }, (_, imageIndex) => media[(index + imageIndex) % media.length]);
  const assetId = `perf-asset-${String(sequence).padStart(5, "0")}`;
  const postId = `perf-post-${String(sequence).padStart(5, "0")}`;
  const status = index % 4 === 0 ? "published" : "pending";
  const text = `性能验收朋友圈 ${String(sequence).padStart(5, "0")} · ${contentType} · 用于验证大数据量下的打开、滚动、搜索、定位和保存性能。`;
  const itemTags = [tags[index % tags.length], tags[(index + 3) % tags.length]];
  const createdAt = new Date(now.getTime() - (count - index) * 60_000).toISOString();
  const publishedAt = status === "published" ? `${date}T12:00:00.000Z` : "";
  const snapshot = {
    date,
    slot: slots[index % slots.length],
    contentType,
    order: index % 3,
    status,
    text,
    images,
    mediaFiles: images.map((image) => image.split("/").at(-1)),
    location: index % 5 === 0 ? "杭州" : "",
    tags: itemTags,
    social: { likeIds: [], comments: [] },
    publishedAt,
    submittedAt: createdAt,
  };
  posts.push({
    id: postId,
    assetId,
    ...snapshot,
    createdAt,
    draftRevision: 0,
    submittedRevision: 0,
    scheduleSnapshot: snapshot,
  });
  assets.push({
    id: assetId,
    contentType,
    text,
    images,
    mediaFiles: snapshot.mediaFiles,
    location: snapshot.location,
    tags: itemTags,
    createdAt,
    updatedAt: createdAt,
    lastPublishedAt: publishedAt,
    useCount: status === "published" ? 1 : 0,
    sourcePostId: postId,
  });
  if (status === "published") {
    publishEvents.push({
      id: `perf-event-${String(sequence).padStart(5, "0")}`,
      type: "published",
      postId,
      assetId,
      at: publishedAt,
    });
  }
}

const generatedAt = new Date().toISOString();
const state = {
  profile: {
    nickname: "PERFORMANCE",
    avatar: "",
    avatarOriginal: "",
    cover: "",
    coverOriginal: "",
    signature: `${count} 条朋友圈性能验收库`,
  },
  theme: "light",
  planner: {
    posts,
    assets,
    tags,
    smartFolders: [],
    templates: [],
    publishEvents,
    selectedId: posts[Math.max(0, posts.length - 31)]?.id || posts[0]?.id || "",
    selectedDate: today,
    managerMonth: today.slice(0, 7),
    planningEndDate: posts.at(-1)?.date || today,
  },
  savedAt: generatedAt,
};

await fs.writeFile(path.join(libraryDirectory, "manifest.json"), JSON.stringify({
  format: "morrow-library",
  schemaVersion: 3,
  name: libraryName,
  application: "MORROW",
  purpose: "performance-acceptance",
  recordCount: count,
  createdAt: generatedAt,
  updatedAt: generatedAt,
}, null, 2));
await fs.writeFile(path.join(libraryDirectory, "records", "library.json"), JSON.stringify(state, null, 2));
await fs.writeFile(path.join(libraryDirectory, "publish-history", "events.json"), JSON.stringify(publishEvents, null, 2));

const stat = await fs.stat(path.join(libraryDirectory, "records", "library.json"));
console.log(JSON.stringify({
  directory: libraryDirectory,
  count,
  posts: posts.length,
  assets: assets.length,
  uniqueImages: media.length,
  recordBytes: stat.size,
}, null, 2));
