import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/services/tauri";

export type AppSection = "servers" | "monitors" | "speed_reports" | "network_checks" | "sql_drafts";

export const appStorageKeys: Record<AppSection, string> = {
  servers: "ybox.ops.servers",
  monitors: "ybox.ops.monitors",
  speed_reports: "ybox.speed-test-reports",
  network_checks: "ybox.network-check-history",
  sql_drafts: "ybox.sql-drafts",
};

const SQL_DRAFT_PREFIX = "ybox.sql-draft.";
const sections = Object.keys(appStorageKeys) as AppSection[];
const memory = new Map<AppSection, unknown>();
const pendingWrites: Partial<Record<AppSection, Promise<boolean>>> = {};
let hydrated = false;

export function resetAppStorageForTests() {
  memory.clear();
  hydrated = false;
  for (const section of sections) delete pendingWrites[section];
}

function runningInTauri() {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

function readLocal(section: AppSection): unknown | undefined {
  try {
    const raw = localStorage.getItem(appStorageKeys[section]);
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function writeLocal(section: AppSection, data: unknown) {
  try {
    localStorage.setItem(appStorageKeys[section], JSON.stringify(data));
  } catch {
    // localStorage 仅作为镜像缓存，配额不足时仍可从内存与后端读取。
  }
}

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

function queueBackendWrite(section: AppSection, data: unknown): Promise<boolean> {
  const run = () => invoke("save_app_section", { section, data }).then(() => true).catch(() => false);
  const previous = pendingWrites[section];
  if (!previous) {
    const current = run();
    pendingWrites[section] = current;
    void current.finally(() => {
      if (pendingWrites[section] === current) delete pendingWrites[section];
    });
    return current;
  }
  const next = previous.then(run, run);
  pendingWrites[section] = next;
  void next.finally(() => {
    if (pendingWrites[section] === next) delete pendingWrites[section];
  });
  return next;
}

export function readAppSection<T>(section: AppSection, fallback: T): T {
  if (hydrated) return memory.has(section) ? memory.get(section) as T : fallback;
  const local = readLocal(section);
  return local === undefined ? fallback : local as T;
}

export async function writeAppSection(section: AppSection, data: unknown): Promise<boolean> {
  memory.set(section, data);
  let stored = false;
  try {
    localStorage.setItem(appStorageKeys[section], JSON.stringify(data));
    stored = true;
  } catch {
    // localStorage 仅作为镜像缓存，配额不足时仍可从内存与后端读取。
  }
  if (section === "sql_drafts") mirrorSqlDrafts(data);
  if (runningInTauri()) return queueBackendWrite(section, data);
  return stored;
}

export function readSqlDraft(keys: string[]): string | undefined {
  const stored = readAppSection<unknown>("sql_drafts", undefined);
  const map = isDraftMap(stored) ? stored : undefined;
  if (map) {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    }
  }
  if (hydrated) return undefined;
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
  const stored = hydrated ? memory.get("sql_drafts") : readLocal("sql_drafts");
  const current: Record<string, string> = isDraftMap(stored) ? { ...stored } : { ...localSqlDrafts() };
  current[key] = sql;
  void writeAppSection("sql_drafts", current);
}

export async function hydrateAppStorage(): Promise<void> {
  const migrations: Promise<boolean>[] = [];
  if (!runningInTauri()) {
    for (const section of sections) {
      if (section === "sql_drafts") {
        const aggregate = readLocal(section);
        if (isDraftMap(aggregate)) {
          memory.set(section, aggregate);
          continue;
        }
        const merged = localSqlDrafts();
        if (Object.keys(merged).length) memory.set(section, merged);
        continue;
      }
      const local = readLocal(section);
      if (local !== undefined) memory.set(section, local);
    }
    hydrated = true;
    return;
  }
  let stored: Record<string, unknown> | undefined;
  try {
    stored = await invoke<Record<string, unknown>>("get_app_data");
  } catch {
    stored = undefined;
  }
  for (const section of sections) {
    if (section === "sql_drafts") {
      if (stored && Object.prototype.hasOwnProperty.call(stored, section) && isDraftMap(stored[section])) {
        memory.set(section, stored[section]);
        writeLocal(section, stored[section]);
        mirrorSqlDrafts(stored[section]);
        continue;
      }
      const aggregate = readLocal(section);
      const merged = isDraftMap(aggregate) ? aggregate : localSqlDrafts();
      if (Object.keys(merged).length) {
        memory.set(section, merged);
        if (stored !== undefined) migrations.push(queueBackendWrite(section, merged));
      }
      continue;
    }
    if (stored && Object.prototype.hasOwnProperty.call(stored, section)) {
      const value = stored[section];
      memory.set(section, value);
      writeLocal(section, value);
      continue;
    }
    const local = readLocal(section);
    if (local !== undefined) {
      memory.set(section, local);
      if (stored !== undefined) migrations.push(queueBackendWrite(section, local));
    }
  }
  hydrated = true;
  await Promise.all(migrations);
}
