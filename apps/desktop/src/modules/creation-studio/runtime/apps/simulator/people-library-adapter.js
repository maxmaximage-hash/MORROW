import {
  PEOPLE_LIBRARY_ACCESS_MODES,
  avatarFilesToPayload,
  normalizePeopleLibrary,
} from "../../modules/shared/people-library/index.jsx";

export function createSimulatorPeopleLibraryAdapter({
  desktop = globalThis.window?.desktop,
  request,
} = {}) {
  let latestLibrary = {};

  async function loadLibrary() {
    try {
      const loaded = desktop?.loadSocialLibrary
        ? await desktop.loadSocialLibrary()
        : await request("social-library");
      latestLibrary = normalizePeopleLibrary(loaded);
      return latestLibrary;
    } catch (error) { throw error; }
  }

  async function saveLibrary(library) {
    latestLibrary = normalizePeopleLibrary({ ...latestLibrary, ...(library || {}) });
    const {
      directory: _directory,
      avatarDirectories: _avatarDirectories,
      ...persistedLibrary
    } = latestLibrary;
    try {
      if (desktop?.saveSocialLibrary) return await desktop.saveSocialLibrary(persistedLibrary);
      return await request("social-library-save", {
        method: "POST",
        body: JSON.stringify(persistedLibrary),
      });
    } catch (error) { throw error; }
  }

  async function importAvatars({ gender, files }) {
    const loaded = desktop?.importPeopleAvatars
      ? await desktop.importPeopleAvatars(gender)
      : await request("social-import", {
        method: "POST",
        body: JSON.stringify({ gender, files: await avatarFilesToPayload(files) }),
      });
    if (!loaded) return null;
    latestLibrary = normalizePeopleLibrary(loaded);
    return latestLibrary;
  }

  async function revealLibrary() {
    if (desktop?.revealPeopleLibrary) {
      const result = await desktop.revealPeopleLibrary();
      return { opened: true, ...(result || {}) };
    }
    const library = await loadLibrary();
    return { opened: false, directory: library.directory, library };
  }

  return Object.freeze({
    accessMode: PEOPLE_LIBRARY_ACCESS_MODES.INTERNAL_SHARED,
    importMode: "readonly",
    writeMode: "readonly-shared-source",
    loadLibrary,
    saveLibrary,
    importAvatars,
    revealLibrary,
  });
}
