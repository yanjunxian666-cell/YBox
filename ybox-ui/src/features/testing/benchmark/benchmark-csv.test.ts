import { expect, it } from "vitest";
import { benchmarkCsv } from "./benchmark-csv";

it("exports benchmark samples as CSV with escaping and BOM", () => {
  const csv = benchmarkCsv([
    { elapsedMs: 12.345, latencyMs: 4.5, status: 200, error: null },
    { elapsedMs: 50, latencyMs: 30, status: null, error: "连接失败, \"重试\"" },
  ]);
  expect(csv.startsWith("\uFEFF序号,相对时间(ms),延迟(ms),状态码,错误\r\n")).toBe(true);
  expect(csv).toContain("1,12.35,4.50,200,");
  expect(csv).toContain('2,50.00,30.00,,"连接失败, ""重试"""');
});
