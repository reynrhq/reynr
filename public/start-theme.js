// Runs before anything is painted, so that a light app does not start dark. The rest of the theme is set in main.tsx.
try {
  var saved = JSON.parse(localStorage.getItem("reynr.settings.v1") || "null");
  var theme = saved && saved.theme;
  if (theme === "system") theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
} catch (e) {
  // Nothing saved can be read: the app starts with its defaults.
}
