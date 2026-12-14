import assert from "node:assert/strict";
import { mediaFileIndex } from "../src/modules/shared/media/media-file-index.mjs";
import { libraryEditorContentMatches } from "../src/morrow/library-content-equality.mjs";

const live = { id: "live-a", src: "/api/morrow/media/poster.jpg", mediaType: "live-photo", original: { sha256: "a".repeat(64), extension: ".livp" }, livePhoto: { video: { hash: "b".repeat(64), src: "/api/morrow/live-photo/motion" } } };
const still = "/api/morrow/media/still.jpg";
const added = { ...live, id: "live-b", original: { sha256: "c".repeat(64), extension: ".libp" } };
const images = [live, still, added];
const before = structuredClone(images);
assert.deepEqual(mediaFileIndex(images), ["poster.jpg", "still.jpg", "poster.jpg"]);
assert.deepEqual(images, before, "Deriving the index must not rewrite source or motion metadata");
assert.deepEqual(mediaFileIndex([images[2], images[1]]), ["poster.jpg", "still.jpg"]);
assert.deepEqual(mediaFileIndex([]), []);
assert.deepEqual(mediaFileIndex([{ mediaType: "video", src: "/api/morrow/video/movie.mp4" }]), ["movie.mp4"]);

const persisted = { planner: { assets: [{ id: "asset-a", images, mediaFiles: mediaFileIndex(images) }], posts: [] } };
const staleEditor = structuredClone(persisted);
staleEditor.planner.assets[0].mediaFiles = mediaFileIndex(images.slice(0, 2));
assert.equal(libraryEditorContentMatches(staleEditor, persisted), false, "Reproduce the stale derived index that used to close an open editor");
staleEditor.planner.assets[0].mediaFiles = mediaFileIndex(staleEditor.planner.assets[0].images);
assert.equal(libraryEditorContentMatches(staleEditor, persisted), true, "An added package with a refreshed index must remain mounted after save");
const changedSource = structuredClone(persisted);
changedSource.planner.assets[0].images[2].original.sha256 = "d".repeat(64);
assert.equal(libraryEditorContentMatches(staleEditor, changedSource), false, "Real original-identity changes must still hydrate");
console.log("Media index regression passed: insert/reorder/delete stay aligned, package identity remains significant.");
