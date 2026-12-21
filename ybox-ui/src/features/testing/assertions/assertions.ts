import { sensitive } from "@/features/testing/capture/capture-mask";
import type { HttpResponse } from "@/features/testing/request/http-client";

export type AssertionType = "status" | "header" | "json" | "regex" | "text" | "duration" | "size";
export type ValueOperator = "exists" | "equals" | "contains";

export type Assertion =
  | { id: string; enabled: boolean; type: "status"; min: string; max: string }
  | { id: string; enabled: boolean; type: "header"; name: string; operator: ValueOperator; value: string }
  | { id: string; enabled: boolean; type: "json"; path: string; operator: ValueOperator; value: string }
  | { id: string; enabled: boolean; type: "regex"; target: "body" | "headers"; pattern: string }
  | { id: string; enabled: boolean; type: "text"; value: string }
  | { id: string; enabled: boolean; type: "duration"; maxMs: string }
  | { id: string; enabled: boolean; type: "size"; maxBytes: string };

export const assertionTypes: ReadonlyArray<{ id: AssertionType; label: string }> = [
  { id: "status", label: "状态码" },
  { id: "header", label: "响应头" },
  { id: "json", label: "JSON 路径" },
  { id: "regex", label: "正则匹配" },
  { id: "text", label: "响应文本" },
  { id: "duration", label: "响应时间" },
  { id: "size", label: "响应大小" },
];

export const operatorLabels: Record<ValueOperator, string> = {
  exists: "存在",
  equals: "等于",
  contains: "包含",
};

export function newAssertion(type: AssertionType): Assertion {
  const id = crypto.randomUUID();
  switch (type) {
    case "status":
      return { id, enabled: true, type, min: "200", max: "299" };
    case "header":
      return { id, enabled: true, type, name: "content-type", operator: "contains", value: "json" };
    case "json":
      return { id, enabled: true, type, path: "$.code", operator: "equals", value: "0" };
    case "regex":
      return { id, enabled: true, type, target: "body", pattern: "" };
    case "text":
      return { id, enabled: true, type, value: "" };
    case "duration":
      return { id, enabled: true, type, maxMs: "1000" };
    case "size":
      return { id, enabled: true, type, maxBytes: "1048576" };
  }
}

export function cloneAssertions(assertions: Assertion[]): Assertion[] {
  return assertions.map((assertion) => ({ ...assertion }));
}

export function legacyAssertions(expectedStatus: number, expectedText: string, expectedDurationMs?: number): Assertion[] {
  const list: Assertion[] = [{ id: crypto.randomUUID(), enabled: true, type: "status", min: String(expectedStatus), max: String(expectedStatus) }];
  if (expectedText) list.push({ id: crypto.randomUUID(), enabled: true, type: "text", value: expectedText });
  if (expectedDurationMs !== undefined) list.push({ id: crypto.randomUUID(), enabled: true, type: "duration", maxMs: String(expectedDurationMs) });
  return list;
}

export interface AssertionOutcome {
  id: string;
  passed: boolean;
  partial?: boolean;
  description: string;
  actual?: string;
  sensitive?: boolean;
}

export function validateAssertions(assertions: Assertion[]): string | undefined {
  const enabled = assertions.filter((assertion) => assertion.enabled);
  if (!enabled.length) return "至少需要启用一条断言。";
  for (const assertion of enabled) {
    switch (assertion.type) {
      case "status": {
        const min = Number(assertion.min);
        const max = Number(assertion.max);
        if (!Number.isInteger(min) || !Number.isInteger(max) || min < 100 || max > 599 || min > max) {
          return "状态码断言需填写 100 至 599 之间且最小值不大于最大值的整数。";
        }
        break;
      }
      case "header":
        if (!assertion.name.trim()) return "响应头断言需要填写响应头名称。";
        if (assertion.operator !== "exists" && !assertion.value) return "响应头断言需要填写期望值。";
        break;
      case "json":
        if (!assertion.path.trim()) return "JSON 路径断言需要填写路径，例如 $.data.id。";
        if (assertion.operator !== "exists" && assertion.value === "") return "JSON 路径断言需要填写期望值。";
        break;
      case "regex":
        if (!assertion.pattern) return "正则匹配断言需要填写表达式。";
        try {
          new RegExp(assertion.pattern);
        } catch {
          return "正则表达式无效。";
        }
        break;
      case "text":
        if (!assertion.value) return "响应文本断言需要填写期望文本。";
        break;
      case "duration": {
        const max = Number(assertion.maxMs);
        if (!Number.isFinite(max) || max <= 0) return "响应时间断言需要填写大于 0 的毫秒数。";
        break;
      }
      case "size": {
        const max = Number(assertion.maxBytes);
        if (!Number.isFinite(max) || max <= 0) return "响应大小断言需要填写大于 0 的字节数。";
        break;
      }
    }
  }
  return undefined;
}

function compareValue(actual: unknown, operator: ValueOperator, expected: string): boolean {
  if (operator === "exists") return actual !== undefined;
  const text = typeof actual === "string"
    ? actual
    : actual === null
      ? "null"
      : typeof actual === "object"
        ? JSON.stringify(actual)
        : String(actual);
  return operator === "equals" ? text === expected : text.includes(expected);
}

export function readJsonPath(root: unknown, path: string): { found: boolean; value: unknown } {
  const normalized = path.trim().replace(/^\$/, "").replace(/^\./, "");
  if (!normalized) return { found: true, value: root };
  const tokens: Array<string | number> = [];
  const pattern = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(normalized))) {
    if (match[2] !== undefined) tokens.push(Number(match[2]));
    else if (match[1]) tokens.push(match[1]);
  }
  if (!tokens.length) return { found: false, value: undefined };
  let current: unknown = root;
  for (const token of tokens) {
    if (typeof token === "number") {
      if (!Array.isArray(current) || token >= current.length) return { found: false, value: undefined };
      current = current[token];
    } else {
      if (current === null || typeof current !== "object") {
        return { found: false, value: undefined };
      }
      if (Array.isArray(current)) {
        if (!/^\d+$/.test(token)) return { found: false, value: undefined };
        const arrayIndex = Number(token);
        if (arrayIndex >= current.length) return { found: false, value: undefined };
        current = current[arrayIndex];
      } else {
        if (!Object.hasOwn(current, token)) return { found: false, value: undefined };
        current = (current as Record<string, unknown>)[token];
      }
    }
  }
  return { found: true, value: current };
}

export function evaluateAssertions(assertions: Assertion[], response: HttpResponse): AssertionOutcome[] {
  return assertions.filter(({ enabled }) => enabled).map((assertion) => {
    switch (assertion.type) {
      case "status": {
        const min = Number(assertion.min);
        const max = Number(assertion.max);
        const passed = response.status >= min && response.status <= max;
        return {
          id: assertion.id,
          passed,
          description: min === max ? `状态码应为 ${min}` : `状态码应在 ${min}-${max} 之间`,
          actual: String(response.status),
        };
      }
      case "header": {
        const header = response.headers.find(({ name }) => name.toLowerCase() === assertion.name.trim().toLowerCase());
        const actual = header?.value;
        const passed = assertion.operator === "exists"
          ? actual !== undefined
          : actual !== undefined && compareValue(actual, assertion.operator, assertion.value);
        return {
          id: assertion.id,
          passed,
          description: `响应头 ${assertion.name.trim()} ${operatorLabels[assertion.operator]}${assertion.operator === "exists" ? "" : `「${assertion.value}」`}`,
          actual: actual ?? "缺失",
          sensitive: sensitive(assertion.name),
        };
      }
      case "json": {
        let parsed: unknown;
        try {
          parsed = JSON.parse(response.body);
        } catch {
          return {
            id: assertion.id,
            passed: false,
            ...(response.truncated ? { partial: true } : {}),
            description: `JSON ${assertion.path} ${operatorLabels[assertion.operator]}${assertion.operator === "exists" ? "" : `「${assertion.value}」`}`,
            actual: "响应体不是有效 JSON",
          };
        }
        const { found, value } = readJsonPath(parsed, assertion.path);
        const actual = found ? (typeof value === "string" ? value : JSON.stringify(value)) : "路径不存在";
        const passed = assertion.operator === "exists" ? found : found && compareValue(value, assertion.operator, assertion.value);
        return {
          id: assertion.id,
          passed,
          ...(!passed && response.truncated ? { partial: true } : {}),
          description: `JSON ${assertion.path} ${operatorLabels[assertion.operator]}${assertion.operator === "exists" ? "" : `「${assertion.value}」`}`,
          actual,
          sensitive: sensitive(assertion.path),
        };
      }
      case "regex": {
        const source = assertion.target === "headers"
          ? response.headers.map(({ name, value }) => `${name}: ${value}`).join("\n")
          : response.body;
        let passed = false;
        try {
          passed = new RegExp(assertion.pattern).test(source);
        } catch {
          passed = false;
        }
        return {
          id: assertion.id,
          passed,
          ...(!passed && response.truncated && assertion.target === "body" ? { partial: true } : {}),
          description: `${assertion.target === "headers" ? "响应头" : "响应体"}匹配正则 /${assertion.pattern}/`,
        };
      }
      case "text": {
        const passed = response.body.includes(assertion.value);
        return { id: assertion.id, passed, partial: !passed && response.truncated, description: `响应包含「${assertion.value}」` };
      }
      case "duration": {
        const max = Number(assertion.maxMs);
        return { id: assertion.id, passed: response.duration_ms <= max, description: `响应时间不超过 ${max} ms`, actual: `${response.duration_ms} ms` };
      }
      case "size": {
        const max = Number(assertion.maxBytes);
        return { id: assertion.id, passed: response.bytes_received <= max, description: `响应大小不超过 ${max} 字节`, actual: `${response.bytes_received} 字节` };
      }
    }
  });
}
