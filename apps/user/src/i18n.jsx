import { createTranslator } from '../../../packages/i18n/index.js';
import en from './locales/en.json';

const i18n = { t: createTranslator({ en }, 'en') };
const KEY = 'aic-user';

const readPrefs = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
export function savePref(name, value) {
  const p = readPrefs();
  if (value === undefined) delete p[name]; else p[name] = value;
  localStorage.setItem(KEY, JSON.stringify(p));
}
export const loadPref = (name, fallback) => readPrefs()[name] ?? fallback;

export const useI18n = () => i18n;
