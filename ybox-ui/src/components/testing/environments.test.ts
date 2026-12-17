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

  it("rejects invalid environment files", () => {
    expect(() => parseEnvironments("{")).toThrow("JSON");
    expect(() => parseEnvironments(JSON.stringify({ environments: [] }))).toThrow();
    expect(() => parseEnvironments(JSON.stringify({ environments: [{ name: "a", variables: { "1bad": "x" } }] }))).toThrow("变量名");
    expect(() => parseEnvironments(JSON.stringify({ environments: [{ name: "a", variables: {} }, { name: "a", variables: {} }] }))).toThrow("重复");
    expect(() => parseEnvironments(JSON.stringify({ format: "other", environments: [] }))).toThrow();
  });
});
