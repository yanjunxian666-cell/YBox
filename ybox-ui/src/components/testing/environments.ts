import type { Environment } from "./test-cases";

export const environmentsStorageKey = "ybox.testing.environments.v1";
export const environmentExportFormat = "ybox-test-environments";
const variableNamePattern = /^[A-Za-z_][\w.-]*$/;
const maxEnvironments = 20;
const maxVariables = 50;

export interface TestEnvironment {
  id: string;
  name: string;
  variables: Environment;
}

export interface EnvironmentState {
  activeId: string;
  environments: TestEnvironment[];
}

export function createEnvironmentState(): EnvironmentState {
  const id = crypto.randomUUID();
  return { activeId: id, environments: [{ id, name: "默认环境", variables: {} }] };
}

function normalizeVariables(raw: unknown): Environment {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const variables: Environment = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>).slice(0, maxVariables)) {
    if (variableNamePattern.test(name) && typeof value === "string") variables[name] = value;
  }
  return variables;
}

export function normalizeEnvironmentState(raw: unknown): EnvironmentState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return createEnvironmentState();
  const source = raw as { activeId?: unknown; environments?: unknown };
  if (!Array.isArray(source.environments)) return createEnvironmentState();
  const seen = new Set<string>();
  const environments: TestEnvironment[] = [];
  for (const item of source.environments.slice(0, maxEnvironments)) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name.trim().slice(0, 80) : "";
    if (!name) continue;
    let id = typeof entry.id === "string" && entry.id ? entry.id : crypto.randomUUID();
    if (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    environments.push({ id, name, variables: normalizeVariables(entry.variables) });
  }
  if (!environments.length) return createEnvironmentState();
  const activeId = typeof source.activeId === "string" && environments.some((entry) => entry.id === source.activeId)
    ? source.activeId
    : environments[0].id;
  return { activeId, environments };
}

export function readEnvironments(): EnvironmentState {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(environmentsStorageKey) ?? "null");
    return raw === null ? createEnvironmentState() : normalizeEnvironmentState(raw);
  } catch {
    return createEnvironmentState();
  }
}

export function activeEnvironment(state: EnvironmentState): TestEnvironment {
  return state.environments.find((entry) => entry.id === state.activeId) ?? state.environments[0];
}

export function activeVariables(state: EnvironmentState): Environment {
  return activeEnvironment(state)?.variables ?? {};
}

export function exportEnvironments(state: EnvironmentState): string {
  return JSON.stringify({
    format: environmentExportFormat,
    version: 1,
    activeId: state.activeId,
    environments: state.environments,
  }, null, 2);
}

export function parseEnvironments(text: string): EnvironmentState {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("环境变量文件不是有效的 JSON。");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("环境变量文件格式无效。");
  const source = data as { format?: unknown; activeId?: unknown; environments?: unknown };
  if (source.format !== undefined && source.format !== environmentExportFormat) {
    throw new Error("环境变量文件格式无效。");
  }
  if (!Array.isArray(source.environments) || !source.environments.length) {
    throw new Error("环境变量文件中没有环境。");
  }
  if (source.environments.length > maxEnvironments) {
    throw new Error(`环境数量不能超过 ${maxEnvironments} 个。`);
  }
  const seenNames = new Set<string>();
  const environments: TestEnvironment[] = [];
  const idMap = new Map<string, string>();
  for (const raw of source.environments) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("环境条目格式无效。");
    const entry = raw as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name) throw new Error("环境名称不能为空。");
    if (name.length > 80) throw new Error("环境名称不能超过 80 个字符。");
    if (seenNames.has(name)) throw new Error(`环境名称重复：${name}`);
    seenNames.add(name);
    const rawVariables = entry.variables;
    if (!rawVariables || typeof rawVariables !== "object" || Array.isArray(rawVariables)) {
      throw new Error(`环境 ${name} 的 variables 需要键值对象。`);
    }
    const entries = Object.entries(rawVariables as Record<string, unknown>);
    if (entries.length > maxVariables) throw new Error(`环境 ${name} 的变量不能超过 ${maxVariables} 项。`);
    const variables: Environment = {};
    for (const [variable, value] of entries) {
      if (!variableNamePattern.test(variable)) throw new Error(`变量名无效：${variable}`);
      if (typeof value !== "string" || value.length > 4096) throw new Error(`变量 ${variable} 的值格式无效。`);
      variables[variable] = value;
    }
    const originalId = typeof entry.id === "string" ? entry.id : "";
    const id = originalId && ![...idMap.values()].includes(originalId) ? originalId : crypto.randomUUID();
    if (originalId) idMap.set(originalId, id);
    environments.push({ id, name, variables });
  }
  const requestedActive = typeof source.activeId === "string" ? idMap.get(source.activeId) : undefined;
  return { activeId: requestedActive ?? environments[0].id, environments };
}
