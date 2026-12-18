import { describe, expect, it } from "vitest";
import { buildHar, harJson, parseHar } from "./har";
import type { CaptureEntry } from "./CaptureWorkspace";

function entry(overrides: Partial<CaptureEntry> = {}): CaptureEntry {
  return {
    id: "capture-1",
    at: new Date("2026-12-17T08:00:00.000Z"),
    request: {
      method: "POST",
      url: "https://example.com/api/items?page=2&size=10",
      headers: [
        { name: "Content-Type", value: "application/json" },
        { name: "Cookie", value: "sid=abc; theme=dark" },
      ],
      body: "{\"name\":\"demo\"}",
      timeout_ms: 30_000,
    },
    outcome: {
      response: {
        status: 201,
        status_text: "Created",
        headers: [{ name: "Content-Type", value: "application/json; charset=utf-8" }],
        body: "{\"id\":1}",
        bytes_received: 8,
        truncated: false,
        duration_ms: 42,
      },
    },
    ...overrides,
  };
}

describe("HAR export", () => {
  it("builds a HAR 1.2 log with request and response details", () => {
    const har = buildHar([entry()]);
    expect(har.log.version).toBe("1.2");
    expect(har.log.creator.name).toBe("YBox");
    expect(har.log.entries).toHaveLength(1);
    const [item] = har.log.entries;
    expect(item.startedDateTime).toBe("2026-12-17T08:00:00.000Z");
    expect(item.time).toBe(42);
    expect(item.request.method).toBe("POST");
    expect(item.request.queryString).toEqual([{ name: "page", value: "2" }, { name: "size", value: "10" }]);
    expect(item.request.cookies).toEqual([{ name: "sid", value: "••••••••" }, { name: "theme", value: "••••••••" }]);
    expect(item.request.postData).toEqual({ mimeType: "application/json", text: "{\"name\":\"demo\"}" });
    expect(item.response.status).toBe(201);
    expect(item.response.content).toEqual({ size: 8, mimeType: "application/json; charset=utf-8", text: "{\"id\":1}" });
    expect(item.timings.wait).toBe(42);
  });

  it("keeps failed requests with status 0 and error details", () => {
    const har = buildHar([entry({ request: { ...entry().request, body: undefined }, outcome: { error: "连接失败" } })]);
    const [item] = har.log.entries;
    expect(item.request.postData).toBeUndefined();
    expect(item.request.bodySize).toBe(0);
    expect(item.response.status).toBe(0);
    expect(item.response._error).toBe("连接失败");
    expect(item.time).toBe(0);
  });

  it("imports HAR entries back into capture entries", () => {
    const original = entry({
      request: {
        ...entry().request,
        headers: [{ name: "Content-Type", value: "application/json" }, { name: "X-Test", value: "1" }],
      },
    });
    const parsed = parseHar(harJson([original]));
    expect(parsed.skipped).toBe(0);
    const [item] = parsed.entries;
    expect(item.request.method).toBe("POST");
    expect(item.request.url).toBe("https://example.com/api/items?page=2&size=10");
    expect(item.request.body).toBe("{\"name\":\"demo\"}");
    expect(item.request.headers).toEqual([{ name: "Content-Type", value: "application/json" }, { name: "X-Test", value: "1" }]);
    expect(item.outcome.response?.status).toBe(201);
    expect(item.outcome.response?.body).toBe("{\"id\":1}");
    expect(item.outcome.response?.duration_ms).toBe(42);
    expect(item.at.toISOString()).toBe("2026-12-17T08:00:00.000Z");
  });

  it("masks sensitive JSON fields in request and response bodies", () => {
    const sensitiveEntry = entry({
      request: {
        ...entry().request,
        body: "{\"username\":\"alice\",\"password\":\"secret\"}",
      },
      outcome: {
        response: {
          ...entry().outcome.response!,
          body: "{\"token\":\"abc\",\"ok\":true}",
        },
      },
    });
    const parsed = parseHar(harJson([sensitiveEntry]));
    expect(parsed.entries[0].request.body).toBe("{\"username\":\"alice\",\"password\":\"••••••••\"}");
    expect(parsed.entries[0].outcome.response?.body).toBe("{\"token\":\"••••••••\",\"ok\":true}");
    const exported = harJson([sensitiveEntry]);
    expect(exported).not.toContain("secret");
    expect(exported).not.toContain("abc");
  });

  it("imports failed HAR entries and skips invalid ones", () => {
    const failed = entry({ request: { ...entry().request, headers: [] }, outcome: { error: "连接失败" } });
    const parsed = parseHar(harJson([failed]));
    expect(parsed.entries[0].outcome.error).toBe("连接失败");
    expect(() => parseHar("{")).toThrow("JSON");
    expect(() => parseHar(JSON.stringify({ log: {} }))).toThrow("log.entries");
    expect(() => parseHar(JSON.stringify({ log: { entries: [{ request: { method: "BAD", url: "ftp://x" } }] } }))).toThrow("没有可导入");
  });

  it("masks request URLs in failed HAR error details", () => {
    const rawUrl = "https://example.com/api?token=abc";
    const parsed = parseHar(JSON.stringify({
      log: {
        entries: [{
          request: { method: "GET", url: rawUrl, headers: [] },
          response: { status: 0, _error: `请求 ${rawUrl} 失败` },
        }],
      },
    }));
    expect(parsed.entries[0].outcome.error).not.toContain("abc");
    expect(parsed.entries[0].outcome.error).toContain("token=••••••••");
  });
});
