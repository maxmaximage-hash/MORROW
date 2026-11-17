/**
 * A like is visually represented by an avatar, not by the storage id of the
 * person record.  Legacy libraries can contain two records for the same image,
 * so every entry point must normalize by this visual identity.
 */
export function avatarIdentity(person) {
  const fingerprint = String(person?.contentFingerprint || "").trim();
  if (fingerprint) return `fingerprint:${fingerprint}`;

  const avatar = String(person?.avatar || "").trim();
  if (avatar) return `avatar:${avatar}`;

  const sourceId = String(person?.sourceIdentity?.sourceId || "").trim();
  const libraryIdentity = String(person?.sourceIdentity?.libraryIdentity || "").trim();
  const eagleItemId = String(person?.sourceIdentity?.eagleItemId || "").trim();
  if (sourceId && libraryIdentity && eagleItemId) return `source:${sourceId}:${libraryIdentity}:${eagleItemId}`;

  return `person:${String(person?.id || "").trim()}`;
}

export function uniquePeopleByAvatar(people = []) {
  const seen = new Set();
  const result = [];
  for (const person of Array.isArray(people) ? people : []) {
    if (!person?.id) continue;
    const identity = avatarIdentity(person);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    result.push(person);
  }
  return result;
}

export function resolveUniqueLikedPeople(likeIds = [], people = []) {
  const peopleById = new Map((Array.isArray(people) ? people : []).filter((person) => person?.id).map((person) => [person.id, person]));
  return uniquePeopleByAvatar((Array.isArray(likeIds) ? likeIds : []).map((id) => peopleById.get(id)).filter(Boolean));
}

export function normalizeLikeIds(likeIds = [], people = []) {
  return resolveUniqueLikedPeople(likeIds, people).map((person) => person.id);
}
