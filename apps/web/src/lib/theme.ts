import type { CompanyTheme } from "@routiq/contracts";

/**
 * Light or dark is a device preference, not workspace data: it lives in localStorage and
 * never travels through a command. The store is plain module state so the stored
 * theme can be applied before React mounts — a paint in the wrong theme is worse
 * than any of the state libraries would be worth.
 */
export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "routiq-theme";

export const themeModes: readonly ThemeMode[] = ["light", "dark", "system"];

const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

/** Storage access throws in private-mode browsers, so every read is guarded. */
function readStoredMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

function writeStoredMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // A device that refuses storage still gets the theme for this session.
  }
}

function systemQuery(): MediaQueryList | undefined {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(SYSTEM_DARK_QUERY)
    : undefined;
}

let mode: ThemeMode | undefined;
const listeners = new Set<() => void>();
let detachSystemListener: (() => void) | undefined;

function currentMode(): ThemeMode {
  if (mode === undefined) mode = readStoredMode();
  return mode;
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** Mirrors each theme's `--background` in styles.css; a meta tag cannot read a CSS variable. */
export const BROWSER_CHROME_COLOR: Readonly<Record<CompanyTheme, Record<ResolvedTheme, string>>> = {
  ROUTIQ: { light: "#ffffff", dark: "#0a0a0a" },
  OCEAN: { light: "#ffffff", dark: "#090f17" },
  FOREST: { light: "#ffffff", dark: "#09100d" },
  PLUM: { light: "#ffffff", dark: "#110c15" },
};

export const isCompanyTheme = (value: unknown): value is CompanyTheme =>
  typeof value === "string" && Object.hasOwn(BROWSER_CHROME_COLOR, value);

const shownCompanyTheme = (): CompanyTheme => {
  const shown = document.documentElement.dataset.theme;
  return isCompanyTheme(shown) ? shown : "ROUTIQ";
};

function apply(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  // Without color-scheme the native controls and scrollbars stay light.
  root.style.colorScheme = resolved;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", BROWSER_CHROME_COLOR[shownCompanyTheme()][resolved]);
}

/** Draws the whole app in the company's theme; undefined is ROUTIQ's. */
export function showCompanyTheme(theme: CompanyTheme | undefined): void {
  const root = document.documentElement;
  if (theme === undefined || theme === "ROUTIQ") delete root.dataset.theme;
  else root.dataset.theme = theme;
  apply(getResolvedTheme());
}

export function resolveTheme(themeMode: ThemeMode): ResolvedTheme {
  if (themeMode !== "system") return themeMode;
  return systemQuery()?.matches === true ? "dark" : "light";
}

export function getThemeMode(): ThemeMode {
  return currentMode();
}

export function getResolvedTheme(): ResolvedTheme {
  return resolveTheme(currentMode());
}

export function setThemeMode(next: ThemeMode): void {
  mode = next;
  writeStoredMode(next);
  apply(resolveTheme(next));
  emit();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Applies the stored theme and starts following the OS preference. Call this
 * synchronously at startup, before the first render, and again to re-read
 * storage; it is idempotent and replaces its own media listener.
 */
export function initTheme(): void {
  detachSystemListener?.();
  detachSystemListener = undefined;

  mode = readStoredMode();
  apply(resolveTheme(mode));

  const query = systemQuery();
  if (query === undefined) return;

  const onChange = () => {
    if (currentMode() !== "system") return;
    apply(resolveTheme("system"));
    emit();
  };
  query.addEventListener("change", onChange);
  detachSystemListener = () => query.removeEventListener("change", onChange);
}
