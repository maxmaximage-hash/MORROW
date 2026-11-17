const MANUAL_ORDER_FIELD = "manualOrder";

function addDays(value, amount) {
  const date = new Date(`${normalizeMomentsDate(value)}T12:00:00`);
  date.setDate(date.getDate() + Number(amount || 0));
  return date.toISOString().slice(0, 10);
}

export function normalizeMomentsDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "1970-01-01";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function hasManualMomentsOrder(posts) {
  return posts.some((post) => Number.isFinite(post?.[MANUAL_ORDER_FIELD]));
}

export function sortMomentsPosts(posts) {
  const manual = hasManualMomentsOrder(posts);
  return posts
    .map((post, index) => ({ post, index }))
    .sort((left, right) => {
      if (manual) {
        const leftOrder = Number.isFinite(left.post?.[MANUAL_ORDER_FIELD]) ? left.post[MANUAL_ORDER_FIELD] : Number.MAX_SAFE_INTEGER;
        const rightOrder = Number.isFinite(right.post?.[MANUAL_ORDER_FIELD]) ? right.post[MANUAL_ORDER_FIELD] : Number.MAX_SAFE_INTEGER;
        if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      }
      return normalizeMomentsDate(right.post?.datetime).localeCompare(normalizeMomentsDate(left.post?.datetime))
        || left.index - right.index;
    })
    .map(({ post }) => post);
}

export function normalizeManualMomentsOrder(posts) {
  return posts.map((post, index) => ({ ...post, [MANUAL_ORDER_FIELD]: index }));
}

function withDate(post, datetime, clearManual = false) {
  if (post?.datetime === datetime && !clearManual) return post;
  const next = { ...post, datetime };
  if (clearManual) delete next.manualDateLocked;
  return next;
}

// The simulator renders newest-first.  Reflow all unlocked rows from the
// visible top row so a drag cannot leave duplicate dates or a 14-day gap.
// Explicit date edits are preserved as anchors and restart the 7/6 cadence.
export function reflowMomentsDates(posts, { preserveTop = true } = {}) {
  const ordered = sortMomentsPosts(posts);
  if (ordered.length < 2) return ordered;
  const next = ordered.map((post) => ({ ...post }));
  let cursor = normalizeMomentsDate(next[0].datetime);
  let gapIndex = 0;
  for (let index = 1; index < next.length; index += 1) {
    const post = next[index];
    if (post.manualDateLocked) {
      cursor = normalizeMomentsDate(post.datetime);
      gapIndex = 0;
      continue;
    }
    const datetime = addDays(cursor, -(gapIndex % 2 === 0 ? 7 : 6));
    next[index] = withDate(post, datetime);
    cursor = datetime;
    gapIndex += 1;
  }
  return normalizeManualMomentsOrder(next);
}

export function reflowMomentsDatesAfter(posts, anchorId) {
  const ordered = sortMomentsPosts(posts);
  const anchorIndex = ordered.findIndex((post) => post.id === anchorId);
  if (anchorIndex < 0) return ordered;
  const next = ordered.map((post) => ({ ...post }));
  let cursor = normalizeMomentsDate(next[anchorIndex].datetime);
  let gapIndex = 0;
  for (let index = anchorIndex + 1; index < next.length; index += 1) {
    const post = next[index];
    if (post.manualDateLocked) {
      cursor = normalizeMomentsDate(post.datetime);
      gapIndex = 0;
      continue;
    }
    const datetime = addDays(cursor, -(gapIndex % 2 === 0 ? 7 : 6));
    next[index] = withDate(post, datetime);
    cursor = datetime;
    gapIndex += 1;
  }
  return normalizeManualMomentsOrder(next);
}

export function reflowMomentsDatesFromSequence(posts, { fromSequence = 1, startDate, pattern = [7, 6], preserveManual = true } = {}) {
  const ordered = sortMomentsPosts(posts);
  if (!ordered.length || !startDate) return ordered;
  const gaps = Array.isArray(pattern) && pattern.length ? pattern.map((value) => Math.max(1, Number(value) || 7)) : [7, 6];
  const next = ordered.map((post) => ({ ...post }));
  let cursor = normalizeMomentsDate(startDate);
  let gapIndex = 0;
  const sequence = Math.min(next.length, Math.max(1, Number(fromSequence) || 1));
  const startIndex = next.length - sequence;
  for (let index = startIndex; index >= 0; index -= 1) {
    const post = next[index];
    if (preserveManual && post.manualDateLocked) {
      cursor = normalizeMomentsDate(post.datetime);
      gapIndex = 0;
      continue;
    }
    if (index === startIndex) {
      next[index] = withDate(post, cursor, !preserveManual);
      continue;
    }
    cursor = addDays(cursor, gaps[gapIndex % gaps.length]);
    gapIndex += 1;
    next[index] = withDate(post, cursor, !preserveManual);
  }
  return normalizeManualMomentsOrder(next);
}

export function reflowMomentsDatesFromBottom(posts, options = {}) {
  return reflowMomentsDatesFromSequence(posts, { ...options, fromSequence: 1 });
}

export function moveMomentPost(posts, activeId, overId) {
  const ordered = sortMomentsPosts(posts);
  const from = ordered.findIndex((post) => post.id === activeId);
  const to = ordered.findIndex((post) => post.id === overId);
  if (from < 0 || to < 0 || from === to) return ordered;

  const moved = [...ordered];
  const [activePost] = moved.splice(from, 1);
  moved.splice(to, 0, activePost);
  return reflowMomentsDates(normalizeManualMomentsOrder(moved));
}

export function upsertMomentPost(posts, post) {
  const manual = hasManualMomentsOrder(posts);
  const existingIndex = posts.findIndex((item) => item.id === post.id);

  if (existingIndex >= 0) {
    const existing = posts[existingIndex];
    const nextPost = Number.isFinite(existing?.[MANUAL_ORDER_FIELD])
      ? { ...post, [MANUAL_ORDER_FIELD]: existing[MANUAL_ORDER_FIELD] }
      : post;
    const updated = posts.map((item, index) => index === existingIndex ? nextPost : item);
    return manual ? normalizeManualMomentsOrder(sortMomentsPosts(updated)) : sortMomentsPosts(updated);
  }

  if (!manual) return sortMomentsPosts([post, ...posts]);
  return normalizeManualMomentsOrder([post, ...sortMomentsPosts(posts)]);
}
