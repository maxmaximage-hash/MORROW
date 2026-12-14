export const UI_THEME_STORAGE_KEY = "morrow.ui-theme";

export function readUiTheme() {
  try {
    return window.localStorage.getItem(UI_THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyUiTheme(theme) {
  document.documentElement.dataset.uiTheme = theme === "dark" ? "dark" : "light";
}
