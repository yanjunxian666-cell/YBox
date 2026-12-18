import { describe, expect, it } from "vitest";
import { applySetCookies, collectSetCookies, cookieHeaderFor, mergeCookies, type StoredCookie } from "./cookies";

const now = Date.parse("2026-12-17T08:00:00Z");

describe("cookie jar", () => {
  it("stores set-cookie attributes and applies domain/path/secure matching", () => {
    const jar = applySetCookies([], "https://api.example.com/v1/items", [
      "sid=abc; Path=/; HttpOnly; Secure",
      "scope=one; Path=/v1",
      "other=1; Domain=other.example.com; Path=/",
    ], now);
    expect(jar).toHaveLength(2);
    expect(cookieHeaderFor(jar, "https://api.example.com/v1/items", now)).toBe("scope=one; sid=abc");
    expect(cookieHeaderFor(jar, "https://api.example.com/v2", now)).toBe("sid=abc");
    expect(cookieHeaderFor(jar, "http://api.example.com/v1/items", now)).toBe("scope=one");
    expect(cookieHeaderFor(jar, "https://sub.api.example.com/v1", now)).toBe("");
  });

  it("ignores invalid domain cookies without deleting existing cookies", () => {
    let jar = applySetCookies([], "https://api.example.com/", ["sid=keep; Path=/"], now);
    jar = applySetCookies(jar, "https://api.example.com/", [
      "sid=evil; Domain=other.example.com; Path=/",
      "sid=evil2; Domain=com; Path=/",
      "sid=keep; Path=/; Max-Age=",
    ], now);
    expect(jar).toEqual([{ name: "sid", value: "keep", domain: "api.example.com", path: "/", expiresAt: undefined, secure: false, httpOnly: false, hostOnly: true }]);
    expect(cookieHeaderFor(jar, "https://api.example.com/", now)).toBe("sid=keep");
  });

  it("rejects multi-level public suffix domain cookies", () => {
    let jar = applySetCookies([], "https://evil.co.uk/", ["sid=x; Domain=co.uk; Path=/"], now);
    expect(jar).toEqual([]);
    jar = applySetCookies([], "https://evil.github.io/", ["sid=x; Domain=github.io; Path=/"], now);
    expect(jar).toEqual([]);
    expect(cookieHeaderFor(applySetCookies([], "https://evil.co.uk/", ["sid=x; Path=/"], now), "https://bank.co.uk/", now)).toBe("");
  });

  it("allows registrable domains below shared hosting suffixes", () => {
    const jar = applySetCookies([], "https://alice.github.io/", ["sid=x; Domain=alice.github.io; Path=/"], now);
    expect(jar).toHaveLength(1);
    expect(cookieHeaderFor(jar, "https://alice.github.io/app", now)).toBe("sid=x");
    expect(cookieHeaderFor(jar, "https://bob.github.io/app", now)).toBe("");
    expect(applySetCookies([], "https://alice.github.io/", ["sid=x; Domain=github.io; Path=/"], now)).toEqual([]);
  });

  it("updates, expires and deletes cookies", () => {
    let jar = applySetCookies([], "https://example.com/", ["a=1; Path=/"], now);
    jar = applySetCookies(jar, "https://example.com/", ["a=2; Path=/"], now);
    expect(jar).toEqual([{ name: "a", value: "2", domain: "example.com", path: "/", expiresAt: undefined, secure: false, httpOnly: false, hostOnly: true }]);
    jar = applySetCookies(jar, "https://example.com/", ["a=; Path=/; Max-Age=0"], now);
    expect(jar).toEqual([]);
    jar = applySetCookies([], "https://example.com/", ["b=1; Max-Age=60"], now);
    expect(cookieHeaderFor(jar, "https://example.com/", now + 61_000)).toBe("");
  });

  it("adds a Cookie header from the jar when the request has none", () => {
    const jar: StoredCookie[] = [{ name: "sid", value: "abc", domain: "example.com", path: "/", hostOnly: true }];
    const request = { url: "https://example.com/api", method: "GET" as const, headers: [], timeout_ms: 1000 };
    expect(mergeCookies(request, jar, now).headers).toEqual([{ name: "Cookie", value: "sid=abc" }]);
  });

  it("merges jar cookies into requests without overriding explicit cookie names", () => {
    const jar: StoredCookie[] = [
      { name: "sid", value: "jar", domain: "example.com", path: "/", hostOnly: true },
      { name: "theme", value: "dark", domain: "example.com", path: "/", hostOnly: true },
    ];
    const request = { url: "https://example.com/api", method: "GET" as const, headers: [{ name: "Cookie", value: "sid=manual" }], timeout_ms: 1000 };
    const merged = mergeCookies(request, jar, now);
    expect(merged.headers).toEqual([{ name: "Cookie", value: "sid=manual; theme=dark" }]);
  });

  it("collects set-cookie headers from responses", () => {
    const jar = collectSetCookies([], "https://example.com/login", {
      status: 200, status_text: "OK", headers: [{ name: "Set-Cookie", value: "token=xyz; Path=/; HttpOnly" }],
      body: "", bytes_received: 0, truncated: false, duration_ms: 10,
    }, now);
    expect(jar).toEqual([{ name: "token", value: "xyz", domain: "example.com", path: "/", expiresAt: undefined, secure: false, httpOnly: true, hostOnly: true }]);
  });
});
