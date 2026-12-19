import { beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import { useRedisUi } from "../../stores/redis";
import type { SavedConnection } from "../../types/domain";
import { Sidebar } from "./Sidebar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../services/tauri", () => ({
  isTauri: () => true,
  api: {
    listConnections: vi.fn(),
    listSessions: vi.fn(),
    disconnect: vi.fn(),
  },
}));

const mysql: SavedConnection = {
  id: "mysql-1",
  name: "MySQL",
  database_type: "mysql",
  host: "127.0.0.1",
  port: 3306,
  database: "",
  readonly: false,
  has_password: false,
  created_at: "",
  updated_at: "",
};

const redisProfile = {
  id: "redis-1",
  name: "Redis",
  host: "127.0.0.1",
  port: 6379,
  username: "",
  database: 0,
  readonly: false,
  tls: false,
  hasPassword: false,
};

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const props: Parameters<typeof Sidebar>[0] = {
    width: 232,
    selected: null,
    onSelect: vi.fn(),
    onNewConnection: vi.fn(),
    onOpenSqlConnection: vi.fn(async () => undefined),
    onOpenRedisConnection: vi.fn(async () => undefined),
    onEditSql: vi.fn(),
    onEditRedis: vi.fn(),
    onDisconnectRedis: vi.fn(async () => undefined),
    onRedisRemoved: vi.fn(),
    onOpenRedisKey: vi.fn(),
    onCreateTable: vi.fn(),
    onOpenTable: vi.fn(),
    onOpenData: vi.fn(),
    onOpenSql: vi.fn(),
    onOverview: vi.fn(),
    onOpenEr: vi.fn(),
    ...overrides,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Sidebar {...props} /></QueryClientProvider>);
  return props;
}

beforeEach(() => {
  vi.resetAllMocks();
  useWorkspace.setState({ activeConnectionId: null, database: "", schema: "", tabs: [], activeTabId: null });
  useRedisUi.getState().reset();
  vi.mocked(api.listConnections).mockResolvedValue([mysql]);
  vi.mocked(api.listSessions).mockResolvedValue([]);
});

it("shows connection counts, Redis databases, keys and opens the selected key", async () => {
  const user = userEvent.setup();
  vi.mocked(invoke).mockImplementation(async (cmd, payload) => {
    if (cmd === "redis_status") return { profiles: [redisProfile], session: { token: "t", profile: redisProfile } };
    const args = (payload as { args?: string[] }).args ?? [];
    if (args[0] === "INFO") return "redis_version:5.0.14.1\r\nused_memory_human:706.02K\r\nconnected_clients:1\r\ndb0:keys=2,expires=0\r\n";
    if (args[0] === "SCAN") return ["0", ["item", "user:1"]];
    return null;
  });
  const props = renderSidebar();

  expect(await screen.findByText("数据库连接 · 2")).toBeInTheDocument();
  expect(screen.getByText("已连接 1")).toBeInTheDocument();
  expect(screen.getByText("MySQL")).toBeInTheDocument();
  expect(screen.getByText("127.0.0.1:3306")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "DB0" })).toBeInTheDocument();
  expect(await screen.findByText("(2 keys)")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "DB15" })).toBeInTheDocument();

  await user.click(await screen.findByRole("button", { name: "item" }));
  expect(props.onOpenRedisKey).toHaveBeenCalledWith("item");

  const mysqlRow = screen.getByTitle(/MySQL · 未连接/);
  await user.click(mysqlRow);
  expect(props.onSelect).toHaveBeenCalledWith({ kind: "sql", id: "mysql-1" });
  expect(props.onOpenSqlConnection).not.toHaveBeenCalled();

  await user.dblClick(mysqlRow);
  expect(props.onOpenSqlConnection).toHaveBeenCalledWith(mysql);
});

it("expands disconnected connections to view details and connects on double click", async () => {
  const user = userEvent.setup();
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "redis_status") return { profiles: [redisProfile], session: null };
    return null;
  });
  const props = renderSidebar();

  const mysqlToggle = await screen.findByRole("button", { name: "展开 MySQL" });
  await user.click(mysqlToggle);
  expect(mysqlToggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("默认库")).toBeInTheDocument();
  expect(screen.getByText("未指定")).toBeInTheDocument();
  expect(props.onOpenSqlConnection).not.toHaveBeenCalled();

  await user.dblClick(mysqlToggle);
  await waitFor(() => expect(props.onOpenSqlConnection).toHaveBeenCalledWith(mysql));

  const redisToggle = await screen.findByRole("button", { name: "展开 Redis" });
  await user.click(redisToggle);
  expect(screen.getByText("DB 0")).toBeInTheDocument();
  await user.dblClick(redisToggle);
  await waitFor(() => expect(props.onOpenRedisConnection).toHaveBeenCalledWith(redisProfile));
});

it("uses a compact structured dialog when deleting a saved Redis connection", async () => {
  const user = userEvent.setup();
  const profile = { ...redisProfile, id: "2", name: "本地缓存", database: 2, tls: true, readonly: true };
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "redis_status") return { profiles: [profile], session: null };
    return null;
  });
  renderSidebar();

  await user.click(await screen.findByRole("button", { name: "本地缓存 操作" }));
  await user.click(await screen.findByRole("menuitem", { name: "删除连接" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveClass("max-w-md");
  expect(within(dialog).getByText("地址")).toBeInTheDocument();
  expect(within(dialog).getByText("127.0.0.1:6379")).toBeInTheDocument();
  expect(within(dialog).getByText(/DB 2 · TLS · 只读/)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "删除连接" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("redis_remove", { id: "2" }));
});
