export const PEOPLE_LIBRARY_VERSION = "1.0.0";
export const PEOPLE_LIBRARY_GENDERS = Object.freeze(["female", "male"]);
export const PEOPLE_LIBRARY_ACCESS_MODES = Object.freeze({
  INTERNAL_SHARED: "internal-shared",
  EXTERNAL_ISOLATED: "external-isolated",
});

const FEMALE_ALIASES = new Set(["female", "woman", "girl", "女", "女生", "女性"]);
const MALE_ALIASES = new Set(["male", "man", "boy", "男", "男生", "男性"]);
const IMAGE_FILE_PATTERN = /\.(?:avif|gif|heic|heif|jpe?g|png|webp)$/i;

export function normalizeGender(value, fallback = "female") {
  const normalized = String(value || "").trim().toLowerCase();
  if (FEMALE_ALIASES.has(normalized)) return "female";
  if (MALE_ALIASES.has(normalized)) return "male";
  return PEOPLE_LIBRARY_GENDERS.includes(fallback) ? fallback : "female";
}

export function personNameFromAvatarFileName(fileName) {
  const baseName = String(fileName || "")
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, "");
  const cleaned = baseName
    .replace(/\s*\(\d+\)\s*$/i, "")
    .replace(/\s+(?:copy|副本)\s*$/i, "")
    .trim();
  return cleaned || baseName.trim() || "未命名";
}

export function createPersonId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `person-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizePerson(person, options = {}) {
  const source = person && typeof person === "object" ? person : {};
  const idFactory = options.idFactory || createPersonId;
  const sourceFileName = String(source.sourceFileName || "").trim();
  return {
    ...source,
    id: String(source.id || idFactory()).trim(),
    name: String(source.name || personNameFromAvatarFileName(sourceFileName) || "未命名").trim() || "未命名",
    gender: normalizeGender(source.gender, options.fallbackGender),
    avatar: String(source.avatar || ""),
    ...(sourceFileName ? { sourceFileName } : {}),
  };
}

export function personIdentityKey(person) {
  if (person?.id) return `id:${person.id}`;
  if (person?.sourcePath) return `path:${person.sourcePath}`;
  return `content:${person?.gender || ""}:${person?.name || ""}:${person?.avatar || ""}`;
}

export function uniquePeople(people, options = {}) {
  const seen = new Set();
  const result = [];
  for (const value of Array.isArray(people) ? people : []) {
    if (!value || typeof value !== "object") continue;
    const person = normalizePerson(value, options);
    const key = personIdentityKey(person);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(person);
  }
  return result;
}

export function mergePeople(current, incoming, options = {}) {
  return uniquePeople([...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])], options);
}

export function updatePersonInLibrary(people, personId, patch) {
  return uniquePeople((Array.isArray(people) ? people : []).map((person) => (
    person.id === personId
      ? normalizePerson({ ...person, ...(patch || {}), id: person.id }, { fallbackGender: person.gender })
      : person
  )));
}

export function removePersonFromLibrary(people, personId) {
  return (Array.isArray(people) ? people : []).filter((person) => person?.id !== personId);
}

export function filterPeople(people, { gender = "all", query = "" } = {}) {
  const normalizedQuery = String(query || "").trim().toLocaleLowerCase();
  return uniquePeople(people).filter((person) => (
    (gender === "all" || person.gender === gender)
    && (!normalizedQuery || person.name.toLocaleLowerCase().includes(normalizedQuery))
  ));
}

export function peopleLibraryStats(people) {
  const normalized = uniquePeople(people);
  return Object.freeze({
    total: normalized.length,
    female: normalized.filter((person) => person.gender === "female").length,
    male: normalized.filter((person) => person.gender === "male").length,
  });
}

export function normalizePeopleLibrary(library, options = {}) {
  const source = library && typeof library === "object" ? library : {};
  return {
    ...source,
    people: uniquePeople(source.people, options),
    directory: String(source.directory || ""),
    avatarDirectories: source.avatarDirectories && typeof source.avatarDirectories === "object"
      ? { ...source.avatarDirectories }
      : {},
  };
}

export function createPeopleLibraryAccessPolicy(mode = PEOPLE_LIBRARY_ACCESS_MODES.EXTERNAL_ISOLATED) {
  const normalizedMode = Object.values(PEOPLE_LIBRARY_ACCESS_MODES).includes(mode)
    ? mode
    : PEOPLE_LIBRARY_ACCESS_MODES.EXTERNAL_ISOLATED;
  return Object.freeze({
    mode: normalizedMode,
    readsPrivateSharedAssets: normalizedMode === PEOPLE_LIBRARY_ACCESS_MODES.INTERNAL_SHARED,
    writesPrivateSharedAssets: normalizedMode === PEOPLE_LIBRARY_ACCESS_MODES.INTERNAL_SHARED,
    requiresIsolatedUserStorage: normalizedMode === PEOPLE_LIBRARY_ACCESS_MODES.EXTERNAL_ISOLATED,
    shipsSeedPeople: false,
  });
}

export function sanitizePeopleLibraryForDistribution(library) {
  const source = library && typeof library === "object" ? library : {};
  const {
    people: _people,
    directory: _directory,
    avatarDirectories: _avatarDirectories,
    ...portableSettings
  } = source;
  return {
    ...portableSettings,
    people: [],
    directory: "",
    avatarDirectories: {},
  };
}

export function isAvatarImageFile(file) {
  return String(file?.type || "").startsWith("image/")
    || IMAGE_FILE_PATTERN.test(String(file?.name || ""));
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function avatarFilesToPayload(files) {
  const sourceFiles = Array.from(files || []).filter(isAvatarImageFile);
  return Promise.all(sourceFiles.map(async (file) => ({
    fileName: file.name,
    dataUrl: await readFileAsDataUrl(file),
  })));
}

export async function peopleFromAvatarFiles(files, gender, options = {}) {
  const payload = await avatarFilesToPayload(files);
  return payload.map((file) => normalizePerson({
    id: (options.idFactory || createPersonId)(),
    name: personNameFromAvatarFileName(file.fileName),
    gender,
    avatar: file.dataUrl,
    sourceFileName: file.fileName,
  }, { fallbackGender: gender }));
}

export function assertPeopleLibraryAdapter(adapter) {
  const requiredMethods = ["loadLibrary", "saveLibrary", "importAvatars", "revealLibrary"];
  if (!adapter || typeof adapter !== "object") throw new Error("People library adapter is required");
  for (const method of requiredMethods) {
    if (typeof adapter[method] !== "function") throw new Error(`People library adapter is missing ${method}()`);
  }
  if (!Object.values(PEOPLE_LIBRARY_ACCESS_MODES).includes(adapter.accessMode)) {
    throw new Error("People library adapter must declare a valid accessMode");
  }
  return adapter;
}
