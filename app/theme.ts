import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
type ResolvedTheme = 'light' | 'dark';
const storageKey = 'axc-decision-theme';
const query = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(storageKey);
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'dark';
  } catch { return 'dark'; }
}
let preference = readPreference();
function resolve(): ResolvedTheme {
  return preference === 'system' ? (query.matches ? 'dark' : 'light') : preference;
}
function apply() {
  if (resolve() === 'dark') document.body.setAttribute('theme-mode', 'dark');
  else document.body.removeAttribute('theme-mode');
  listeners.forEach(listener => listener());
}
apply();
query.addEventListener('change', apply);

export function setThemePreference(next: ThemePreference) {
  preference = next;
  try {
    if (next === 'system') window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, next);
  } catch { /* Theme still applies for this session when storage is unavailable. / 存储不可用时主题仍在当前会话生效。 */ }
  apply();
}
function subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }
export function useThemePreference() { return useSyncExternalStore(subscribe, () => preference); }
export function useResolvedTheme() { return useSyncExternalStore(subscribe, resolve); }
