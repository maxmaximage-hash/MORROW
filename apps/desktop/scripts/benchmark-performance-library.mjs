import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

const args = new Map(process.argv.slice(2).map((value) => {
  const [key, raw = ""] = value.replace(/^--/, "").split("=");
  return [key, raw];
}));
const count = Number(args.get("count") || 1000);
const libraryName = args.get("name") || `MORROW性能验收库-${count}`;
const directory = path.join(process.env.HOME || "/Users/max", "引力环球", "软件开发中台", "MORROW", "data", `${libraryName}.morrow`);
const recordFile = path.join(directory, "records", "library.json");

function measure(label, action) {
  const startedAt = performance.now();
  const result = action();
  return { label, durationMs: Number((performance.now() - startedAt).toFixed(2)), result };
}

const readStartedAt = performance.now();
const source = await fs.readFile(recordFile, "utf8");
const readMs = performance.now() - readStartedAt;
const parseResult = measure("parse", () => JSON.parse(source));
const state = parseResult.result;
const posts = state.planner?.posts || [];
const assets = state.planner?.assets || [];
const indexResult = measure("build-indexes", () => {
  const postsByDate = new Map();
  const postsByAsset = new Map();
  for (const post of posts) {
    if (!postsByDate.has(post.date)) postsByDate.set(post.date, []);
    postsByDate.get(post.date).push(post);
    if (!postsByAsset.has(post.assetId)) postsByAsset.set(post.assetId, []);
    postsByAsset.get(post.assetId).push(post);
  }
  return { dates: postsByDate.size, assetRelations: postsByAsset.size };
});
const searchResult = measure("search-and-sort", () => assets
  .filter((asset) => `${asset.text} ${(asset.tags || []).join(" ")}`.includes("性能验收"))
  .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  .slice(0, 90)
  .map((asset) => asset.id));
const stringifyResult = measure("stringify", () => JSON.stringify(state));
const report = {
  directory,
  recordBytes: Buffer.byteLength(source),
  counts: { posts: posts.length, assets: assets.length },
  timingsMs: {
    read: Number(readMs.toFixed(2)),
    parse: parseResult.durationMs,
    buildIndexes: indexResult.durationMs,
    searchAndSort: searchResult.durationMs,
    stringify: stringifyResult.durationMs,
  },
  index: indexResult.result,
  renderedAssetBatch: searchResult.result.length,
  heapUsedMb: Number((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2)),
  measuredAt: new Date().toISOString(),
};
await fs.writeFile(path.join(directory, "performance-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
