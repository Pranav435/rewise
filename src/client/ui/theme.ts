/**
 * Appearance: light, dark or follow the system. Stored per device in localStorage (a viewer convenience,
 * not report data). index.html applies the stored choice before first paint with the same key, so a forced
 * theme never flashes the other one.
 */
export type ThemeMode = "system" | "light" | "dark";

export const THEME_KEY = "rewise:theme";
export const THEME_LABELS: Readonly<Record<ThemeMode, string>> = {
  system: "System default",
  light: "Light",
  dark: "Dark",
};
/** Page background per scheme, for the browser's theme-color (status bar on phones). */
const THEME_COLOR = { light: "#f2f1ee", dark: "#121212" } as const;

const listeners = new Set<() => void>();

function read(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

let current: ThemeMode = typeof window === "undefined" ? "system" : read();

export function getTheme(): ThemeMode {
  return current;
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Puts the mode on <html data-theme> and points both theme-color metas at the chosen background. */
export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "system") delete root.dataset.theme;
  else root.dataset.theme = mode;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  for (const m of metas) {
    const scheme = m.media.includes("dark") ? "dark" : "light";
    m.content = mode === "system" ? THEME_COLOR[scheme] : THEME_COLOR[mode];
  }
}

export function setTheme(mode: ThemeMode): void {
  current = mode;
  try {
    if (mode === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
  applyTheme(mode);
  listeners.forEach((l) => l());
}
