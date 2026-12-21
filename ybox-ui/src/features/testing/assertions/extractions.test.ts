import { describe, expect, it } from "vitest";
import { applyExtractions, newExtraction, validateExtractions, type Extraction } from "./extractions";
import type { HttpResponse } from "@/features/testing/request/http-client";

function response(overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    status_text: "OK",
    headers: [{ name: "Content-Type", value: "application/json" }, { name: "X-Request-Id", value: "req-1" }],
    body: JSON.stringify({ data: { id: 42, token: "abc" } }),
    bytes_received: 30,
    truncated: false,
    duration_ms: 15,
    ...overrides,
  };
}

describe("extractions", () => {
  it("extracts variables from json, regex and headers", () => {
    const extractions: Extraction[] = [
      { id: "j", enabled: true, type: "json", path: "$.data.id", variable: "userId" },
      { id: "r", enabled: true, type: "regex", pattern: "\"token\":\\s*\"(\\w+)\"", variable: "token" },
      { id: "h", enabled: true, type: "header", name: "x-request-id", variable: "requestId" },
    ];
    const applied = applyExtractions(extractions, response(), { baseUrl: "https://example.com" });
    expect(applied.variables).toEqual({ baseUrl: "https://example.com", userId: "42", token: "abc", requestId: "req-1" });
    expect(applied.outcomes.every(({ error }) => !error)).toBe(true);
  });

  it("reports extraction failures without changing variables", () => {
    const extractions: Extraction[] = [
      { id: "j", enabled: true, type: "json", path: "$.missing", variable: "a" },
      { id: "r", enabled: true, type: "regex", pattern: "not-found", variable: "b" },
      { id: "h", enabled: true, type: "header", name: "x-missing", variable: "c" },
      { id: "off", enabled: false, type: "json", path: "$.data.id", variable: "d" },
    ];
    const applied = applyExtractions(extractions, response(), {});
    expect(applied.variables).toEqual({});
    expect(applied.outcomes.map(({ error }) => error)).toEqual(["路径不存在", "未匹配到内容", "响应头缺失"]);
  });

  it("validates extraction configuration", () => {
    expect(validateExtractions([{ id: "a", enabled: true, type: "json", path: "$.id", variable: "1bad" }])).toContain("提取变量");
    expect(validateExtractions([{ id: "a", enabled: true, type: "regex", pattern: "(", variable: "ok" }])).toBe("正则表达式无效。");
    expect(validateExtractions([{ ...newExtraction("json"), variable: "id" }])).toBeUndefined();
  });

  it("marks extraction outcomes as sensitive from the variable or source", () => {
    const applied = applyExtractions([
      { id: "j", enabled: true, type: "json", path: "$.data.token", variable: "v" },
      { id: "h", enabled: true, type: "header", name: "Authorization", variable: "auth" },
      { id: "p", enabled: true, type: "json", path: "$.data.id", variable: "id" },
    ], {
      ...response(),
      headers: [{ name: "Authorization", value: "Bearer raw" }],
    }, {});
    expect(applied.outcomes.find(({ id }) => id === "j")).toMatchObject({ value: "abc", sensitive: true });
    expect(applied.outcomes.find(({ id }) => id === "h")).toMatchObject({ value: "Bearer raw", sensitive: true });
    expect(applied.outcomes.find(({ id }) => id === "p")?.sensitive).toBeUndefined();
  });
});
