(() => {
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    let preference;
    try {
      preference = JSON.parse(localStorage.getItem('draftforge.settings.v1'))?.theme;
    } catch {
      // The system preference remains available when local storage is unavailable.
    }
    document.documentElement.dataset.theme = preference === 'light' || preference === 'dark'
      ? preference : systemTheme.matches ? 'dark' : 'light';
  }
  window.addEventListener('draftforge:theme-change', apply);
  window.addEventListener('storage', (event) => {
    if (event.key === 'draftforge.settings.v1' || event.key === null) apply();
  });
  systemTheme.addEventListener('change', apply);
  apply();
})();
