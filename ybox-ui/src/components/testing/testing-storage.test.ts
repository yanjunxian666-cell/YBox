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

import { hydrateTestingStorage, readTestingSection, testingStorageKeys, writeTestingSection } from "./testing-storage";

beforeEach(() => {
  invokeMock.mockReset();
  state.tauri = false;
  localStorage.clear();
});

describe("testing storage", () => {
  it("writes to localStorage in browser preview", async () => {
    await expect(writeTestingSection("cases", [{ id: "c1" }])).resolves.toBe(true);
    expect(JSON.parse(localStorage.getItem(testingStorageKeys.cases) ?? "[]")).toEqual([{ id: "c1" }]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("writes to backend when running in Tauri", async () => {
    state.tauri = true;
    invokeMock.mockResolvedValue(undefined);
    await expect(writeTestingSection("cookies", [{ name: "sid" }])).resolves.toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("save_testing_section", { section: "cookies", data: [{ name: "sid" }] });
  });

  it("reports backend persistence failures", async () => {
    state.tauri = true;
    invokeMock.mockRejectedValue(new Error("测试数据超过 16 MiB 存储上限"));
    await expect(writeTestingSection("cases", [{ id: "c1" }])).resolves.toBe(false);
  });

  it("serializes backend writes per section", async () => {
    state.tauri = true;
    const calls: unknown[] = [];
    const resolvers: Array<() => void> = [];
    invokeMock.mockImplementation((_command: string, args: { data: unknown }) => {
      calls.push(args.data);
      return new Promise<void>((resolve) => resolvers.push(resolve));
    });
    writeTestingSection("cases", ["first"]);
    writeTestingSection("cases", ["second"]);
    expect(calls).toEqual([["first"]]);
    resolvers[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([["first"], ["second"]]);
    resolvers[1]();
  });

  it("hydrates from backend even when localStorage quota is full and migrates local sections", async () => {
    state.tauri = true;
    invokeMock.mockImplementation((command: string) => {
      if (command === "get_testing_data") return Promise.resolve({ cases: [{ id: "remote" }] });
      if (command === "save_testing_section") return Promise.resolve();
      return Promise.reject(new Error(`unexpected ${command}`));
    });
    localStorage.setItem(testingStorageKeys.reports, JSON.stringify([{ id: "local-report" }]));
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    await hydrateTestingStorage();
    setItem.mockRestore();
    expect(readTestingSection("cases", [])).toEqual([{ id: "remote" }]);
    expect(readTestingSection("reports", [])).toEqual([{ id: "local-report" }]);
    expect(invokeMock).toHaveBeenCalledWith("save_testing_section", { section: "reports", data: [{ id: "local-report" }] });
  });
});
