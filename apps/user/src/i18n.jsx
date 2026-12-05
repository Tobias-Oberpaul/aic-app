// App language: the system language (from the OS via the main process) unless the
// user picked one; English for every other language. Dictionaries: src/locales/<lang>.json.
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { createTranslator, detectLocale } from '../../../packages/i18n/index.js';
import en from './locales/en.json';
import de from './locales/de.json';

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'de', label: 'Deutsch' },
];
const DICTIONARIES = { en, de };
const SUPPORTED = LANGUAGES.map((l) => l.code);
const KEY = 'aic-user';

const readPrefs = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
export function savePref(name, value) {
  const p = readPrefs();
  if (value === undefined) delete p[name]; else p[name] = value;
  localStorage.setItem(KEY, JSON.stringify(p));
}
export const loadPref = (name, fallback) => readPrefs()[name] ?? fallback;

const I18n = createContext(null);

export function I18nProvider({ children }) {
  const [choice, setChoice] = useState(() => readPrefs().lang ?? null);   // null = follow the system
  const [system, setSystem] = useState(() => detectLocale(SUPPORTED));
  useEffect(() => {
    // the OS list is more reliable than navigator.languages inside Electron
    window.aic?.getApp().then((a) => setSystem(detectLocale(SUPPORTED, a.languages)));
  }, []);
  const lang = choice && SUPPORTED.includes(choice) ? choice : system;
  const value = useMemo(() => ({
    lang,
    system,
    following: !choice,
    t: createTranslator(DICTIONARIES, lang),
    setLang(next) { setChoice(next); savePref('lang', next ?? undefined); },
  }), [lang, system, choice]);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  return <I18n.Provider value={value}>{children}</I18n.Provider>;
}

export const useI18n = () => useContext(I18n);
