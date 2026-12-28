// Day or night before first paint. Same rule as src/utils/theme.ts.
(function () {
  var mode;
  try {
    var pref = localStorage.getItem('sattari-theme-pref-v1');
    if (pref === 'day' || pref === 'night') mode = pref;
  } catch {
    /* storage can be unavailable */
  }
  if (!mode) {
    if (matchMedia('(prefers-color-scheme: light)').matches) mode = 'day';
    else mode = 'night';
  }
  document.documentElement.dataset.theme = mode;
})();
