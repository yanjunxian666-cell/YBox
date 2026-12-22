import { createSectionStore } from "./section-store";

export type AppSection =
  | "servers"
  | "monitors"
  | "speed_reports"
  | "network_checks"
  | "sql_drafts"
  | "recent_probes"
  | "last_probes"
  | "agent_mode";

export const appStorageKeys: Record<AppSection, string> = {
  servers: "ybox.ops.servers",
  monitors: "ybox.ops.monitors",
  speed_reports: "ybox.speed-test-reports",
  network_checks: "ybox.network-check-history",
  sql_drafts: "ybox.sql-drafts",
  recent_probes: "ybox.network-check-recent",
  last_probes: "ybox.network-check-last",
  agent_mode: "ybox.assistant.agent",
};

const SQL_DRAFT_PREFIX = "ybox.sql-draft.";

function isDraftMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((entry) => typeof entry === "string");
}

function localSqlDrafts(): Record<string, string> {
  const drafts: Record<string, string> = {};
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(SQL_DRAFT_PREFIX)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) drafts[key] = value;
    }
  } catch {
    // localStorage 不可用时只使用已加载的草稿。
  }
  return drafts;
}

function mirrorSqlDrafts(value: unknown) {
  if (!isDraftMap(value)) return;
  for (const [key, sql] of Object.entries(value)) {
    if (!key.startsWith(SQL_DRAFT_PREFIX)) continue;
    try {
      localStorage.setItem(key, sql);
    } catch {
      // 单条草稿镜像失败时，读取仍使用内存中的后端数据。
    }
  }
}

const store = createSectionStore<AppSection>({
  keys: appStorageKeys,
  getCommand: "get_app_data",
  saveCommand: "save_app_section",
  validSection: (section, value) => section !== "sql_drafts" || isDraftMap(value),
  readLocalHydration: (section, readLocal) => {
    if (section !== "sql_drafts") return readLocal(section);
    const aggregate = readLocal(section);
    const merged = isDraftMap(aggregate) ? aggregate : localSqlDrafts();
    return Object.keys(merged).length ? merged : undefined;
  },
  mirror: (section, data) => {
    if (section === "sql_drafts") mirrorSqlDrafts(data);
  },
});

export const readAppSection = store.read;
export const writeAppSection = store.write;
export const hydrateAppStorage = store.hydrate;
export const resetAppStorageForTests = store.resetForTests;

export function readSqlDraft(keys: string[]): string | undefined {
  const stored = readAppSection<unknown>("sql_drafts", undefined);
  const map = isDraftMap(stored) ? stored : undefined;
  if (map) {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    }
  }
  if (store.isHydrated()) return undefined;
  try {
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null) return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function writeSqlDraft(key: string, sql: string) {
  try {
    localStorage.setItem(key, sql);
  } catch {
    // 单条镜像失败时仍写入聚合草稿。
  }
  const stored = store.isHydrated() ? store.peek("sql_drafts") : store.readLocal("sql_drafts");
  const current: Record<string, string> = isDraftMap(stored) ? { ...stored } : { ...localSqlDrafts() };
  current[key] = sql;
  void writeAppSection("sql_drafts", current);
}
