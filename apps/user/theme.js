// Theme before first paint (no flash): stored choice, else the system setting.
try {
  const t = JSON.parse(localStorage.getItem('aic-user') || '{}').theme;
  const dark = t && t !== 'system' ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
} catch { /* storage unavailable */ }
window.__errors = [];
window.addEventListener('error', (e) => window.__errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__errors.push(String(e.reason)));
