import { expect, it } from "vitest";
import { newDraft } from "./http-client";
import { evaluateCase, exportCases, parseCases, reportHtml, snapshotCaseDraft, type SavedCase } from "./test-cases";

it("drops disabled headers whose names resolve to credentials", () => {
  const draft = newDraft();
  draft.url = "https://example.org/";
  draft.headers = [{ id: "h", name: "{{header}}", value: "private", enabled: false }];
  expect(snapshotCaseDraft(draft, { header: "Authorization" }).headers).toEqual([]);
});

it("checks optional expected duration when evaluating cases", () => {
  const entry: SavedCase = {
    id: "case-1", name: "duration", group: "positive", draft: newDraft(), expectedStatus: 200, expectedText: "ok", expectedDurationMs: 500,
  };
  const outcome = { response: { status: 200, status_text: "OK", headers: [], body: "ok", bytes_received: 2, truncated: false, duration_ms: 700 } };
  expect(evaluateCase(entry, outcome).state).toBe("failed");
  expect(evaluateCase({ ...entry, expectedDurationMs: 800 }, outcome).state).toBe("passed");
});

it("includes assertion outcomes and request errors in case results", () => {
  const entry: SavedCase = {
    id: "case-2", name: "multi", group: "positive", draft: newDraft(), expectedStatus: 200, expectedText: "",
    assertions: [
      { id: "s", enabled: true, type: "status", min: "200", max: "204" },
      { id: "j", enabled: true, type: "json", path: "$.ok", operator: "equals", value: "true" },
    ],
  };
  const passed = evaluateCase(entry, {
    response: { status: 200, status_text: "OK", headers: [], body: "{\"ok\":true}", bytes_received: 11, truncated: false, duration_ms: 20 },
  });
  expect(passed.state).toBe("passed");
  expect(passed.assertions).toHaveLength(2);
  const failed = evaluateCase(entry, { error: "连接失败" });
  expect(failed.state).toBe("failed");
  expect(failed.message).toBe("连接失败");
});

it("round-trips exported cases and strips credentials", () => {
  const draft = newDraft();
  draft.name = "登录";
  draft.method = "POST";
  draft.url = "https://example.org/login";
  draft.headers = [
    { id: "h1", enabled: true, name: "Authorization", value: "Bearer secret" },
    { id: "h2", enabled: true, name: "X-Trace", value: "1" },
  ];
  draft.bodyType = "json";
  draft.body = "{\"user\":\"a\"}";
  draft.authType = "bearer";
  draft.token = "secret";
  const entry: SavedCase = {
    id: "case-3", name: "登录", group: "positive", draft,
    expectedStatus: 200, expectedText: "ok",
    assertions: [{ id: "s", enabled: true, type: "status", min: "200", max: "204" }],
  };
  const exported = exportCases([entry]);
  expect(exported).not.toContain("secret");
  const parsed = parseCases(exported);
  expect(parsed.skipped).toBe(0);
  expect(parsed.cases).toHaveLength(1);
  expect(parsed.cases[0].name).toBe("登录");
  expect(parsed.cases[0].draft.headers.map(({ name }) => name)).toEqual(["X-Trace"]);
  expect(parsed.cases[0].assertions?.[0]).toMatchObject({ type: "status", min: "200", max: "204" });
});

it("skips invalid imported cases and falls back to legacy assertions", () => {
  const payload = {
    cases: [
      { name: "旧用例", group: "negative", draft: { method: "GET", url: "https://example.org/old" }, expectedStatus: 404, expectedText: "missing" },
      { name: "无效", draft: { method: "GET", url: "not-a-url" } },
      { name: "", draft: { method: "GET", url: "https://example.org/" } },
    ],
  };
  const parsed = parseCases(JSON.stringify(payload));
  expect(parsed.cases).toHaveLength(1);
  expect(parsed.skipped).toBe(2);
  expect(parsed.cases[0].assertions?.map(({ type }) => type)).toEqual(["status", "text"]);
  expect(() => parseCases("{")).toThrow("JSON");
  expect(() => parseCases(JSON.stringify({ cases: [{ name: "x" }] }))).toThrow();
});

it("renders escaped HTML reports with assertion details", () => {
  const html = reportHtml({
    id: "r", date: "2026-12-17T08:00:00.000Z", total: 2, options: { retries: 1, stopOnFailure: true },
    results: [
      {
        id: "a", name: "<script>alert(1)</script>", group: "positive", state: "failed", status: 500, duration: 12, attempts: 2,
        message: "状态码应为 200",
        assertions: [{ id: "s", passed: false, description: "状态码应为 200", actual: "500" }],
      },
      { id: "b", name: "ok", group: "other", state: "passed", status: 200, duration: 8, attempts: 1 },
    ],
  });
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toContain("<script>alert(1)</script>");
  expect(html).toContain("重试 1 次 · 失败后停止");
  expect(html).toContain("实际：500");
  expect(html).toContain("尝试");
});

it("round-trips variable extractions in exported cases", () => {
  const entry: SavedCase = {
    id: "case-4", name: "提取", group: "positive", draft: { ...newDraft(), url: "https://example.org/" }, expectedStatus: 200, expectedText: "",
    extractions: [
      { id: "e1", enabled: true, type: "json", path: "$.data.id", variable: "itemId" },
      { id: "e2", enabled: true, type: "regex", pattern: "\"id\":(\\d+)", variable: "rawId" },
    ],
  };
  const parsed = parseCases(exportCases([entry]));
  expect(parsed.cases[0].extractions).toEqual(entry.extractions);
});

it("includes data rows and extractions in HTML reports", () => {
  const html = reportHtml({
    id: "r2", date: "2026-12-17T08:00:00.000Z", total: 1, dataRows: 2,
    results: [{
      id: "a#1", caseId: "a", name: "登录", group: "positive", state: "passed", status: 200, duration: 10, attempts: 1,
      dataRow: 1, data: { username: "alice", password: "secret" },
      extractions: [{ id: "e1", variable: "token", value: "abc" }],
    }],
  });
  expect(html).toContain("数据行 2");
  expect(html).toContain("数据行 1");
  expect(html).toContain("username=alice");
  expect(html).toContain("password=••••••••");
  expect(html).not.toContain("secret");
  expect(html).toContain("[提取] token = abc");
});
