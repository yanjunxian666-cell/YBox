import { describe, expect, it } from "vitest";
import { evaluateAssertions, newAssertion, validateAssertions, type Assertion } from "./assertions";
import type { HttpResponse } from "@/features/testing/request/http-client";

function response(overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    status_text: "OK",
    headers: [{ name: "Content-Type", value: "application/json; charset=utf-8" }],
    body: JSON.stringify({ code: 0, data: { items: [{ id: 7 }] } }),
    bytes_received: 46,
    truncated: false,
    duration_ms: 120,
    ...overrides,
  };
}

describe("assertions", () => {
  it("evaluates composable assertion types", () => {
    const assertions: Assertion[] = [
      { id: "s", enabled: true, type: "status", min: "200", max: "299" },
      { id: "h", enabled: true, type: "header", name: "content-type", operator: "contains", value: "json" },
      { id: "j", enabled: true, type: "json", path: "$.data.items[0].id", operator: "equals", value: "7" },
      { id: "r", enabled: true, type: "regex", target: "body", pattern: "\"code\":\\s*0" },
      { id: "t", enabled: true, type: "text", value: "\"code\"" },
      { id: "d", enabled: true, type: "duration", maxMs: "500" },
      { id: "z", enabled: true, type: "size", maxBytes: "100" },
    ];
    expect(evaluateAssertions(assertions, response()).every(({ passed }) => passed)).toBe(true);
  });

  it("reports failures with actual values", () => {
    const assertions: Assertion[] = [
      { id: "s", enabled: true, type: "status", min: "201", max: "204" },
      { id: "j", enabled: true, type: "json", path: "$.data.missing", operator: "exists", value: "" },
      { id: "z", enabled: true, type: "size", maxBytes: "10" },
    ];
    const outcomes = evaluateAssertions(assertions, response());
    expect(outcomes.map(({ passed }) => passed)).toEqual([false, false, false]);
    expect(outcomes[0].actual).toBe("200");
    expect(outcomes[1].actual).toBe("路径不存在");
    expect(outcomes[2].actual).toBe("46 字节");
  });

  it("handles invalid JSON and truncated text", () => {
    const outcomes = evaluateAssertions(
      [
        { id: "j", enabled: true, type: "json", path: "$.code", operator: "exists", value: "" },
        { id: "t", enabled: true, type: "text", value: "needle" },
        { id: "r", enabled: true, type: "regex", target: "body", pattern: "needle" },
        { id: "h", enabled: true, type: "regex", target: "headers", pattern: "missing" },
      ],
      response({ body: "not json", truncated: true }),
    );
    expect(outcomes[0].passed).toBe(false);
    expect(outcomes[0].actual).toBe("响应体不是有效 JSON");
    expect(outcomes[0].partial).toBe(true);
    expect(outcomes[1].passed).toBe(false);
    expect(outcomes[1].partial).toBe(true);
    expect(outcomes[2].partial).toBe(true);
    expect(outcomes[3].partial).toBeUndefined();
  });

  it("marks JSON path failures on truncated responses as partial", () => {
    const outcomes = evaluateAssertions(
      [{ id: "j", enabled: true, type: "json", path: "$.data.missing", operator: "exists", value: "" }],
      response({ truncated: true }),
    );
    expect(outcomes[0].passed).toBe(false);
    expect(outcomes[0].partial).toBe(true);
  });

  it("does not treat inherited properties as existing and compares null explicitly", () => {
    const outcomes = evaluateAssertions(
      [
        { id: "p", enabled: true, type: "json", path: "$.constructor", operator: "exists", value: "" },
        { id: "n", enabled: true, type: "json", path: "$.token", operator: "equals", value: "" },
        { id: "m", enabled: true, type: "json", path: "$.token", operator: "equals", value: "null" },
        { id: "a", enabled: true, type: "json", path: "$.items.0", operator: "equals", value: "1" },
      ],
      response({ body: JSON.stringify({ code: 0, token: null, items: [1] }) }),
    );
    expect(outcomes[0].passed).toBe(false);
    expect(outcomes[1].passed).toBe(false);
    expect(outcomes[2].passed).toBe(true);
    expect(outcomes[3].passed).toBe(true);
  });

  it("marks sensitive assertion outcomes", () => {
    const outcomes = evaluateAssertions(
      [
        { id: "h", enabled: true, type: "header", name: "Authorization", operator: "contains", value: "Bearer" },
        { id: "j", enabled: true, type: "json", path: "$.token", operator: "exists", value: "" },
      ],
      response({ headers: [{ name: "Authorization", value: "Bearer abc" }], body: JSON.stringify({ token: "secret" }) }),
    );
    expect(outcomes[0].sensitive).toBe(true);
    expect(outcomes[1].sensitive).toBe(true);
  });

  it("validates assertion configuration", () => {
    expect(validateAssertions([{ id: "s", enabled: false, type: "status", min: "200", max: "299" }])).toBe("至少需要启用一条断言。");
    expect(validateAssertions([{ id: "s", enabled: true, type: "status", min: "300", max: "200" }])).toContain("状态码断言");
    expect(validateAssertions([{ id: "r", enabled: true, type: "regex", target: "body", pattern: "(" }])).toBe("正则表达式无效。");
    expect(validateAssertions([newAssertion("status")])).toBeUndefined();
  });
});
