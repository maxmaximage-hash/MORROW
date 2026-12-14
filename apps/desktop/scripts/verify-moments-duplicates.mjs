import assert from "node:assert/strict";
import { findMomentsDuplicates } from "../src/modules/shared/moments-duplicates.mjs";

const hash = (letter) => letter.repeat(64);
const image = (letter, extra = {}) => ({ id: `random-${Math.random()}`, original: { sha256: hash(letter) }, ...extra });
const post = (id, images = [], extra = {}) => ({ id, text: "", images, datetime: "2026-12-01", ...extra });
const find = (posts, candidatePost, previousPost = null, flags = {}) => findMomentsDuplicates({ posts, candidatePost, previousPost, ...flags });
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`✓ ${name}`); }
function imageMatches(left, right) { return find([post("saved", [left])], post("new", [right])).imageMatches; }

test("different random image IDs still match the same original", () => {
  const duplicate = imageMatches(image("a"), image("a"));
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].matches[0].groupNumber, 1);
  assert.equal(duplicate[0].matches[0].groupImageNumber, 1);
});
test("different originals never match via equal name, preview, file path or source binding", () => {
  const shared = { name: "same.jpg", hash: hash("c"), src: "/same/path.jpg", libraryIdentity: "local-library", eagleItemId: "same-item", sourcePath: "/same/path.jpg" };
  assert.deepEqual(imageMatches(image("a", shared), image("b", shared)), []);
});
test("original identity survives renaming and moving files", () => {
  assert.equal(imageMatches(image("a", { name: "before.jpg", sourcePath: "/before.jpg" }), image("a", { name: "after.jpg", sourcePath: "/other/after.jpg" })).length, 1);
});
test("original.hash and sha256-prefixed asset IDs are recognized", () => {
  assert.equal(imageMatches({ original: { hash: hash("a").toUpperCase() } }, { original: { assetId: `sha256:${hash("a")}` } }).length, 1);
});
test("source fingerprints bridge older provenance to an original digest", () => {
  assert.equal(imageMatches({ provenance: { fingerprint: hash("a") } }, image("a")).length, 1);
});
test("same stable source item survives rename without original digests", () => {
  assert.equal(imageMatches({ original: { libraryIdentity: "library-a", eagleItemId: "item-one", sourcePath: "/before.jpg" } }, { sourceIdentity: { libraryIdentity: "library-a", eagleItemId: "item-one", sourcePath: "/renamed.jpg" } }).length, 1);
});
test("same item ID from different source libraries is not the same photo", () => {
  assert.deepEqual(imageMatches({ libraryIdentity: "library-a", eagleItemId: "item-one", src: "/shared-preview" }, { libraryIdentity: "library-b", eagleItemId: "item-one", src: "/shared-preview" }), []);
});
test("provider ID, filename, dimensions and random image ID are insufficient", () => {
  const shared = { sourceId: "morrow.desktop.file-picker.v1", name: "same.jpg", width: 300, height: 400, id: "same-random-id" };
  assert.deepEqual(imageMatches({ ...shared, src: "/a.jpg" }, { ...shared, src: "/b.jpg" }), []);
  assert.deepEqual(imageMatches(shared, shared), []);
});
test("plain sourcePath alone is not treated as persistent identity", () => {
  assert.deepEqual(imageMatches({ sourcePath: "/replaced-file.jpg" }, { sourcePath: "/replaced-file.jpg" }), []);
});
test("persisted asset hash fallback supports old projects without originals", () => {
  assert.equal(imageMatches({ hash: hash("b") }, { assetId: `sha256:${hash("b")}` }).length, 1);
});
test("canonical legacy asset URLs bridge runtime and persisted references", () => {
  const session = "a".repeat(32);
  assert.equal(imageMatches({ src: `/api/morrow/creation/library-assets/${session}/master/${hash("a")}?v=3` }, { assetId: `sha256:${hash("a")}` }).length, 1);
});
test("legacy src uses exact equality without pixel reads or new hashing", () => {
  const src = `data:image/jpeg;base64,${"A".repeat(50000)}`;
  assert.equal(imageMatches({ src }, { src }).length, 1);
  assert.deepEqual(imageMatches({ src }, { src: `${src}B` }), []);
  assert.deepEqual(imageMatches({ src: "" }, { src: "" }), []);
});
test("caption match normalizes CRLF and outer whitespace only", () => {
  const result = find([post("saved", [], { text: " 多行\r\n配文🎾 " })], post("new", [], { text: "多行\n配文🎾" }));
  assert.deepEqual(result.textMatches, [{ postId: "saved", groupNumber: 1, subIndex: null }]);
});
test("caption interior spacing, fancy letters and emoji remain distinct", () => {
  for (const [left, right] of [["two  spaces", "two spaces"], ["Hello", "𝑯𝒆𝒍𝒍𝒐"], ["好🎾", "好✨"], ["line\nnext", "line next"]]) assert.deepEqual(find([post("saved", [], { text: left })], post("new", [], { text: right })).textMatches, []);
});
test("empty captions never warn", () => {
  assert.deepEqual(find([post("saved", [], { text: "\n " })], post("new", [], { text: " " })).textMatches, []);
});
test("a saved target's old snapshot is excluded for both text and photos", () => {
  const saved = post("editing", [image("a")], { text: "自己的旧配文" });
  assert.deepEqual(find([saved], post("editing", [image("a")], { text: saved.text })), { textMatches: [], imageMatches: [] });
});
test("duplicate captions elsewhere warn only when this edit changes the text", () => {
  const previous = post("editing", [], { text: "重复文案", location: "旧位置" });
  const others = [post("other", [], { text: previous.text }), previous];
  assert.deepEqual(find(others, { ...previous, location: "新位置" }, previous).textMatches, []);
  assert.equal(find(others, previous, { ...previous, text: "另一条" }).textMatches.length, 1);
});
test("CRLF-only or outer whitespace edits do not repeat an existing warning", () => {
  const previous = post("editing", [], { text: "一\r\n二 " });
  assert.deepEqual(find([post("other", [], { text: "一\n二" })], { ...previous, text: " 一\n二" }, previous).textMatches, []);
});
test("image reorder does not repeat warnings", () => {
  const a = image("a"); const b = image("b");
  const previous = post("editing", [a, b]);
  assert.deepEqual(find([post("other", [a, b]), previous], { ...previous, images: [b, a] }, previous).imageMatches, []);
});
test("same original reimported into its slot does not warn", () => {
  const previous = post("editing", [image("a")]);
  assert.deepEqual(find([post("other", [image("a")]), previous], { ...previous, images: [image("a", { name: "new-name.jpg" })] }, previous).imageMatches, []);
});
test("adding a second occurrence detects the existing photo in this group", () => {
  const previous = post("editing", [image("a")]);
  const result = find([previous], { ...previous, images: [...previous.images, image("a")] }, previous);
  assert.deepEqual(result.imageMatches.map((item) => item.imageIndex), [1]);
  assert.deepEqual(result.imageMatches[0].matches, [{ postId: "editing", groupNumber: 1, subIndex: null, imageIndex: 0, groupImageNumber: 1, isCurrentPost: true }]);
});
test("replacement with an image already in this group warns on the replacement", () => {
  const previous = post("editing", [image("a"), image("b")]);
  const result = find([previous], { ...previous, images: [previous.images[0], image("a")] }, previous);
  assert.deepEqual(result.imageMatches.map((item) => item.imageIndex), [1]);
  assert.equal(result.imageMatches[0].matches[0].imageIndex, 0);
});
test("removing duplicate occurrences never counts as adding a duplicate", () => {
  const previous = post("editing", [image("a"), image("a")]);
  assert.deepEqual(find([previous], { ...previous, images: [previous.images[0]] }, previous).imageMatches, []);
});
test("two repeated photos in a brand new draft use current-group locations", () => {
  const result = find([], post("", [image("a"), image("a")]));
  assert.equal(result.imageMatches.length, 2);
  assert.equal(result.imageMatches[0].matches[0].groupNumber, null);
  assert.equal(result.imageMatches[0].matches[0].groupImageNumber, 2);
  assert.equal(result.imageMatches[0].matches[0].isCurrentPost, true);
});
test("a new unsaved draft cannot shift the saved groups it references", () => {
  const saved = [post("top", [image("a")], { datetime: "2026-12-10" }), post("bottom", [image("a")], { datetime: "2026-12-01" })];
  const result = find(saved, post("unsaved", [image("a")], { datetime: "2026-01-01" }));
  assert.deepEqual(result.imageMatches[0].matches.map((item) => [item.postId, item.groupNumber]), [["bottom", 1], ["top", 2]]);
});
test("continuous single-image rows share their export group and bottom-up sequence", () => {
  const saved = [post("single-top", [image("a")], { layoutMode: "single-series", datetime: "2026-12-10" }), post("single-bottom", [image("a")], { layoutMode: "single-series", datetime: "2026-12-10" }), post("standard", [image("b")], { datetime: "2026-12-01" })];
  const result = find(saved, post("new", [image("a")]));
  assert.deepEqual(result.imageMatches[0].matches.map((item) => [item.postId, item.groupNumber, item.subIndex, item.groupImageNumber]), [["single-bottom", 2, 1, 1], ["single-top", 2, 2, 2]]);
});
test("multi-image offsets in continuous groups follow actual delivery sequence", () => {
  const saved = [post("top", [image("a"), image("b")], { layoutMode: "single-series" }), post("bottom", [image("b"), image("b")], { layoutMode: "single-series" })];
  assert.equal(find(saved, post("new", [image("a")])).imageMatches[0].matches[0].groupImageNumber, 3);
});
test("manual ordering overrides dates exactly like export", () => {
  const saved = [post("manually-top", [image("a")], { datetime: "2026-01-01", manualOrder: 0 }), post("manually-bottom", [image("a")], { datetime: "2026-12-10", manualOrder: 1 })];
  assert.deepEqual(find(saved, post("new", [image("a")])).imageMatches[0].matches.map((item) => [item.postId, item.groupNumber]), [["manually-bottom", 1], ["manually-top", 2]]);
});
test("copied target post excludes itself but finds earlier target-project occurrences", () => {
  const copied = post("copied", [image("a")], { text: "复制配文" });
  const target = [copied, post("target-existing", [image("a")], { text: copied.text })];
  const result = find(target, copied);
  assert.deepEqual(result.textMatches.map((item) => item.postId), ["target-existing"]);
  assert.deepEqual(result.imageMatches[0].matches.map((item) => item.postId), ["target-existing"]);
});
test("project isolation depends only on the explicitly supplied saved posts", () => {
  const candidate = post("new", [image("a")], { text: "同一配文" });
  const otherProject = [post("other-project", [image("a")], { text: candidate.text })];
  assert.equal(find(otherProject, candidate).textMatches.length, 1);
  assert.deepEqual(find([post("current-project", [image("b")], { text: "其他配文" })], candidate), { textMatches: [], imageMatches: [] });
});
test("entry-point flags suppress checks not requested by the current edit", () => {
  const saved = [post("saved", [image("a")], { text: "配文" })];
  const candidate = post("new", [image("a")], { text: "配文" });
  assert.equal(find(saved, candidate, null, { checkText: false }).textMatches.length, 0);
  assert.equal(find(saved, candidate, null, { checkImages: false }).imageMatches.length, 0);
});
test("detection never modifies the supplied project, draft or prior snapshot", () => {
  const previous = post("editing", [image("b")]);
  const payload = { posts: [post("other", [image("a")]), previous], candidatePost: { ...previous, images: [image("a"), image("a")] }, previousPost: previous };
  const before = JSON.stringify(payload);
  findMomentsDuplicates(payload);
  assert.equal(JSON.stringify(payload), before);
});
test("missing inputs are safe and empty", () => {
  assert.deepEqual(findMomentsDuplicates(), { textMatches: [], imageMatches: [] });
  assert.deepEqual(findMomentsDuplicates({ posts: null, candidatePost: {} }), { textMatches: [], imageMatches: [] });
});

console.log(`Moments duplicate regression passed: ${passed} cases.`);
