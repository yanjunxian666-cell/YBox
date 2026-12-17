import { beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { findKeys, parseCommand, parseRedisUri } from "../components/redis/redis-api";
import { ConnectionDialog } from "../components/connections/ConnectionDialog";
import { RedisPage } from "./RedisPage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../services/tauri", () => ({ isTauri: () => true, api: {} }));

beforeEach(() => vi.resetAllMocks());

it("imports Redis URIs with TLS and preserves escaped passwords", () => {
  expect(parseRedisUri("rediss://user:a%40b@localhost:6380/2")).toMatchObject({
    profile: { tls: true, host: "localhost", port: 6380, database: 2, username: "user" },
    password: "a@b",
  });
  expect(parseRedisUri("redis://localhost").profile.port).toBe(6379);
  expect(() => parseRedisUri("redis://example.org/not-a-db")).toThrow();
  expect(parseCommand('SET "a b" ""')).toEqual(["SET", "a b", ""]);
  expect(() => parseCommand('SET "unterminated')).toThrow();
});

it("opens Redis from the connection wizard, tests first, then connects", async () => {
  const user = userEvent.setup();
  const connected = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}>
    <ConnectionDialog open onOpenChange={vi.fn()} onRedis={connected} />
  </QueryClientProvider>);
  await user.click(screen.getByRole("button", { name: "Redis" }));
  await user.click(screen.getByRole("button", { name: "下一步" }));
  expect(screen.getByRole("dialog")).toHaveClass("ybox-connection-dialog");
  await user.type(screen.getByLabelText("连接名称"), "本地缓存");
  await user.click(screen.getByRole("button", { name: "测试连接" }));
  expect(await screen.findByText("连接成功 · PONG")).toBeInTheDocument();
  expect(connected).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "保存并连接" }));
  await waitFor(() => expect(connected).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("redis_open", expect.objectContaining({
    profile: expect.objectContaining({ name: "本地缓存", port: 6379, database: 0 }), test: false,
  }));
});

it("browses keys with SCAN and submits the original string on save", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379 };
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [profile], session: { token: "current", profile } };
    const name = (payload as { args?: string[] }).args?.[0];
    return ({ SCAN: ["0", ["item"]], DBSIZE: "1", TYPE: "string", GET: "old", TTL: "-1" } as Record<string, unknown>)[name?.toUpperCase() ?? ""];
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "item" }));
  const value = await screen.findByLabelText("字符串值");
  const scanCount = () => vi.mocked(invoke).mock.calls.filter(([, p]) => (p as { args?: string[] })?.args?.[0] === "SCAN").length;
  const before = scanCount();
  await user.type(screen.getByLabelText("Redis 命令"), "get item{Enter}");
  expect(await screen.findByText(/> get item/)).toBeInTheDocument();
  expect(scanCount()).toBe(before);
  await user.clear(value);
  await user.type(value, "new");
  await user.click(screen.getByRole("button", { name: "保存值" }));
  expect(invoke).toHaveBeenCalledWith("redis_replace", { token: "current", key: "item", previous: "old", value: "new" });
});

it.each([false, true])("edits hash fields only for writable connections (readonly=%s)", async readonly => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379, readonly };
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [profile], session: { token: "current", profile } };
    const name = (payload as { args?: string[] }).args?.[0];
    return ({ SCAN: ["0", ["item"]], DBSIZE: "1", TYPE: "hash", HSCAN: ["0", ["a b", "old"]], TTL: "-1" } as Record<string, unknown>)[name ?? ""];
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "item" }));
  expect(await screen.findByText("a b")).toBeInTheDocument();
  if (readonly) {
    expect(screen.queryByLabelText("编辑成员")).toBeNull();
    expect(screen.queryByLabelText("删除成员")).toBeNull();
    return;
  }
  await user.click(screen.getByLabelText("编辑成员"));
  const value = await screen.findByLabelText("成员值");
  await user.clear(value);
  await user.type(value, "new value");
  await user.click(screen.getByRole("button", { name: "保存成员" }));
  expect(invoke).toHaveBeenCalledWith("redis_member", {
    token: "current", key: "item", kind: "hash",
    change: { action: "edit", field: "a b", value: "new value", previous: "old" },
  });
});

it("looks up exact keys directly and skips empty SCAN batches", async () => {
  const signal = new AbortController().signal;
  const mock = vi.mocked(invoke);
  mock.mockResolvedValueOnce("1");
  expect(await findKeys("t", "a b", "0", signal)).toEqual(["0", ["a b"]]);
  expect(invoke).toHaveBeenCalledWith("redis_command", { token: "t", args: ["EXISTS", "a b"] });
  mock.mockResolvedValueOnce(["7", [], "2"]).mockResolvedValueOnce(["0", ["a b"]]);
  expect(await findKeys("t", "a*", "0", signal)).toEqual(["0", ["a b"], "2"]);
  expect(invoke).toHaveBeenLastCalledWith("redis_command", { token: "t", args: ["SCAN", "7", "MATCH", "a*", "COUNT", "100"] });
  const aborted = new AbortController();
  aborted.abort();
  const calls = mock.mock.calls.length;
  await expect(findKeys("t", "exact", "0", aborted.signal)).rejects.toThrow();
  expect(mock.mock.calls.length).toBe(calls);
});

it("requires a field before saving a new hash member", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379, readonly: false };
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [profile], session: { token: "current", profile } };
    const name = (payload as { args?: string[] }).args?.[0];
    return ({ SCAN: ["0", ["item"]], DBSIZE: "1", TYPE: "hash", HSCAN: ["0", ["a", "old"]], TTL: "-1" } as Record<string, unknown>)[name ?? ""];
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "item" }));
  await screen.findByText("a");
  await user.click(screen.getByRole("button", { name: /添加成员/ }));
  const save = await screen.findByRole("button", { name: "保存成员" });
  expect(save).toBeDisabled();
  await user.type(screen.getByLabelText("字段"), "b");
  await user.type(screen.getByLabelText("成员值"), "value");
  expect(save).toBeEnabled();
});

it("bounds sparse searches and stops scanning if the query is cancelled", async () => {
  const controller = new AbortController();
  vi.mocked(invoke).mockResolvedValue(["7", []]);
  expect((await findKeys("t", "x?", "0", controller.signal))[0]).toBe("7");
  expect(invoke).toHaveBeenCalledTimes(10);
  controller.abort();
  await expect(findKeys("t", "[ab]", "0", controller.signal)).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(10);
});

it("uses a compact structured dialog when deleting a saved Redis connection", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "本地缓存", database: 2, host: "127.0.0.1", port: 6379, tls: true, readonly: true };
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "redis_status") return { profiles: [profile], session: null };
    return null;
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);

  await user.click(await screen.findByRole("button", { name: "删除 本地缓存" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveClass("max-w-md");
  expect(within(dialog).getByText("地址")).toBeInTheDocument();
  expect(within(dialog).getByText("127.0.0.1:6379")).toBeInTheDocument();
  expect(within(dialog).getByText(/DB 2 · TLS · 只读/)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "删除连接" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("redis_remove", { id: "1" }));
});
