import { readJsonPath } from "./assertions";
import { sensitive } from "@/features/testing/capture/capture-mask";
import type { HttpResponse } from "@/features/testing/request/http-client";
import type { Environment } from "@/features/testing/cases/test-cases";

export type ExtractionType = "json" | "regex" | "header";
export type Extraction =
  | { id: string; enabled: boolean; type: "json"; path: string; variable: string }
  | { id: string; enabled: boolean; type: "regex"; pattern: string; variable: string }
  | { id: string; enabled: boolean; type: "header"; name: string; variable: string };

export const extractionTypes: ReadonlyArray<{ id: ExtractionType; label: string }> = [
  { id: "json", label: "JSON 路径" },
  { id: "regex", label: "正则匹配" },
  { id: "header", label: "响应头" },
];

const variableNamePattern = /^[A-Za-z_][\w.-]*$/;

export function newExtraction(type: ExtractionType): Extraction {
  const id = crypto.randomUUID();
  switch (type) {
    case "json":
      return { id, enabled: true, type, path: "$.data.id", variable: "" };
    case "regex":
      return { id, enabled: true, type, pattern: "\"id\":\\s*(\\d+)", variable: "" };
    case "header":
      return { id, enabled: true, type, name: "x-request-id", variable: "" };
  }
}

export function cloneExtractions(extractions: Extraction[]): Extraction[] {
  return extractions.map((item) => ({ ...item }));
}

export function validateExtractions(extractions: Extraction[]): string | undefined {
  for (const item of extractions.filter(({ enabled }) => enabled)) {
    if (!variableNamePattern.test(item.variable.trim())) {
      return "提取变量的名称需以字母或下划线开头，可包含字母、数字、下划线、点和连字符。";
    }
    if (item.type === "json" && !item.path.trim()) return "JSON 提取需要填写路径，例如 $.data.id。";
    if (item.type === "regex") {
      if (!item.pattern) return "正则提取需要填写表达式。";
      try {
        new RegExp(item.pattern);
      } catch {
        return "正则表达式无效。";
      }
    }
    if (item.type === "header" && !item.name.trim()) return "响应头提取需要填写响应头名称。";
  }
  return undefined;
}

export interface ExtractionOutcome {
  id: string;
  variable: string;
  value?: string;
  error?: string;
  sensitive?: boolean;
}

function extractionSensitive(item: Extraction): boolean {
  if (sensitive(item.variable.trim())) return true;
  if (item.type === "json") return sensitive(item.path);
  if (item.type === "header") return sensitive(item.name);
  return sensitive(item.pattern);
}

export function applyExtractions(extractions: Extraction[], response: HttpResponse, variables: Environment): { variables: Environment; outcomes: ExtractionOutcome[] } {
  const next = { ...variables };
  const outcomes: ExtractionOutcome[] = [];
  for (const item of extractions.filter(({ enabled }) => enabled)) {
    const variable = item.variable.trim();
    const masked = extractionSensitive(item);
    let value: string | undefined;
    let error: string | undefined;
    if (item.type === "json") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(response.body);
      } catch {
        error = "响应体不是有效 JSON";
      }
      if (!error) {
        const { found, value: raw } = readJsonPath(parsed, item.path);
        if (!found) error = "路径不存在";
        else value = typeof raw === "string"
          ? raw
          : raw === null || raw === undefined
            ? ""
            : typeof raw === "object"
              ? JSON.stringify(raw)
              : String(raw);
      }
    } else if (item.type === "regex") {
      try {
        const match = new RegExp(item.pattern).exec(response.body);
        if (match) value = match[1] ?? match[0];
        else error = "未匹配到内容";
      } catch {
        error = "正则表达式无效";
      }
    } else {
      const header = response.headers.find(({ name }) => name.toLowerCase() === item.name.trim().toLowerCase());
      if (header) value = header.value;
      else error = "响应头缺失";
    }
    if (error === undefined && value !== undefined) {
      next[variable] = value;
      outcomes.push({ id: item.id, variable, value, ...(masked ? { sensitive: true } : {}) });
    } else {
      outcomes.push({ id: item.id, variable, error: error ?? "未提取到值" });
    }
  }
  return { variables: next, outcomes };
}
