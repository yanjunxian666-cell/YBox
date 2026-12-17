import { describe, expect, it } from "vitest";
import { buildHar } from "./har";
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
    expect(item.request.cookies).toEqual([{ name: "sid", value: "abc" }, { name: "theme", value: "dark" }]);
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
});
