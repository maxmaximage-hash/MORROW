import { defineModule } from "../../../platform/modules";

export {
  PEOPLE_LIBRARY_ACCESS_MODES,
  PEOPLE_LIBRARY_GENDERS,
  PEOPLE_LIBRARY_VERSION,
  PeopleLibraryDialog,
  PeopleLibraryPicker,
  assertPeopleLibraryAdapter,
  avatarFilesToPayload,
  createPeopleLibraryAccessPolicy,
  createPersonId,
  filterPeople,
  isAvatarImageFile,
  mergePeople,
  normalizeGender,
  normalizePeopleLibrary,
  normalizePerson,
  peopleFromAvatarFiles,
  peopleLibraryStats,
  personIdentityKey,
  personNameFromAvatarFileName,
  removePersonFromLibrary,
  sanitizePeopleLibraryForDistribution,
  uniquePeople,
  updatePersonInLibrary,
  usePeopleLibrary,
} from "../vendor/gravity-people-library/1.0.0/index.js";

export const PEOPLE_LIBRARY_SHARED_VERSION = "1.0.0";

export const peopleLibraryModule = defineModule({
  id: "shared.people-library",
  name: "人物库",
  scope: "shared",
  description: "可版本化的人物数字资产、管理界面、选择器与宿主适配契约。",
});
