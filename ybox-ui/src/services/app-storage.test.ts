import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, state } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  state: { tauri: false },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@/services/tauri", () => ({
  isTauri: () => state.tauri,
}));

import { appStorageKeys, hydrateAppStorage, readAppSection, readSqlDraft, resetAppStorageForTests, writeAppSection, writeSqlDraft } from "./app-storage";

beforeEach(() => {
  invokeMock.mockReset();
  state.tauri = false;
  localStorage.clear();
  resetAppStorageForTests();
});

describe("app storage", () => {
  it("mirrors section writes and migrates local data to the backend", async () => {
    await expect(writeAppSection("servers", [{ id: "s1" }])).resolves.toBe(true);
    expect(JSON.parse(localStorage.getItem(appStorageKeys.servers) ?? "[]")).toEqual([{ id: "s1" }]);

    state.tauri = true;
    invokeMock.mockImplementation((command: string) => {
      if (command === "get_app_data") return Promise.resolve({ monitors: [{ id: "m1", url: "https://example.com" }] });
      return Promise.resolve();
    });
    localStorage.setItem(appStorageKeys.servers, JSON.stringify([{ id: "local" }]));
    await hydrateAppStorage();
    expect(readAppSection("monitors", [])).toEqual([{ id: "m1", url: "https://example.com" }]);
    expect(readAppSection("servers", [])).toEqual([{ id: "local" }]);
    expect(invokeMock).toHaveBeenCalledWith("save_app_section", { section: "servers", data: [{ id: "local" }] });
  });

  it("keeps sql drafts readable from individual keys and the aggregated section", () => {
    localStorage.setItem("ybox.sql-draft.primary", "SELECT 1");
    expect(readSqlDraft(["ybox.sql-draft.primary"])).toBe("SELECT 1");
    writeSqlDraft("ybox.sql-draft.primary", "SELECT 2");
    expect(localStorage.getItem("ybox.sql-draft.primary")).toBe("SELECT 2");
    expect(JSON.parse(localStorage.getItem(appStorageKeys.sql_drafts) ?? "{}")).toMatchObject({
      "ybox.sql-draft.primary": "SELECT 2",
    });
  });

  it("keeps saved sql drafts when a later edit no longer has the old browser keys", async () => {
    localStorage.setItem(appStorageKeys.sql_drafts, JSON.stringify({ "ybox.sql-draft.primary": "SELECT 1" }));
    localStorage.setItem("ybox.sql-draft.stale", "SELECT old");
    await hydrateAppStorage();
    writeSqlDraft("ybox.sql-draft.secondary", "SELECT 2");
    expect(readSqlDraft(["ybox.sql-draft.primary"])).toBe("SELECT 1");
    expect(readSqlDraft(["ybox.sql-draft.secondary"])).toBe("SELECT 2");
    expect(readSqlDraft(["ybox.sql-draft.stale"])).toBeUndefined();
  });

  it("syncs memory when another window updates a mirrored section", async () => {
    await hydrateAppStorage();
    expect(readAppSection("servers", [])).toEqual([]);
    window.dispatchEvent(new StorageEvent("storage", {
      key: appStorageKeys.servers,
      newValue: JSON.stringify([{ id: "from-other-window" }]),
    }));
    expect(readAppSection("servers", [])).toEqual([{ id: "from-other-window" }]);
    window.dispatchEvent(new StorageEvent("storage", {
      key: appStorageKeys.servers,
      newValue: null,
    }));
    expect(readAppSection("servers", [])).toEqual([]);
  });
});
