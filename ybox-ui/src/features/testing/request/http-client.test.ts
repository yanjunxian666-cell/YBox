import { describe, expect, it } from "vitest";
import { buildRequest, curlFromRequest, describeHttpResponse, exportCurl, generateCode, importCurl, newDraft, parseRawRequest, type RequestDraft } from "./http-client";

function sample(overrides: Partial<RequestDraft> = {}): RequestDraft {
  return {
    id: "draft-1", name: "示例", method: "POST", url: "https://example.com/api", params: [], headers: [],
    bodyType: "none", body: "", bodyFields: [], authType: "none", token: "", username: "", password: "", timeoutSeconds: 30,
    ...overrides,
  };
}

describe("request tools", () => {
  it("parses raw HTTP requests", () => {
    const draft = parseRawRequest("POST https://example.com/api HTTP/1.1\nContent-Type: application/json\nX-Test: 1\n\n{\"ok\":true}");
    expect(draft.method).toBe("POST");
    expect(draft.url).toBe("https://example.com/api");
    expect(draft.bodyType).toBe("json");
    expect(draft.body).toBe("{\"ok\":true}");
    expect(draft.headers.map(({ name }) => name)).toEqual(["Content-Type", "X-Test"]);
  });

  it("parses urlencoded raw bodies", () => {
    const draft = parseRawRequest("POST https://example.com/form HTTP/1.1\nContent-Type: application/x-www-form-urlencoded\n\na=1&b=hello+world");
    expect(draft.bodyType).toBe("urlencoded");
    expect(draft.bodyFields?.map(({ name, value }) => [name, value])).toEqual([["a", "1"], ["b", "hello world"]]);
  });

  it("exports cURL and code snippets", () => {
    const draft = sample({
      bodyType: "json",
      body: "{\"a\":1}",
      headers: [{ id: "h1", enabled: true, name: "X-Test", value: "1" }],
    });
    const curl = exportCurl(draft);
    expect(curl).toContain("curl -X POST 'https://example.com/api'");
    expect(curl).toContain("-H 'X-Test: 1'");
    expect(curl).toContain("--data-raw");
    expect(generateCode(draft, "fetch")).toContain("await fetch(");
    expect(generateCode(draft, "python")).toContain("import requests");
  });

  it("builds cURL from captured requests", () => {
    const curl = curlFromRequest({ method: "GET", url: "https://example.com/a", headers: [{ name: "X-Test", value: "1" }], timeout_ms: 1000 });
    expect(curl).toContain("curl -X GET 'https://example.com/a'");
    expect(curl).toContain("-H 'X-Test: 1'");
  });

  it("filters client-managed headers when importing or building requests", () => {
    const draft = sample({
      headers: [
        { id: "h1", enabled: true, name: "Host", value: "example.com" },
        { id: "h2", enabled: true, name: "Connection", value: "keep-alive" },
        { id: "h3", enabled: true, name: "X-Test", value: "1" },
      ],
    });
    expect(buildRequest(draft).headers).toEqual([{ name: "X-Test", value: "1" }]);
    expect(importCurl("curl https://example.com -H 'Host: example.com' -H 'X-Test: 1'").headers.map(({ name }) => name)).toEqual(["X-Test"]);
    expect(parseRawRequest("GET https://example.com HTTP/1.1\nHost: example.com\nConnection: keep-alive\nX-Test: 1").headers.map(({ name }) => name)).toEqual(["X-Test"]);
  });

  it("supports token header authorization modes", () => {
    const base = { ...newDraft(), url: "https://example.com/api", token: "abc" };
    expect(buildRequest({ ...base, authType: "raw" }).headers).toContainEqual({ name: "Authorization", value: "abc" });
    expect(buildRequest({ ...base, authType: "token" }).headers).toContainEqual({ name: "token", value: "abc" });
    expect(buildRequest({ ...base, authType: "x-token" }).headers).toContainEqual({ name: "X-Token", value: "abc" });
    expect(buildRequest({ ...base, authType: "custom", authHeaderName: "X-API-Key" }).headers).toContainEqual({ name: "X-API-Key", value: "abc" });
    expect(() => buildRequest({ ...base, authType: "custom", authHeaderName: "" })).toThrow("请求头名称");
    expect(() => buildRequest({ ...base, authType: "raw", token: " " })).toThrow("Token");
  });

  it("allows local and private addresses by default", () => {
    const draft = newDraft();
    draft.url = "http://localhost:8081/api/auth/admin/login";
    expect(draft.allowPrivate).toBe(true);
    expect(buildRequest(draft).allow_private).toBe(true);
    expect(buildRequest({ ...draft, allowPrivate: undefined }).allow_private).toBe(true);
    expect(buildRequest({ ...draft, allowPrivate: false }).allow_private).toBe(false);
  });

  it("sends bodies only for methods that carry one", () => {
    const withBody = { bodyType: "json" as const, body: "{\"a\":1}" };
    for (const method of ["GET", "HEAD"] as const) {
      const request = buildRequest(sample({ ...withBody, method }));
      expect(request.body).toBeUndefined();
      expect(request.headers.some(({ name }) => name.toLowerCase() === "content-type")).toBe(false);
      expect(exportCurl(sample({ ...withBody, method }))).not.toContain("--data-raw");
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      const request = buildRequest(sample({ ...withBody, method }));
      expect(request.body).toBe("{\"a\":1}");
      expect(request.headers).toContainEqual({ name: "Content-Type", value: "application/json" });
      expect(exportCurl(sample({ ...withBody, method }))).toContain(`curl -X ${method}`);
      expect(exportCurl(sample({ ...withBody, method }))).toContain("--data-raw");
    }
  });

  it("sends patch documents and an idempotency key for write methods", () => {
    const patch = buildRequest(sample({
      method: "PATCH",
      bodyType: "merge-patch",
      body: "{\"nickname\":\"Tom\",\"phone\":null}",
      idempotencyKey: "order-1",
    }));
    expect(patch.headers).toContainEqual({ name: "Content-Type", value: "application/merge-patch+json" });
    expect(patch.headers).toContainEqual({ name: "Idempotency-Key", value: "order-1" });
    expect(buildRequest(sample({ method: "GET", idempotencyKey: "ignored" })).headers.some(({ name }) => name === "Idempotency-Key")).toBe(false);
    expect(() => buildRequest(sample({ method: "PATCH", bodyType: "json-patch", body: "{\"op\":\"replace\"}" }))).toThrow("操作数组");
  });

  it("explains status codes that have no body or change the next request", () => {
    const headers = [{ name: "Allow", value: "GET, HEAD" }, { name: "Location", value: "https://example.com/next" }];
    expect(describeHttpResponse({ status: 204, status_text: "No Content", headers: [], body: "", bytes_received: 0, truncated: false, duration_ms: 1 })).toContain("204 表示处理成功，响应没有正文。");
    expect(describeHttpResponse({ status: 405, status_text: "Method Not Allowed", headers, body: "", bytes_received: 0, truncated: false, duration_ms: 1 }, "POST")[0]).toContain("GET, HEAD");
    expect(describeHttpResponse({ status: 307, status_text: "Temporary Redirect", headers, body: "", bytes_received: 0, truncated: false, duration_ms: 1 }, "POST")[0]).toContain("保持原方法");
  });

  it("rejects invalid raw requests", () => {
    expect(() => parseRawRequest("hello")).toThrow();
    expect(() => parseRawRequest("GET /relative HTTP/1.1")).toThrow();
  });
});
