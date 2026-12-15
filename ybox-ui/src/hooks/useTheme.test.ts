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
