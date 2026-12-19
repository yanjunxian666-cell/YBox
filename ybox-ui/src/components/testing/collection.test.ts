import { expect, it } from "vitest";
import { exportSavedRequests, parseSavedRequests } from "./collection";
import { newDraft } from "./http-client";

it("round-trips saved request collections and strips credentials", () => {
  const draft = newDraft();
  draft.name = "登录";
  draft.method = "POST";
  draft.url = "https://example.com/login";
  draft.headers = [
    { id: "h1", enabled: true, name: "Authorization", value: "Bearer secret" },
    { id: "h2", enabled: true, name: "X-Test", value: "1" },
  ];
  draft.bodyType = "json";
  draft.body = "{\"a\":1}";
  draft.authType = "bearer";
  draft.token = "secret";
  const exported = exportSavedRequests([{ id: "r1", name: "登录", at: "2026-12-17T08:00:00.000Z", draft }]);
  expect(exported).not.toContain("secret");
  const parsed = parseSavedRequests(exported);
  expect(parsed.skipped).toBe(0);
  expect(parsed.requests[0].name).toBe("登录");
  expect(parsed.requests[0].draft.headers.map(({ name }) => name)).toEqual(["X-Test"]);
  expect(parsed.requests[0].draft.url).toBe("https://example.com/login");
});

it("strips credentials when sanitizing file-body drafts", () => {
  const draft = newDraft();
  draft.name = "上传";
  draft.method = "POST";
  draft.url = "https://example.com/upload?token=abc&page=1";
  draft.headers = [
    { id: "h1", enabled: true, name: "Authorization", value: "Bearer secret" },
    { id: "h2", enabled: true, name: "X-Test", value: "1" },
  ];
  draft.bodyType = "file";
  draft.body = "secret-file-body";
  const exported = exportSavedRequests([{ id: "r1", name: "上传", at: "2026-12-17T08:00:00.000Z", draft }]);
  expect(exported).not.toContain("secret");
  expect(exported).not.toContain("abc");
  expect(exported).not.toContain("secret-file-body");
  expect(exported).toContain("page=1");
});

it("round-trips templated URLs while stripping template and explicit credentials", () => {
  const draft = newDraft();
  draft.name = "模板";
  draft.url = "{{baseUrl}}/items?token=abc&page=1";
  draft.headers = [
    { id: "h1", enabled: true, name: "{{authHeader}}", value: "secret" },
    { id: "h2", enabled: true, name: "X-Test", value: "1" },
  ];
  const exported = exportSavedRequests([{ id: "r1", name: "模板", at: "2026-12-17T08:00:00.000Z", draft }]);
  expect(exported).not.toContain("abc");
  expect(exported).not.toContain("{{authHeader}}");
  const parsed = parseSavedRequests(exported);
  expect(parsed.skipped).toBe(0);
  expect(parsed.requests[0].draft.url).toBe("{{baseUrl}}/items?page=1");
  expect(parsed.requests[0].draft.headers.map(({ name }) => name)).toEqual(["X-Test"]);
});

it("skips invalid collection entries", () => {
  const parsed = parseSavedRequests(JSON.stringify({
    requests: [
      { name: "ok", draft: { method: "GET", url: "https://example.com/a" } },
      { name: "", draft: { method: "GET", url: "https://example.com/b" } },
      { name: "bad", draft: { method: "GET", url: "relative" } },
    ],
  }));
  expect(parsed.requests).toHaveLength(1);
  expect(parsed.skipped).toBe(2);
  expect(() => parseSavedRequests("{")).toThrow("JSON");
});
