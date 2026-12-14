function sameJsonValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  const otherKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  return keys.length === otherKeys.length && keys.every((key) => Object.hasOwn(right, key) && sameJsonValue(left[key], right[key]));
}

function plannerContent(planner = {}) {
  // These are transient cleanup/legacy view fields, not persisted editor data.
  const { purgeMediaFiles, smartFolders, ...content } = planner;
  if (!Array.isArray(content.posts)) return content;
  return { ...content, posts: content.posts.map((post) => {
    const snapshot = post?.scheduleSnapshot;
    if (!snapshot || !Array.isArray(snapshot.mediaFiles) || snapshot.mediaFiles.length) return post;
    // Host derives this empty index for canonical schedule snapshots, while
    // the editor omits it. Nonempty indexes and actual media stay significant.
    const { mediaFiles, ...scheduleSnapshot } = snapshot;
    return { ...post, scheduleSnapshot };
  }) };
}

export function libraryEditorContentMatches(expected, persisted) {
  if (!expected?.planner || !persisted?.planner || Array.isArray(expected.planner) || Array.isArray(persisted.planner)) return false;
  return ["profile", "theme", "watermark"].every((field) => sameJsonValue(expected?.[field], persisted?.[field]))
    && sameJsonValue(plannerContent(expected?.planner), plannerContent(persisted?.planner));
}
