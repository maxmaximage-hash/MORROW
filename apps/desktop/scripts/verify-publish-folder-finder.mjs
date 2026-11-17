import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  finderSidebarArguments,
  isPinnedSidebarMarker,
  PUBLISH_FOLDER_NAME,
} from "../src/host/finder-sidebar-contract.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [host, helper, buildScript] = await Promise.all([
  fs.readFile(path.join(root, "src", "host", "morrow-host.mjs"), "utf8"),
  fs.readFile(path.join(root, "native", "morrow-finder-sidebar.m"), "utf8"),
  fs.readFile(path.join(root, "scripts", "build-native-helper.mjs"), "utf8"),
]);

const directory = "/tmp/MORROW Local/发布文件夹";
const previousDirectory = "/Volumes/团队文件-MAX线上协作中台/MORROW/MORROW.library/exports/发布文件夹";
assert.equal(PUBLISH_FOLDER_NAME, "发布文件夹");
assert.deepEqual(finderSidebarArguments(directory, [previousDirectory]), ["--replace-favorite", directory, "发布文件夹", previousDirectory]);
assert.equal(isPinnedSidebarMarker({ status: "pinned", directory }, directory), true);
assert.equal(isPinnedSidebarMarker({ status: "pinned", directory, directoryIdentity: "1:2" }, directory, "1:2"), true);
assert.equal(isPinnedSidebarMarker({ status: "pinned", directory, directoryIdentity: "1:2" }, directory, "1:3"), false);
assert.equal(isPinnedSidebarMarker({ status: "pinned", directory: `${directory}-old` }, directory), false);
assert.equal(isPinnedSidebarMarker({ status: "failed", directory }, directory), false);

assert.match(host, /const publishMaterialsDirectory =|function publishMaterialsDirectory\(\)/);
assert.match(host, /return localPublishMaterialsDirectory;/, "发布文件夹必须固定在本机数据根，不能随 Library 落到 NAS");
assert.doesNotMatch(host, /return isStructuredLibrary\(activeLibraryDirectory\)[\s\S]{0,120}PUBLISH_FOLDER_NAME/, "结构化 Library 不得把临时发布文件夹切回 NAS");
assert.match(host, /finderSidebarArguments\(directory, legacyNasPublishMaterialsDirectories\(\)\)/);
assert.match(host, /isPinnedSidebarMarker\(marker, directory, directoryIdentity\)/);
assert.match(host, /Do not write a permanent failure marker/);
assert.match(host, /schedulePublishMaterialsFinderEffects\(materialsDirectory, imagePaths, reveal\)/);
assert.match(host, /scheduleDetachedTask\(async \(\) => \{/);
assert.match(helper, /LSSharedFileListInsertItemURL/);
assert.match(helper, /kLSSharedFileListFavoriteItems/);
assert.match(helper, /--replace-favorite/);
assert.match(helper, /LSSharedFileListItemRemove/);
assert.match(buildScript, /morrow-finder-sidebar\.m/);
assert.match(buildScript, /morrow-finder-sidebar/);

console.log("Publish folder Finder sidebar contract verified.");
