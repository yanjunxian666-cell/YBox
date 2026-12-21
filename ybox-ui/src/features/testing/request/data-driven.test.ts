import { describe, expect, it } from "vitest";
import { parseCsvRows, parseDataRows, parseJsonRows } from "./data-driven";

describe("data-driven rows", () => {
  it("parses CSV with headers, quotes and newlines", () => {
    const rows = parseCsvRows("\uFEFFuser,note\n\"alice, a\",\"line1\nline2\"\nbob,plain\n");
    expect(rows).toEqual([{ user: "alice, a", note: "line1\nline2" }, { user: "bob", note: "plain" }]);
  });

  it("parses JSON arrays and row wrappers", () => {
    expect(parseDataRows("[{\"id\":1,\"ok\":true},{\"id\":\"2\",\"ok\":false}]")).toEqual([
      { id: "1", ok: "true" },
      { id: "2", ok: "false" },
    ]);
    expect(parseJsonRows("{\"rows\":[{\"id\":\"x\"}]}")).toEqual([{ id: "x" }]);
  });

  it("rejects invalid data", () => {
    expect(() => parseDataRows("")).toThrow();
    expect(() => parseCsvRows("1bad\nvalue")).toThrow("变量名");
    expect(() => parseCsvRows("a,a\n1,2")).toThrow("重复");
    expect(() => parseCsvRows("a\n1,2")).toThrow("列数");
    expect(() => parseCsvRows("a\n\"unclosed")).toThrow("引号");
    expect(() => parseDataRows("[]")).toThrow();
    expect(() => parseJsonRows("[{\"bad name\":\"x\"}]")).toThrow("变量名");
  });
});
