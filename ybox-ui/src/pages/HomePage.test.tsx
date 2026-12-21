import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { RecentTable, SqlHistoryEntry } from "../types/domain";
import { HomePage, type HomeConnection, type WorkbenchTarget } from "./HomePage";

const sqlConnection: HomeConnection = {
  kind: "sql",
  id: "mysql-1",
  name: "MySQL",
  address: "127.0.0.1:3306",
  tone: "mysql",
  connected: false,
  engine: "MySQL",
  database: "库 shop",
};

const redisConnection: HomeConnection = {
  kind: "redis",
  id: "redis-1",
  name: "Redis",
  address: "127.0.0.1:6379",
  tone: "redis",
  connected: true,
  engine: "Redis",
  readonly: true,
  database: "DB 0",
};

const legacyTarget: WorkbenchTarget = {
  kind: "sql",
  id: "mysql-1",
  name: "MySQL",
  address: "127.0.0.1:3306",
  tone: "mysql",
  connected: false,
};

const recentTables: RecentTable[] = [
  {
    connection_id: "mysql-1",
    connection_name: "MySQL",
    database: "shop",
    schema: "",
    table: "orders",
    visited_at: new Date().toISOString(),
  },
];

const recentSql: SqlHistoryEntry[] = [
  {
    id: "h1",
    connection_id: "mysql-1",
    connection_name: "MySQL",
    database: "shop",
    sql: "SELECT * FROM orders LIMIT 10",
    status: "success",
    duration_ms: 12,
    favorite: false,
    executed_at: new Date().toISOString(),
  },
];

function renderHome(overrides: Partial<Parameters<typeof HomePage>[0]> = {}) {
  const props: Parameters<typeof HomePage>[0] = {
    connections: [sqlConnection, redisConnection],
    target: sqlConnection,
    recentTables,
    recentSql,
    onConnect: vi.fn(),
    onEdit: vi.fn(),
    onNewConnection: vi.fn(),
    onSelect: vi.fn(),
    onOpenRecentTable: vi.fn(),
    onOpenRecentSql: vi.fn(),
    ...overrides,
  };
  const view = render(<HomePage {...props} />);
  return { ...view, props };
}

describe("HomePage", () => {
  it("首页无连接也可进入常用工具", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const onOpenAssistant = vi.fn();
    renderHome({ connections: [], target: undefined, onNavigate, onOpenAssistant });
    expect(screen.queryByRole("button", { name: /继续工作/ })).not.toBeInTheDocument();
    for (const [name, section, view] of [
      ["API 请求", "testing", "request"],
      ["服务器", "operations", "servers"],
      ["Docker 项目", "docker", "projects"],
      ["网络测速", "toolbox", "speed"],
    ]) {
      await user.click(screen.getByRole("button", { name }));
      expect(onNavigate).toHaveBeenLastCalledWith(section, view);
    }
    await user.click(screen.getByRole("button", { name: "AI 对话" }));
    expect(onOpenAssistant).toHaveBeenCalledTimes(1);
  });

  it("首页可以返回打开的工作区", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderHome({ onNavigate, resumeTitle: "orders" });
    await user.click(screen.getByRole("button", { name: /继续工作.*orders/ }));
    expect(onNavigate).toHaveBeenCalledWith("database");
  });

  it("组合搜索库名和端口，支持筛选在线连接、重置与 Esc 清空", async () => {
    const user = userEvent.setup();
    renderHome();
    const search = screen.getByRole("textbox", { name: "搜索连接" });
    const scope = screen.getByRole("combobox", { name: "筛选连接" });
    await user.type(search, "SHOP 3306");
    expect(screen.getByRole("button", { name: "选择连接 MySQL" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "选择连接 Redis" })).toBeNull();
    await user.selectOptions(scope, "online");
    await user.click(screen.getByRole("button", { name: "重置筛选" }));
    expect(search).toHaveValue("");
    expect(scope).toHaveValue("all");
    await user.selectOptions(scope, "online");
    await user.type(search, "xyz{Escape}");
    expect(screen.getByRole("button", { name: "选择连接 Redis" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "选择连接 MySQL" })).toBeNull();
  });

  it("最近活动按时间倒序，排除失效连接并可按类型筛选", async () => {
    const user = userEvent.setup();
    renderHome({
      recentTables: [
        { ...recentTables[0], visited_at: "2025-01-01T00:00:00Z" },
        { ...recentTables[0], connection_id: "deleted", table: "removed" },
      ],
      recentSql: [{ ...recentSql[0], status: "error", executed_at: "2025-01-02T00:00:00Z" }],
    });
    const panel = within(screen.getByRole("region", { name: "最近活动" }));
    const rows = panel.getAllByRole("button");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("执行失败");
    expect(rows[1]).toHaveAccessibleName("打开最近表 orders");
    await user.selectOptions(panel.getByRole("combobox"), "table");
    expect(panel.getByRole("button")).toHaveAccessibleName("打开最近表 orders");
  });

  it("展示工作台统计、连接卡片、最近活动与快速新建入口", () => {
    renderHome();
    expect(screen.queryByRole("navigation", { name: "常用工具" })).toBeNull();

    expect(screen.getByRole("heading", { name: "数据库工作台" })).toBeInTheDocument();
    expect(screen.getByText(/选择左侧或下方连接开始浏览和管理数据/)).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "连接总数" })).getByText("2")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "连接总数" })).getByText("1 SQL · 1 Redis")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "已连接" })).getByText("1")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "最近访问的表" })).getByText("1")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "最近 SQL" })).getByText("1")).toBeInTheDocument();

    expect(screen.getByText("127.0.0.1:3306")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1:6379")).toBeInTheDocument();
    expect(screen.getByText("库 shop")).toBeInTheDocument();
    expect(screen.getByText("DB 0")).toBeInTheDocument();
    expect(screen.getByText("当前")).toBeInTheDocument();
    expect(screen.getAllByText("只读")).toHaveLength(1);
    expect(screen.getAllByText("已连接").length).toBeGreaterThanOrEqual(2);

    expect(screen.getByRole("button", { name: "新建 MySQL 连接" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建 PostgreSQL 连接" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建 SQLite 连接" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开连接类型选择" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开最近表 orders" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /打开最近 SQL SELECT \* FROM orders/ })).toBeInTheDocument();
  });

  it("点击连接、打开、编辑、选择、快速新建与最近活动触发对应回调", async () => {
    const user = userEvent.setup();
    const { props } = renderHome();
    const onConnect = props.onConnect as ReturnType<typeof vi.fn>;
    const onEdit = props.onEdit as ReturnType<typeof vi.fn>;
    const onNewConnection = props.onNewConnection as ReturnType<typeof vi.fn>;
    const onSelect = props.onSelect as ReturnType<typeof vi.fn>;
    const onOpenRecentTable = props.onOpenRecentTable as ReturnType<typeof vi.fn>;
    const onOpenRecentSql = props.onOpenRecentSql as ReturnType<typeof vi.fn>;

    await user.click(screen.getByRole("button", { name: "选择连接 MySQL" }));
    expect(onSelect).toHaveBeenCalledWith(sqlConnection);
    await user.click(screen.getByRole("button", { name: "连接 MySQL" }));
    expect(onConnect).toHaveBeenCalledWith(sqlConnection);
    await user.click(screen.getByRole("button", { name: "打开 Redis" }));
    expect(onConnect).toHaveBeenCalledWith(redisConnection);
    await user.click(screen.getByRole("button", { name: "编辑连接 Redis" }));
    expect(onEdit).toHaveBeenCalledWith(redisConnection);

    await user.click(screen.getByRole("button", { name: "新建 MySQL 连接" }));
    expect(onNewConnection).toHaveBeenLastCalledWith("mysql");
    await user.click(screen.getByRole("button", { name: "新建 PostgreSQL 连接" }));
    expect(onNewConnection).toHaveBeenLastCalledWith("postgres");
    await user.click(screen.getByRole("button", { name: "打开连接类型选择" }));
    expect(onNewConnection).toHaveBeenCalledTimes(3);
    expect(onNewConnection.mock.calls.at(-1)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "新建连接" }));
    expect(onNewConnection).toHaveBeenCalledTimes(4);

    await user.click(screen.getByRole("button", { name: "打开最近表 orders" }));
    expect(onOpenRecentTable).toHaveBeenCalledWith(recentTables[0]);
    await user.click(screen.getByRole("button", { name: /打开最近 SQL SELECT \* FROM orders/ }));
    expect(onOpenRecentSql).toHaveBeenCalledWith(recentSql[0]);
  });

  it("连接中时禁用对应卡片按钮并展示加载文案", () => {
    renderHome({ connectingId: "sql:mysql-1" });

    const connectButton = screen.getByRole("button", { name: "连接 MySQL" });
    expect(connectButton).toBeDisabled();
    expect(connectButton).toHaveTextContent("连接中…");
    expect(screen.getByRole("button", { name: "打开 Redis" })).toBeEnabled();
  });

  it("未传入连接列表时回退为单张目标连接卡片", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    const onEdit = vi.fn();
    render(
      <HomePage
        target={legacyTarget}
        connecting
        onConnect={onConnect}
        onEdit={onEdit}
        onNewConnection={vi.fn()}
      />,
    );

    expect(screen.getByText("127.0.0.1:3306")).toBeInTheDocument();
    const connectButton = screen.getByRole("button", { name: "连接 MySQL" });
    expect(connectButton).toBeDisabled();
    expect(connectButton).toHaveTextContent("连接中…");
    expect(screen.getByRole("button", { name: "编辑连接 MySQL" })).toBeEnabled();
    expect(screen.getByText(/连接数据库并打开表后/)).toBeInTheDocument();
    expect(screen.getByText(/还没有执行记录/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "编辑连接 MySQL" }));
    expect(onEdit).toHaveBeenCalledWith(legacyTarget);
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("没有连接时展示引导空状态并可快速新建", async () => {
    const user = userEvent.setup();
    const onNewConnection = vi.fn();
    render(
      <HomePage
        connections={[]}
        onConnect={vi.fn()}
        onEdit={vi.fn()}
        onNewConnection={onNewConnection}
      />,
    );

    expect(screen.getByRole("heading", { name: "数据库工作台" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "还没有保存的连接" })).toBeInTheDocument();
    expect(screen.getByText(/选择一个数据库引擎创建第一个连接/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "我的连接" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "新建 PostgreSQL 连接" }));
    expect(onNewConnection).toHaveBeenLastCalledWith("postgres");
    await user.click(screen.getByRole("button", { name: "新建连接" }));
    await waitFor(() => expect(onNewConnection).toHaveBeenLastCalledWith());
  });
});
