// Contract shared by the host and regression tests.  The displayed Finder
// Favorite must never inherit the old internal `publish-materials` name.
export const PUBLISH_FOLDER_NAME = "发布文件夹";

export function finderSidebarArguments(directory, previousDirectories = []) {
  return [
    "--replace-favorite",
    directory,
    PUBLISH_FOLDER_NAME,
    ...[...new Set((previousDirectories || []).filter((value) => value && value !== directory))],
  ];
}

export function isPinnedSidebarMarker(marker, directory, directoryIdentity = "") {
  return marker?.status === "pinned"
    && marker?.directory === directory
    && (!directoryIdentity || marker?.directoryIdentity === directoryIdentity);
}
