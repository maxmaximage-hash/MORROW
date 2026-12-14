const IMAGE_FILE_NAME_PATTERN = /\.(?:avif|gif|heic|heif|jpe?g|png|webp|livp|libp)$/i;

export function isProfileImageFile(file) {
  return String(file?.type || "").startsWith("image/")
    || IMAGE_FILE_NAME_PATTERN.test(String(file?.name || ""));
}

export function firstProfileImageFile(files) {
  return Array.from(files || []).find(isProfileImageFile) || null;
}

export function dataTransferHasFiles(dataTransfer) {
  return Array.from(dataTransfer?.types || []).includes("Files")
    || Array.from(dataTransfer?.items || []).some((item) => item?.kind === "file");
}

export function dataTransferHasProfileImage(dataTransfer) {
  const files = Array.from(dataTransfer?.files || []);
  if (files.length) return Boolean(firstProfileImageFile(files));
  // During native drag-over the file list is protected and the OS may report
  // a custom package MIME. Allow the drop first; validate the real file's
  // extension in firstProfileImageFile once the drop exposes its name.
  return dataTransferHasFiles(dataTransfer);
}
