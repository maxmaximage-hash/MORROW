import { normalizeMomentsDate, sortMomentsPosts } from "./moments-order.js";

// The timeline is rendered newest-first (top to bottom), while exported
// publish numbers are defined from the visual bottom upward. Keep the
// grouping rules here so batch and single-page export names share one source
// of truth, including continuous single-image series on the same date.
export function buildMomentsExportItems(posts = []) {
  const orderedPosts = sortMomentsPosts(posts);
  const entries = [];

  orderedPosts.forEach((post) => {
    const dateKey = normalizeMomentsDate(post?.datetime);
    const previous = entries[entries.length - 1];
    if (post?.layoutMode === "single-series" && previous?.type === "series" && previous.dateKey === dateKey && previous.posts.length < 9) {
      previous.posts.push(post);
    } else if (post?.layoutMode === "single-series") {
      entries.push({ type: "series", dateKey, posts: [post] });
    } else {
      entries.push({ type: "standard", post });
    }
  });

  const totalEntries = entries.length;
  return entries.flatMap((entry, entryIndex) => {
    const mainIndex = totalEntries - entryIndex;
    if (entry.type !== "series") return [{ post: entry.post, mainIndex, subIndex: null }];
    const seriesLength = entry.posts.length;
    return entry.posts.map((post, postIndex) => ({
      post,
      mainIndex,
      // The series grid already renders the bottom-most item as sub-number 1.
      subIndex: seriesLength - postIndex,
    }));
  });
}
