import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export type TestingSection = "cases" | "reports" | "benchmarks" | "saved_requests" | "request_history" | "environments" | "cookies";

export const testingStorageKeys: Record<TestingSection, string> = {
  cases: "ybox.testing.cases.v1",
  reports: "ybox.testing.case-reports.v1",
  benchmarks: "ybox.testing.localBenchmarks.v1",
  saved_requests: "ybox.testing.saved-requests.v1",
  request_history: "ybox.testing.request-history.v1",
  environments: "ybox.testing.environments.v1",
  cookies: "ybox.testing.cookies.v1",
};

const sections = Object.keys(testingStorageKeys) as TestingSection[];
const memory = new Map<TestingSection, unknown>();
const pendingWrites: Partial<Record<TestingSection, Promise<boolean>>> = {};
let hydrated = false;

function readLocal(section: TestingSection): unknown | undefined {
  try {
    const raw = localStorage.getItem(testingStorageKeys[section]);
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function queueBackendWrite(section: TestingSection, data: unknown): Promise<boolean> {
  const run = () => invoke("save_testing_section", { section, data }).then(() => true).catch(() => false);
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

export function readTestingSection<T>(section: TestingSection, fallback: T): T {
  if (hydrated) return memory.has(section) ? memory.get(section) as T : fallback;
  const local = readLocal(section);
  return local === undefined ? fallback : local as T;
}

export async function writeTestingSection(section: TestingSection, data: unknown): Promise<boolean> {
  memory.set(section, data);
  let stored = false;
  try {
    localStorage.setItem(testingStorageKeys[section], JSON.stringify(data));
    stored = true;
  } catch {
    // localStorage 仅作为镜像缓存，配额不足时仍可从内存与后端读取。
  }
  if (isTauri()) return queueBackendWrite(section, data);
  return stored;
}

export async function hydrateTestingStorage(): Promise<void> {
  const migrations: Promise<boolean>[] = [];
  if (!isTauri()) {
    for (const section of sections) {
      const local = readLocal(section);
      if (local !== undefined) memory.set(section, local);
    }
    hydrated = true;
    return;
  }
  let stored: Record<string, unknown> | undefined;
  try {
    stored = await invoke<Record<string, unknown>>("get_testing_data");
  } catch {
    stored = undefined;
  }
  for (const section of sections) {
    if (stored && Object.prototype.hasOwnProperty.call(stored, section)) {
      const value = stored[section];
      memory.set(section, value);
      try {
        localStorage.setItem(testingStorageKeys[section], JSON.stringify(value));
      } catch {
        // localStorage 配额不足时忽略镜像写入，读取直接使用内存中的后端数据。
      }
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
