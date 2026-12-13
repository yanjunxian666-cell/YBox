import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentTable, SqlHistoryEntry } from "../../types/domain";
import { api } from "../../services/tauri";
import { HomeDashboard } from "./HomeDashboard";

vi.mock("../../services/tauri", () => ({
  isTauri: () => true,
  api: {
    listRecentTables: vi.fn(),
    listSqlHistory: vi.fn(),
  },
}));

const listRecentTables = vi.mocked(api.listRecentTables);
const listSqlHistory = vi.mocked(api.listSqlHistory);

const now = Date.now();

const recentTables: RecentTable[] = [
  {
    connection_id: "c1",
    connection_name: "生产库",
    database: "shop",
    schema: "public",
    table: "orders",
    visited_at: new Date(now - 5.5 * 60_000).toISOString(),
  },
  {
    connection_id: "c2",
    connection_name: "本地库",
    database: "blog",
    table: "posts",
    visited_at: new Date(now - 3.5 * 3_600_000).toISOString(),
  },
];

const historyEntries: SqlHistoryEntry[] = [
  {
    id: "h1",
    connection_id: "c1",
    connection_name: "生产库",
    database: "shop",
    sql: "SELECT *\n  FROM orders",
    status: "success",
    duration_ms: 12,
    favorite: false,
    executed_at: new Date(now - 1.5 * 3_600_000).toISOString(),
  },
];

function renderDashboard() {
  const props = {
    onOpenRecentTable: vi.fn(),
    onOpenSqlEntry: vi.fn(),
    onNewQuery: vi.fn(),
    onOpenTesting: vi.fn(),
    onOpenOperations: vi.fn(),
    onOpenToolbox: vi.fn(),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <HomeDashboard {...props} />
    </QueryClientProvider>,
  );
  return props;
}

beforeEach(() => {
  listRecentTables.mockResolvedValue([]);
  listSqlHistory.mockResolvedValue([]);
});

describe("HomeDashboard", () => {
  it("展示最近打开的表与最近查询", async () => {
    listRecentTables.mockResolvedValue(recentTables);
    listSqlHistory.mockResolvedValue(historyEntries);
    renderDashboard();

    expect(await screen.findByText("orders")).toBeInTheDocument();
    expect(screen.getByText("生产库 · shop · public")).toBeInTheDocument();
    expect(screen.getByText("5 分钟前")).toBeInTheDocument();
    expect(screen.getByText("3 小时前")).toBeInTheDocument();

    expect(screen.getByText("SELECT * FROM orders")).toBeInTheDocument();
    expect(screen.getByText("成功")).toBeInTheDocument();
    expect(screen.getByText("1 小时前")).toBeInTheDocument();
  });

  it("点击最近表或最近查询时触发对应回调", async () => {
    listRecentTables.mockResolvedValue(recentTables);
    listSqlHistory.mockResolvedValue(historyEntries);
    const user = userEvent.setup();
    const props = renderDashboard();

    await user.click(await screen.findByRole("button", { name: /^orders/ }));
    expect(props.onOpenRecentTable).toHaveBeenCalledWith(recentTables[0]);

    await user.click(screen.getByRole("button", { name: /SELECT \* FROM orders/ }));
    expect(props.onOpenSqlEntry).toHaveBeenCalledWith(historyEntries[0]);
  });

  it("没有记录时显示空状态", async () => {
    renderDashboard();

    expect(await screen.findByText("还没有浏览过任何表")).toBeInTheDocument();
    expect(screen.getByText("还没有执行过查询")).toBeInTheDocument();
  });

  it("快速开始入口分别触发对应回调", async () => {
    const user = userEvent.setup();
    const props = renderDashboard();

    await screen.findByText("还没有执行过查询");
    await user.click(screen.getByRole("button", { name: /新建查询/ }));
    await user.click(screen.getByRole("button", { name: /API 请求/ }));
    await user.click(screen.getByRole("button", { name: /服务器运维/ }));
    await user.click(screen.getByRole("button", { name: /工具箱/ }));

    expect(props.onNewQuery).toHaveBeenCalledTimes(1);
    expect(props.onOpenTesting).toHaveBeenCalledTimes(1);
    expect(props.onOpenOperations).toHaveBeenCalledTimes(1);
    expect(props.onOpenToolbox).toHaveBeenCalledTimes(1);
  });
});
