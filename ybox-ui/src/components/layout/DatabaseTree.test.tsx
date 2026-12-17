import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { SavedConnection, SessionInfo } from "../../types/domain";
import { DatabaseTree } from "./DatabaseTree";

vi.mock("../../services/tauri", () => ({
  api: {
    listSessions: vi.fn(),
    listDatabases: vi.fn(),
    listSchemas: vi.fn(),
    listSqlHistory: vi.fn(),
    listTables: vi.fn(),
    getObjectCounts: vi.fn(),
    selectDatabase: vi.fn(),
    disconnectDatabase: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const connection: SavedConnection = {
  id: "test-postgres",
  name: "PostgreSQL test",
  database_type: "postgres",
  database: "primary",
  readonly: false,
  has_password: false,
  created_at: "",
  updated_at: "",
};

function session(activeDatabase: string, connectedDatabases: string[]): SessionInfo {
  return {
    connection_id: connection.id,
    database: activeDatabase,
    active_database: activeDatabase,
    connected_databases: connectedDatabases,
    database_type: "postgres",
    connected_at: "",
  };
}

function renderTree(filter = "") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenData = vi.fn();
  const onOpenTable = vi.fn();
  const onOpenSql = vi.fn(() => useWorkspace.getState().database);

  function ConnectedTree() {
    const database = useWorkspace((state) => state.database);
    const schema = useWorkspace((state) => state.schema);
    return (
      <DatabaseTree
        connectionId={connection.id}
        connection={connection}
        database={database}
        schema={schema}
        filter={filter}
        onOpenData={onOpenData}
        onOpenTable={onOpenTable}
        onOpenSql={onOpenSql}
        onOverview={vi.fn()}
        onOpenEr={vi.fn()}
      />
    );
  }

  render(
    <QueryClientProvider client={client}>
      <ConnectedTree />
    </QueryClientProvider>,
  );
  return { onOpenSql };
}

beforeEach(() => {
  useWorkspace.setState({ showTableComments: true });
  useWorkspace.getState().setConnection(connection.id, "primary", "public");
  vi.mocked(api.listSessions).mockResolvedValue([session("primary", ["primary"])]);
  vi.mocked(api.listDatabases).mockResolvedValue([{ name: "primary" }, { name: "analytics" }]);
  vi.mocked(api.listSchemas).mockResolvedValue([{ name: "public" }]);
  vi.mocked(api.listSqlHistory).mockResolvedValue([]);
  vi.mocked(api.getObjectCounts).mockResolvedValue({ tables: 1, views: 0 });
  vi.mocked(api.listTables).mockImplementation(async (_connectionId, database) => [
    { name: `${database}_table`, kind: "BASE TABLE", schema: "public" },
  ]);
  vi.mocked(api.selectDatabase).mockResolvedValue(session("analytics", ["analytics", "primary"]));
});

afterEach(() => useWorkspace.getState().resetWorkspace());

describe("DatabaseTree", () => {
  it("opens each database's menu by right-click or by its action button", async () => {
    const user = userEvent.setup();
    vi.mocked(api.disconnectDatabase).mockResolvedValue(session("analytics", ["analytics"]));
    const { onOpenSql } = renderTree();

    const analytics = await screen.findByRole("button", { name: "analytics" });
    fireEvent.contextMenu(analytics);
    await user.click(screen.getByRole("menuitem", { name: "连接数据库" }));
    expect(await screen.findByRole("button", { name: "analytics_table" })).toBeVisible();
    expect(api.selectDatabase).toHaveBeenCalledExactlyOnceWith(connection.id, "analytics");

    vi.mocked(api.selectDatabase).mockResolvedValueOnce(session("primary", ["analytics", "primary"]));
    await user.click(screen.getByRole("button", { name: "primary 操作" }));
    await user.click(screen.getByRole("menuitem", { name: "新建查询" }));
    await waitFor(() => expect(onOpenSql).toHaveReturnedWith("primary"));

    fireEvent.contextMenu(screen.getByRole("button", { name: "primary" }));
    await user.click(screen.getByRole("menuitem", { name: "断开连接" }));
    expect(await screen.findByRole("button", { name: "连接 primary" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "断开 analytics" })).toBeEnabled();
    expect(api.disconnectDatabase).toHaveBeenCalledExactlyOnceWith(connection.id, "primary");
  });

  it("opens a PostgreSQL database after a successful connection and keeps its sibling open", async () => {
    const user = userEvent.setup();
    const accessDenied = new Error("Access denied");
    vi.mocked(api.selectDatabase).mockRejectedValueOnce(accessDenied);
    renderTree();

    expect(await screen.findByRole("button", { name: "primary_table" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "连接 analytics" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("无法连接 analytics", {
      description: accessDenied.message,
    }));
    expect(screen.getByRole("button", { name: "展开 analytics", expanded: false })).toBeDisabled();
    expect(screen.getByRole("button", { name: "primary" })).toHaveAttribute("aria-current", "true");
    expect(vi.mocked(api.listTables).mock.calls.some(([, database]) => database === "analytics")).toBe(false);

    await user.click(screen.getByRole("button", { name: "连接 analytics" }));

    expect(await screen.findByRole("button", { name: "analytics_table" })).toBeVisible();
    expect(screen.getByRole("button", { name: "收起 analytics", expanded: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "analytics" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "断开 primary" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "primary_table" })).toBeVisible();
    expect(api.selectDatabase).toHaveBeenCalledTimes(2);
  });

  it("closes and reopens the current branch without changing the workspace", async () => {
    const user = userEvent.setup();
    const tabId = useWorkspace.getState().openTab({
      kind: "sql",
      title: "Query",
      connectionId: connection.id,
      database: "primary",
      schema: "public",
    });
    renderTree();

    expect(await screen.findByRole("button", { name: "primary_table" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "收起 primary", expanded: true }));

    expect(screen.getByRole("button", { name: "断开 primary" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "primary" })).toHaveAttribute("aria-current", "true");
    expect(screen.queryByRole("button", { name: "primary_table" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "展开 primary", expanded: false }));

    expect(await screen.findByRole("button", { name: "primary_table" })).toBeVisible();
    expect(screen.getByRole("button", { name: "收起 primary", expanded: true })).toBeVisible();
    expect(useWorkspace.getState()).toMatchObject({ database: "primary", schema: "public", activeTabId: tabId });
    expect(api.selectDatabase).not.toHaveBeenCalled();
    expect(api.disconnectDatabase).not.toHaveBeenCalled();
    expect(api.listTables).toHaveBeenCalledExactlyOnceWith(connection.id, "primary", "public");
  });

  it("shows table comments and matches them in the object filter", async () => {
    vi.mocked(api.listTables).mockResolvedValue([
      { name: "users", kind: "BASE TABLE", schema: "public", comment: "客户资料" },
    ]);
    renderTree("客户");

    expect(await screen.findByTitle("users · 客户资料 · 浏览数据")).toBeVisible();
    expect(screen.getByText("客户资料")).toBeVisible();

    act(() => { useWorkspace.setState({ showTableComments: false }); });
    expect(screen.queryByTitle("users · 客户资料 · 浏览数据")).not.toBeInTheDocument();
    expect(screen.queryByText("客户资料")).not.toBeInTheDocument();
  });

  it("disconnects each database independently and leaves the catalog and tabs available", async () => {
    const user = userEvent.setup();
    const tab = useWorkspace.getState().openTab({
      kind: "sql",
      title: "Query",
      connectionId: connection.id,
      database: "primary",
    });
    vi.mocked(api.disconnectDatabase)
      .mockResolvedValueOnce(session("analytics", ["analytics"]))
      .mockResolvedValueOnce(session("", []));
    renderTree();

    await user.click(await screen.findByRole("button", { name: "连接 analytics" }));
    expect(await screen.findByRole("button", { name: "analytics_table" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "断开 primary" }));

    expect(await screen.findByRole("button", { name: "连接 primary" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "断开 analytics" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "analytics_table" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "primary_table" })).not.toBeInTheDocument();
    expect(useWorkspace.getState().database).toBe("analytics");

    await user.click(screen.getByRole("button", { name: "断开 analytics" }));

    expect(await screen.findByRole("button", { name: "连接 analytics" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "连接 primary" })).toBeEnabled();
    expect(useWorkspace.getState()).toMatchObject({ activeConnectionId: connection.id, database: "", activeTabId: tab });
    expect(api.disconnectDatabase).toHaveBeenNthCalledWith(1, connection.id, "primary");
    expect(api.disconnectDatabase).toHaveBeenNthCalledWith(2, connection.id, "analytics");
    expect(api.selectDatabase).toHaveBeenCalledTimes(1);
  });

  it("offers a create-database entry at the top of the tree", async () => {
    const user = userEvent.setup();
    renderTree();

    const button = await screen.findByRole("button", { name: "新建数据库" });
    await user.click(button);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("新建数据库")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "创建数据库" })).toBeDisabled();
  });
});
