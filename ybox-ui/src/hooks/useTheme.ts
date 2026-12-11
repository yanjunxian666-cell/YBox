import { useEffect } from "react";
import { useWorkspace } from "../stores/workspace";

export function useTheme() {
  const theme = useWorkspace((state) => state.theme);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      document.documentElement.classList.toggle("dark", resolved === "dark");
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "dark" ? "#15171b" : "#f7f8fa");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
}

