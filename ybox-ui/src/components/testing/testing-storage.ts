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
const pendingWrites: Partial<Record<TestingSection, Promise<unknown>>> = {};

function queueBackendWrite(section: TestingSection, data: unknown): Promise<unknown> {
  const previous = pendingWrites[section];
  if (!previous) {
    const current = invoke("save_testing_section", { section, data }).catch(() => undefined);
    pendingWrites[section] = current;
    void current.finally(() => {
      if (pendingWrites[section] === current) delete pendingWrites[section];
    });
    return current;
  }
  const next = previous
    .catch(() => undefined)
    .then(() => invoke("save_testing_section", { section, data }))
    .catch(() => undefined);
  pendingWrites[section] = next;
  return next;
}

export function writeTestingSection(section: TestingSection, data: unknown): boolean {
  let stored = false;
  try {
    localStorage.setItem(testingStorageKeys[section], JSON.stringify(data));
    stored = true;
  } catch {
    // localStorage 不可用时仍尝试写入后端存储。
  }
  if (isTauri()) {
    void queueBackendWrite(section, data);
    return true;
  }
  return stored;
}

export async function hydrateTestingStorage(): Promise<void> {
  if (!isTauri()) return;
  let stored: Record<string, unknown>;
  try {
    stored = await invoke<Record<string, unknown>>("get_testing_data");
  } catch {
    return;
  }
  const migrations: Promise<unknown>[] = [];
  for (const section of sections) {
    if (stored && Object.prototype.hasOwnProperty.call(stored, section)) {
      try {
        localStorage.setItem(testingStorageKeys[section], JSON.stringify(stored[section]));
      } catch {
        // 忽略 localStorage 写入失败，页面会回退到默认值。
      }
      continue;
    }
    const local = localStorage.getItem(testingStorageKeys[section]);
    if (local === null) continue;
    try {
      const parsed: unknown = JSON.parse(local);
      migrations.push(queueBackendWrite(section, parsed));
    } catch {
      // 旧数据不是合法 JSON 时跳过迁移。
    }
  }
  await Promise.all(migrations);
}
