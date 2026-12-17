import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, state } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  state: { tauri: false },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("../../services/tauri", () => ({
  isTauri: () => state.tauri,
}));

import { hydrateTestingStorage, testingStorageKeys, writeTestingSection } from "./testing-storage";

beforeEach(() => {
  invokeMock.mockReset();
  state.tauri = false;
  localStorage.clear();
});

describe("testing storage", () => {
  it("writes to localStorage in browser preview", () => {
    expect(writeTestingSection("cases", [{ id: "c1" }])).toBe(true);
    expect(JSON.parse(localStorage.getItem(testingStorageKeys.cases) ?? "[]")).toEqual([{ id: "c1" }]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("writes to backend when running in Tauri", () => {
    state.tauri = true;
    invokeMock.mockResolvedValue(undefined);
    expect(writeTestingSection("cookies", [{ name: "sid" }])).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("save_testing_section", { section: "cookies", data: [{ name: "sid" }] });
  });

  it("hydrates from backend and migrates local sections", async () => {
    state.tauri = true;
    invokeMock.mockImplementation((command: string) => {
      if (command === "get_testing_data") return Promise.resolve({ cases: [{ id: "remote" }] });
      if (command === "save_testing_section") return Promise.resolve();
      return Promise.reject(new Error(`unexpected ${command}`));
    });
    localStorage.setItem(testingStorageKeys.reports, JSON.stringify([{ id: "local-report" }]));
    await hydrateTestingStorage();
    expect(JSON.parse(localStorage.getItem(testingStorageKeys.cases) ?? "[]")).toEqual([{ id: "remote" }]);
    expect(invokeMock).toHaveBeenCalledWith("save_testing_section", { section: "reports", data: [{ id: "local-report" }] });
  });
});
