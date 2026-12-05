// Shared translation helpers for the Creator and User apps.
//
// Each app ships one flat JSON dictionary per language (`en.json`, `de.json`, …).
// Keys are dotted names ("face.tabs.look"); values may contain {placeholders}.
// Adding a language = adding a dictionary and listing it in the app's `locales`.
//
// Locale choice: an explicit user choice wins; otherwise the first supported
// system language (navigator.languages / OS locale); English is the fallback for
// every other language and for keys missing in a translation.

export const FALLBACK = 'en';

// "de-AT" -> "de"
export const baseLanguage = (tag) => String(tag || '').toLowerCase().split(/[-_]/)[0];

// First supported language from a list of BCP 47 tags, else the fallback.
export function detectLocale(supported, preferred = globalThis.navigator?.languages ?? []) {
  const list = Array.isArray(preferred) ? preferred : [preferred];
  for (const tag of list) {
    const lang = baseLanguage(tag);
    if (supported.includes(lang)) return lang;
  }
  return FALLBACK;
}

// t(key, vars): translation in `locale`, else English, else the key itself (visible in
// the UI, so a missing entry is noticed instead of silently showing nothing).
export function createTranslator(dictionaries, locale) {
  const primary = dictionaries[locale] ?? {};
  const fallback = dictionaries[FALLBACK] ?? {};
  return (key, vars) => {
    const text = primary[key] ?? fallback[key] ?? key;
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
  };
}

// Keys present in English but missing in another dictionary (for checks and tests).
export function missingKeys(dictionaries) {
  const base = Object.keys(dictionaries[FALLBACK] ?? {});
  return Object.fromEntries(Object.entries(dictionaries)
    .filter(([lang]) => lang !== FALLBACK)
    .map(([lang, dict]) => [lang, base.filter((k) => !(k in dict))]));
}
