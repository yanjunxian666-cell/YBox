import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkspace } from "../stores/workspace";
import { useTheme } from "./useTheme";

const setTheme = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme }) }));
vi.mock("../services/tauri", () => ({ isTauri: () => true }));

afterEach(() => {
  vi.unstubAllGlobals();
  useWorkspace.getState().setTheme("light");
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.accent;
  useWorkspace.setState({ uiFontSize: 13, tableFontSize: 14, tableMonospace: false });
  for (const name of ["--ui-size", "--table-size", "--table-family"]) document.documentElement.style.removeProperty(name);
});

it("syncs the saved theme and releases the native override in system mode", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const changeTheme = useWorkspace.getState().setTheme;
  changeTheme("dark");
  const hook = renderHook(useTheme);
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  act(() => changeTheme("light"));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  act(() => changeTheme("system"));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(setTheme.mock.calls).toEqual([["dark"], ["light"], [null]]);
  hook.unmount();
});

it("applies independent interface and data fonts immediately", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const hook = renderHook(useTheme);
  const style = document.documentElement.style;
  expect(style.getPropertyValue("--table-size")).toBe("14px");
  act(() => useWorkspace.getState().setSettings({ uiFontSize: 15, tableFontSize: 17, tableMonospace: true }));
  expect(style.getPropertyValue("--ui-size")).toBe("15px");
  expect(style.getPropertyValue("--table-size")).toBe("17px");
  expect(style.getPropertyValue("--table-family")).toBe("var(--code-family)");
  hook.unmount();
});
