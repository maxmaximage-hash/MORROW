// This is a derived storage index, not a second source of media truth. Keep it
// in step with image edits so a normal Host save doesn't remount open editors.
export function mediaFileIndex(images = []) {
  return (Array.isArray(images) ? images : []).slice(0, 9).map((image) => {
    const source = typeof image === "string" ? image : image?.src || image?.thumbSrc || "";
    try { return new URL(source, "http://127.0.0.1").pathname.split("/").pop(); }
    catch { return ""; }
  });
}
