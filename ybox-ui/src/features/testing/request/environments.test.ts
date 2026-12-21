import { describe, expect, it } from "vitest";
import { activeVariables, createEnvironmentState, exportEnvironments, normalizeEnvironmentState, parseEnvironments } from "./environments";

describe("environments", () => {
  it("creates a default environment and normalizes stored state", () => {
    const fallback = createEnvironmentState();
    expect(fallback.environments).toHaveLength(1);
    expect(fallback.activeId).toBe(fallback.environments[0].id);
    const normalized = normalizeEnvironmentState({
      activeId: "b",
      environments: [
        { id: "a", name: "开发", variables: { baseUrl: "http://dev", bad: 1, "bad-name!": "x" } },
        { id: "b", name: "测试", variables: { token: "t" } },
      ],
    });
    expect(normalized.activeId).toBe("b");
    expect(activeVariables(normalized)).toEqual({ token: "t" });
    expect(normalized.environments[0].variables).toEqual({ baseUrl: "http://dev" });
  });

  it("round-trips exported environments", () => {
    const state = normalizeEnvironmentState({
      activeId: "e1",
      environments: [{ id: "e1", name: "生产", variables: { baseUrl: "https://api.example.com" } }],
    });
    const parsed = parseEnvironments(exportEnvironments(state));
    expect(parsed.activeId).toBe("e1");
    expect(activeVariables(parsed)).toEqual({ baseUrl: "https://api.example.com" });
  });

  it("preserves stored variables beyond the save limit instead of silently truncating", () => {
    const variables = Object.fromEntries(Array.from({ length: 55 }, (_, index) => [`var_${index}`, String(index)]));
    const normalized = normalizeEnvironmentState({ environments: [{ id: "e1", name: "大环境", variables }] });
    expect(Object.keys(normalized.environments[0].variables)).toHaveLength(55);
  });

  it("rejects environment imports with more than 50 variables", () => {
    const variables = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`var_${index}`, "x"]));
    expect(() => parseEnvironments(JSON.stringify({ environments: [{ name: "a", variables }] }))).toThrow("50");
  });

  it("rejects invalid environment files", () => {
    expect(() => parseEnvironments("{")).toThrow("JSON");
    expect(() => parseEnvironments(JSON.stringify({ environments: [] }))).toThrow();
    expect(() => parseEnvironments(JSON.stringify({ environments: [{ name: "a", variables: { "1bad": "x" } }] }))).toThrow("变量名");
    expect(() => parseEnvironments(JSON.stringify({ environments: [{ name: "a", variables: {} }, { name: "a", variables: {} }] }))).toThrow("重复");
    expect(() => parseEnvironments(JSON.stringify({ format: "other", environments: [] }))).toThrow();
  });
});
