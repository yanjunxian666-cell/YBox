import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../../services/tauri";
import type { SavedConnection } from "../../types/domain";
import { CreateDatabaseDialog } from "./CreateDatabaseDialog";

vi.mock("../../services/tauri", () => ({
  api: { createDatabase: vi.fn() },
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

const postgres: SavedConnection = { ...mysql, id: "pg-1", name: "PostgreSQL", database_type: "postgres", port: 5432 };
const sqlite: SavedConnection = { ...mysql, id: "sqlite-1", name: "SQLite", database_type: "sqlite", host: undefined, port: undefined };

function renderDialog(connection: SavedConnection, onOpenChange = vi.fn(), onCreated = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CreateDatabaseDialog
        open
        onOpenChange={onOpenChange}
        connectionId={connection.id}
        connection={connection}
        onCreated={onCreated}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange, onCreated };
}

beforeEach(() => vi.resetAllMocks());

describe("CreateDatabaseDialog", () => {
  it("disables creation when the name is empty and shows a real preview placeholder", async () => {
    const user = userEvent.setup();
    renderDialog(mysql);

    expect(screen.getByRole("button", { name: "创建数据库" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    expect(screen.getByText(/这里会生成真实的 CREATE DATABASE 语句预览/)).toBeInTheDocument();
    expect(screen.queryByText(/-- Error/)).not.toBeInTheDocument();
  });

  it("previews MySQL SQL with charset and collation and submits the request", async () => {
    const user = userEvent.setup();
    const { onOpenChange, onCreated } = renderDialog(mysql);

    await user.type(screen.getByLabelText(/数据库名/), "shop");
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    expect(screen.getByText("CREATE DATABASE `shop`;")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "基本设置" }));
    await user.selectOptions(screen.getByLabelText("字符集"), "utf8mb4");
    await user.selectOptions(screen.getByLabelText("排序规则"), "utf8mb4_unicode_ci");
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    expect(screen.getByText("CREATE DATABASE `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "创建数据库" }));
    await waitFor(() => expect(api.createDatabase).toHaveBeenCalledWith({
      connection_id: "mysql-1",
      name: "shop",
      charset: "utf8mb4",
      collation: "utf8mb4_unicode_ci",
    }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCreated).toHaveBeenCalledWith("shop");
  });

  it("rejects invalid MySQL names without rendering an error as SQL", async () => {
    const user = userEvent.setup();
    renderDialog(mysql);

    const input = screen.getByLabelText(/数据库名/);
    await user.type(input, "a.b");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("数据库名不能包含 /、\\ 或 .。");
    expect(screen.getByRole("button", { name: "创建数据库" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    expect(screen.getByText(/当前输入无法生成 SQL/)).toBeInTheDocument();
    expect(screen.queryByText(/-- Error/)).not.toBeInTheDocument();
  });

  it("uses PostgreSQL quoting and hides MySQL charset options", async () => {
    const user = userEvent.setup();
    renderDialog(postgres);

    expect(screen.queryByLabelText("字符集")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/数据库名/), "analytics");
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    expect(screen.getByText('CREATE DATABASE "analytics";')).toBeInTheDocument();
  });

  it("explains that SQLite cannot create databases via SQL", () => {
    renderDialog(sqlite);
    expect(screen.getByText(/SQLite 数据库对应本地文件/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建数据库" })).toBeDisabled();
  });

  it("shows validation in the dialog footer flow without enabling submit", async () => {
    const user = userEvent.setup();
    renderDialog(mysql);
    await user.type(screen.getByLabelText(/数据库名/), "   ");
    expect(screen.getByRole("button", { name: "创建数据库" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "SQL 预览" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/请先在“基本设置”中填写有效的数据库名/)).toBeInTheDocument();
  });
});
