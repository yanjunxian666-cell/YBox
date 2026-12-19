import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../services/tauri";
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
  const mode = useWorkspace((state) => state.theme);
  const accent = useWorkspace((state) => state.accent);
  const uiFontSize = useWorkspace(state => state.uiFontSize);
  const tableFontSize = useWorkspace(state => state.tableFontSize);
  const tableMonospace = useWorkspace(state => state.tableMonospace);

  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--ui-size", uiFontSize + "px");
    style.setProperty("--table-size", tableFontSize + "px");
    style.setProperty("--table-family", tableMonospace ? "var(--code-family)" : "var(--ui-family)");
  }, [uiFontSize, tableFontSize, tableMonospace]);

  useEffect(() => {
    if (!isTauri()) return;
    // Let the native title bar resume tracking the OS when system mode is selected.
    void getCurrentWindow().setTheme(mode === "system" ? null : mode).catch((error) => {
      console.warn("无法同步窗口主题", error);
    });
  }, [mode]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.accent = accent;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#141416" : "#fafafa");
  }, [theme, accent]);
}

