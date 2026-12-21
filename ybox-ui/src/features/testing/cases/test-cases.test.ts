import { expect, it } from "vitest";
import { maskBody, maskUrl } from "@/features/testing/capture/capture-mask";
import { newDraft } from "@/features/testing/request/http-client";
import { evaluateCase, exportCases, parseCases, reportHtml, sanitizeReport, snapshotCaseDraft, type CaseReport, type SavedCase } from "./test-cases";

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
  expect(html).toContain("[提取] token = ••••••••");
  expect(html).not.toContain("token = abc");
});

it("masks sensitive data values when sanitizing reports", () => {
  const report: CaseReport = {
    id: "r3", date: "2026-12-17T08:00:00.000Z", total: 1,
    results: [{
      id: "a", name: "登录", group: "positive", state: "passed",
      data: { username: "alice", password: "secret", apiKey: "key-1" },
    }],
  };
  const sanitized = sanitizeReport(report);
  expect(sanitized.results[0].data).toEqual({ username: "alice", password: "••••••••", apiKey: "••••••••" });
  expect(report.results[0].data?.password).toBe("secret");
});

it("masks extraction values, assertion actuals and messages in reports", () => {
  const report: CaseReport = {
    id: "r4", date: "2026-12-17T08:00:00.000Z", total: 1,
    results: [{
      id: "a", name: "登录", group: "positive", state: "failed", status: 401,
      message: "响应头 Authorization 包含「Bearer」 · 实际：Bearer raw-secret",
      extractions: [{ id: "e1", variable: "token", value: "abc" }, { id: "e2", variable: "itemId", value: "7" }],
      assertions: [
        { id: "a1", passed: false, description: "响应头 Authorization 包含「Bearer」", actual: "Bearer raw-secret", sensitive: true },
        { id: "a2", passed: true, description: "状态码应为 401", actual: "401" },
      ],
    }],
  };
  const sanitized = sanitizeReport(report);
  expect(sanitized.results[0].extractions).toEqual([
    { id: "e1", variable: "token", value: "••••••••" },
    { id: "e2", variable: "itemId", value: "7" },
  ]);
  expect(sanitized.results[0].assertions?.[0].actual).toBe("••••••••");
  expect(sanitized.results[0].assertions?.[1].actual).toBe("401");
  expect(sanitized.results[0].message).toBe("响应头 Authorization 包含「Bearer」 · 实际：••••••••");
  expect(report.results[0].extractions?.[0].value).toBe("abc");
});

it("treats deterministic failures as failed even when another assertion was truncated", () => {
  const entry: SavedCase = {
    id: "case-5", name: "mixed", group: "positive", draft: newDraft(), expectedStatus: 200, expectedText: "needle",
    assertions: [
      { id: "s", enabled: true, type: "status", min: "200", max: "200" },
      { id: "t", enabled: true, type: "text", value: "needle" },
    ],
  };
  const result = evaluateCase(entry, {
    response: { status: 500, status_text: "Error", headers: [], body: "error", bytes_received: 5, truncated: true, duration_ms: 10 },
  });
  expect(result.state).toBe("failed");
});

it("marks truncated-only JSON assertion failures as incomplete", () => {
  const entry: SavedCase = {
    id: "case-8", name: "truncated-json", group: "positive", draft: newDraft(), expectedStatus: 200, expectedText: "",
    assertions: [{ id: "j", enabled: true, type: "json", path: "$.data.id", operator: "exists", value: "" }],
  };
  const result = evaluateCase(entry, {
    response: { status: 200, status_text: "OK", headers: [], body: "{\"data\":{\"id\":", bytes_received: 12, truncated: true, duration_ms: 10 },
  });
  expect(result.state).toBe("incomplete");
});

it("round-trips template URLs and header names while stripping credentials", () => {
  const draft = newDraft();
  draft.name = "模板";
  draft.method = "POST";
  draft.url = "https://{{host}}/items?token=abc&page=1&{{keyName}}=secret";
  draft.headers = [
    { id: "h1", enabled: true, name: "Authorization", value: "Bearer secret" },
    { id: "h2", enabled: true, name: "{{header}}", value: "secret" },
    { id: "h3", enabled: true, name: "X-Test", value: "1" },
  ];
  const entry: SavedCase = {
    id: "case-6", name: "模板", group: "positive", draft,
    expectedStatus: 200, expectedText: "",
    assertions: [{ id: "s", enabled: true, type: "status", min: "200", max: "204" }],
  };
  const exported = exportCases([entry]);
  expect(exported).not.toContain("abc");
  expect(exported).not.toContain("Bearer secret");
  expect(exported).not.toContain("{{keyName}}");
  const parsed = parseCases(exported);
  expect(parsed.skipped).toBe(0);
  expect(parsed.cases).toHaveLength(1);
  expect(parsed.cases[0].draft.url).toBe("https://{{host}}/items?page=1");
  expect(parsed.cases[0].draft.headers.map(({ name }) => name)).toEqual(["X-Test"]);
});

it("masks extraction outcomes flagged sensitive even when the variable name is generic", () => {
  const report: CaseReport = {
    id: "r5", date: "2026-12-17T08:00:00.000Z", total: 1,
    results: [{
      id: "a", name: "登录", group: "positive", state: "passed",
      extractions: [{ id: "e1", variable: "v", value: "raw-secret", sensitive: true }],
    }],
  };
  const sanitized = sanitizeReport(report);
  expect(sanitized.results[0].extractions?.[0].value).toBe("••••••••");
  const html = reportHtml(report);
  expect(html).not.toContain("raw-secret");
  expect(html).toContain("[提取] v = ••••••••");
});

it("masks credential query parameters in templated or unparseable URLs", () => {
  expect(maskUrl("{{baseUrl}}/items?token=abc&page=1")).toBe("{{baseUrl}}/items?token=••••••••&page=1");
  expect(maskUrl("http://user:pass@[bad")).toContain("••••••••");
});

it("round-trips template URLs with template ports", () => {
  const draft = newDraft();
  draft.name = "端口模板";
  draft.url = "https://{{host}}:{{port}}/api?token=abc&page=1";
  draft.method = "GET";
  const entry: SavedCase = {
    id: "case-7", name: "端口模板", group: "positive", draft,
    expectedStatus: 200, expectedText: "",
    assertions: [{ id: "s", enabled: true, type: "status", min: "200", max: "204" }],
  };
  const parsed = parseCases(exportCases([entry]));
  expect(parsed.cases[0].draft.url).toBe("https://{{host}}:{{port}}/api?page=1");
});

it("masks sensitive multipart and XML body fields", () => {
  const boundary = "ybox-test";
  const multipart = [
    `--${boundary}`,
    "Content-Disposition: form-data; name=\"username\"",
    "",
    "alice",
    `--${boundary}`,
    "Content-Disposition: form-data; name=\"password\"",
    "",
    "secret",
    `--${boundary}--`,
    "",
  ].join("\r\n");
  const masked = maskBody(multipart, `multipart/form-data; boundary=${boundary}`);
  expect(masked).toContain("alice");
  expect(masked).not.toContain("secret");
  expect(masked).toContain("••••••••");
  const xml = maskBody("<login><user>alice</user><password>secret</password></login>", "application/xml");
  expect(xml).toContain("<user>alice</user>");
  expect(xml).not.toContain("secret");
  expect(xml).toContain("<password>••••••••</password>");
});
