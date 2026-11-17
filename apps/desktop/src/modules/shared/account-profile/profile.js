export function profileValueOrPlaceholder(value, placeholder) {
  return value ?? placeholder;
}

export function normalizeProfileForPreview(profile, defaults = {}) {
  return {
    nickname: profile?.nickname || defaults.nickname || "MAX",
    avatar: profile?.avatar || "",
    cover: profile?.cover || "",
    signature: profileValueOrPlaceholder(profile?.signature, defaults.signature || "认真生活，也认真表达。"),
  };
}
