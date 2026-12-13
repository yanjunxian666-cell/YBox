import { useEffect, useSyncExternalStore } from "react";
import { useWorkspace } from "../stores/workspace";

const darkModeQuery = "(prefers-color-scheme: dark)";

function subscribeToSystemTheme(onChange: () => void) {
  const media = window.matchMedia(darkModeQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function systemPrefersDarkMode() {
  return window.matchMedia(darkModeQuery).matches;
}

export function useResolvedTheme() {
  const theme = useWorkspace((state) => state.theme);
  const systemDark = useSyncExternalStore(subscribeToSystemTheme, systemPrefersDarkMode);
  return theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
}

export function useTheme() {
  const theme = useResolvedTheme();
  const accent = useWorkspace((state) => state.accent);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.accent = accent;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#141416" : "#fafafa");
  }, [theme, accent]);
}

