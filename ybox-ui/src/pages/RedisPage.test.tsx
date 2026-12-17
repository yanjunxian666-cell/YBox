import { beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { findKeys, parseCommand, parseRedisInfo, parseRedisUri } from "../components/redis/redis-api";
import { ConnectionDialog } from "../components/connections/ConnectionDialog";
import { useRedisUi } from "../stores/redis";
import { RedisPage } from "./RedisPage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../services/tauri", () => ({ isTauri: () => true, api: {} }));

beforeEach(() => {
  vi.resetAllMocks();
  useRedisUi.getState().reset();
});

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

it("parses Redis INFO fields and keyspace counts", () => {
  expect(parseRedisInfo("redis_version:5.0.14.1\r\nused_memory_human:706.02K\r\nconnected_clients:1\r\ndb0:keys=12,expires=1\r\ndb2:keys=3,expires=0")).toEqual({
    version: "5.0.14.1",
    memory: "706.02K",
    clients: "1",
    keyspace: { 0: 12, 2: 3 },
  });
  expect(parseRedisInfo(undefined)).toEqual({ keyspace: {} });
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

it("executes commands and saves string values without rescanning keys", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379, readonly: false };
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [profile], session: { token: "current", profile } };
    const name = (payload as { args?: string[] }).args?.[0];
    return ({ SCAN: ["0", ["item"]], DBSIZE: "1", TYPE: "string", GET: "old", TTL: "-1" } as Record<string, unknown>)[name?.toUpperCase() ?? ""];
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);
  act(() => { useRedisUi.getState().setSelectedKey("item"); });
  const value = await screen.findByLabelText("字符串值");
  await user.clear(value);
  await user.type(value, "new");
  await user.click(screen.getByRole("button", { name: "保存值" }));
  expect(invoke).toHaveBeenCalledWith("redis_replace", { token: "current", key: "item", previous: "old", value: "new" });
  const scanCount = () => vi.mocked(invoke).mock.calls.filter(([, p]) => (p as { args?: string[] })?.args?.[0] === "SCAN").length;
  const before = scanCount();
  await user.type(screen.getByLabelText("Redis 命令"), "get item{Enter}");
  expect(await screen.findByText(/> get item/)).toBeInTheDocument();
  expect(scanCount()).toBe(before);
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
  act(() => { useRedisUi.getState().setSelectedKey("item"); });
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
  act(() => { useRedisUi.getState().setSelectedKey("item"); });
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

it("renames, expires and flushes only after confirmation", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379, readonly: false };
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [profile], session: { token: "current", profile } };
    const args = (payload as { args?: string[] }).args ?? [];
    return ({ TYPE: "string", GET: "value", TTL: "-1", RENAME: "OK", FLUSHDB: "OK" } as Record<string, unknown>)[args[0]?.toUpperCase() ?? ""];
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage /></QueryClientProvider>);
  act(() => { useRedisUi.getState().setSelectedKey("item"); });
  await screen.findByLabelText("字符串值");
  await user.click(screen.getByRole("button", { name: /重命名/ }));
  const renameDialog = await screen.findByRole("dialog");
  const input = within(renameDialog).getByDisplayValue("item");
  await user.clear(input);
  await user.type(input, "item2");
  await user.click(within(renameDialog).getByRole("button", { name: "重命名" }));
  expect(invoke).toHaveBeenCalledWith("redis_command", { token: "current", args: ["RENAME", "item", "item2"] });
  await user.click(screen.getByRole("button", { name: "清空库" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "清空 DB0" }));
  expect(invoke).toHaveBeenCalledWith("redis_command", { token: "current", args: ["FLUSHDB"] });
});

it("offers to reconnect when the Redis session is gone", async () => {
  const user = userEvent.setup();
  const profile = { id: "1", name: "cache", database: 0, host: "localhost", port: 6379, readonly: false };
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "redis_status") return { profiles: [profile], session: null };
    return { token: "next", profile };
  });
  render(<QueryClientProvider client={new QueryClient()}><RedisPage profileId="1" /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "连接 Redis" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("redis_open", expect.objectContaining({ profile, test: false })));
});
