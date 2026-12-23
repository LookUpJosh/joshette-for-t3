import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "zeus.theme";
const LEGACY_THEME_STORAGE_KEY = "joshette.theme";
export const LIGHT_THEME_COLOR = "#FFFFFF";
export const DARK_THEME_COLOR = "#120E17";

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function getStoredThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const raw =
      window.localStorage.getItem(THEME_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (isThemePreference(raw)) return raw;
  } catch {
    // ignore storage errors (private browsing / restricted storage)
  }
  return "system";
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  return pref === "system" ? getSystemTheme() : pref;
}

function syncMetaThemeColor(pref: ThemePreference, resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const head = document.head;
  if (!head) return;

  const targetColor = resolved === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;

  // Replace any initial media-aware theme-color tags with a single live-managed meta tag
  // so iOS Safari and Home Screen PWAs update immediately both on system changes and manual overrides.
  const existing = Array.from(head.querySelectorAll('meta[name="theme-color"]'));
  let managed = existing.find((el) => el.getAttribute("data-zeus-managed") === "true") as
    | HTMLMetaElement
    | undefined;

  for (const el of existing) {
    if (el !== managed) {
      el.remove();
    }
  }

  if (!managed) {
    managed = document.createElement("meta");
    managed.name = "theme-color";
    managed.setAttribute("data-zeus-managed", "true");
    head.appendChild(managed);
  }
  managed.setAttribute("content", targetColor);
  managed.setAttribute("data-theme-pref", pref);

  // Sync iOS standalone PWA status bar style
  const statusBar = head.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (statusBar) {
    statusBar.setAttribute("content", resolved === "dark" ? "black-translucent" : "default");
  }
}

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.setAttribute("data-theme", resolved);
    root.setAttribute("data-theme-pref", pref);
  }
  syncMetaThemeColor(pref, resolved);
  return resolved;
}

export function initTheme(): ResolvedTheme {
  return applyTheme(getStoredThemePreference());
}

export function persistThemePreference(pref: ThemePreference): ResolvedTheme {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // ignore storage errors
    }
  }
  return applyTheme(pref);
}

export function useThemePreference() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => getStoredThemePreference());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(getStoredThemePreference()),
  );

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    const resolved = persistThemePreference(next);
    setResolvedTheme(resolved);
  }, []);

  const cyclePreference = useCallback(() => {
    setPreferenceState((current) => {
      const next: ThemePreference =
        current === "system" ? "dark" : current === "dark" ? "light" : "system";
      const resolved = persistThemePreference(next);
      setResolvedTheme(resolved);
      return next;
    });
  }, []);

  useEffect(() => {
    const resolved = applyTheme(preference);
    setResolvedTheme(resolved);

    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handleMediaChange = () => {
      const nextResolved = applyTheme(preference);
      setResolvedTheme(nextResolved);
    };

    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handleMediaChange);
    } else if (typeof mq.addListener === "function") {
      mq.addListener(handleMediaChange);
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const stored = getStoredThemePreference();
      setPreferenceState(stored);
      setResolvedTheme(applyTheme(stored));
    };

    window.addEventListener("storage", handleStorage);

    return () => {
      if (typeof mq.removeEventListener === "function") {
        mq.removeEventListener("change", handleMediaChange);
      } else if (typeof mq.removeListener === "function") {
        mq.removeListener(handleMediaChange);
      }
      window.removeEventListener("storage", handleStorage);
    };
  }, [preference]);

  return {
    preference,
    resolvedTheme,
    setPreference,
    cyclePreference,
  };
}
