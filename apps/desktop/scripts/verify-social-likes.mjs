import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  normalizeLikeIds,
  resolveUniqueLikedPeople,
  uniquePeopleByAvatar,
} from "../src/modules/shared/social-interactions/likes.js";

const people = [
  { id: "old-a", name: "旧档案 A", avatar: "data:image/webp;base64,same" },
  { id: "old-b", name: "旧档案 B", avatar: "data:image/webp;base64,same" },
  { id: "shared-a", name: "共享 A", avatar: "data:image/webp;base64,one", contentFingerprint: "sha256:one" },
  { id: "shared-b", name: "共享 B", avatar: "data:image/webp;base64,two", contentFingerprint: "sha256:one" },
  { id: "unique", name: "独立人物", avatar: "data:image/webp;base64,unique" },
];

assert.deepEqual(uniquePeopleByAvatar(people).map((person) => person.id), ["old-a", "shared-a", "unique"]);
assert.deepEqual(resolveUniqueLikedPeople(["old-a", "old-b", "old-a", "shared-a", "shared-b", "unique", "missing"], people).map((person) => person.id), ["old-a", "shared-a", "unique"]);
assert.deepEqual(normalizeLikeIds(["old-b", "old-a", "shared-b", "shared-a", "unique"], people), ["old-b", "shared-b", "unique"]);

const [appSource, previewSource] = await Promise.all([
  readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/shared/moments-preview/index.jsx", import.meta.url), "utf8"),
]);
assert.match(appSource, /uniquePeopleByAvatar\(uniquePeople\(people\)\)/, "随机点赞必须先按头像去重");
assert.match(appSource, /likeIds:\s*normalizeLikeIds\(social\.likeIds \|\| \[\], people\)/, "保存社交互动时必须归一化历史重复点赞");
assert.match(previewSource, /resolveUniqueLikedPeople\(social\.likeIds \|\| \[\], people\)/, "详情预览与导出必须兜底过滤历史重复头像");

console.log("点赞头像验证通过：随机生成、保存归一化、历史预览和导出均只保留每张头像一次。");
