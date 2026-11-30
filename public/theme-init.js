(function initParsaPlanTheme() {
  try {
    var p = localStorage.getItem('parsaplan_theme_preference');
    var l = localStorage.getItem('parsaplan_dark_mode');
    var m = document.querySelector('meta[name="color-scheme"]');
    var scheme =
      p === 'light' || p === 'dark'
        ? p
        : p !== 'system' && (l === 'true' || l === 'false')
          ? l === 'true'
            ? 'dark'
            : 'light'
          : 'light dark';
    if (m) m.setAttribute('content', scheme);
    if (
      scheme === 'dark' ||
      (scheme === 'light dark' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches)
    ) {
      document.documentElement.classList.add('dark');
    }
  } catch (_) {}
})();
