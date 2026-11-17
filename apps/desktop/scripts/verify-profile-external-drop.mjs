import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  dataTransferHasFiles,
  dataTransferHasProfileImage,
  firstProfileImageFile,
  isProfileImageFile,
} from "../src/modules/creation-studio/runtime/modules/shared/account-profile/profile-drop.js";

const image = { name: "avatar.webp", type: "image/webp" };
const imageByName = { name: "cover.HEIC", type: "" };
const documentFile = { name: "notes.pdf", type: "application/pdf" };

assert.equal(isProfileImageFile(image), true);
assert.equal(isProfileImageFile(imageByName), true);
assert.equal(isProfileImageFile(documentFile), false);
assert.equal(firstProfileImageFile([documentFile, image]), image);
assert.equal(firstProfileImageFile([documentFile]), null);
assert.equal(dataTransferHasFiles({ types: ["Files"] }), true);
assert.equal(dataTransferHasProfileImage({ files: [image] }), true);
assert.equal(dataTransferHasProfileImage({ files: [documentFile] }), false);
assert.equal(dataTransferHasProfileImage({ items: [{ kind: "file", type: "image/png" }] }), true);
assert.equal(dataTransferHasProfileImage({ items: [{ kind: "file", type: "application/pdf" }] }), false);

const [profileSource, appSource, cssSource] = await Promise.all([
  readFile(new URL("../src/modules/creation-studio/runtime/modules/shared/account-profile/index.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/App.jsx", import.meta.url), "utf8"),
  readFile(new URL("../src/modules/creation-studio/runtime/styles.css", import.meta.url), "utf8"),
]);

for (const eventName of ["onDragEnter", "onDragOver", "onDragLeave", "onDrop"]) assert.match(profileSource, new RegExp(eventName));
assert.match(profileSource, /onUpload\?\.\(assetKey, \[file\]\)/);
assert.match(profileSource, /onInvalidUpload\?\.\(\)/);
assert.match(appSource, /onInvalidUpload=\{\(\) => notify\("请拖入图片文件"\)\}/);
assert.match(appSource, /setCropper\(\{ key, src, x: 50, y: 50, zoom: 1 \}\)/);
assert.match(appSource, /\[\`\$\{cropper\.key\}Original\`\]: cropper\.src/);
assert.match(cssSource, /\.asset-uploader\.is-external-drag/);

console.log("MORROW 个人资料外部拖放验证通过：头像/背景均复用裁切、保存和预览链路，非图片会被拒绝。");
