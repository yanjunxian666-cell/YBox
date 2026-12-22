import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, pickExportPath } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import type { ColumnInfo, TableDataResult, TableMetadata } from "@/types/domain";
import { DataBrowser } from "./DataBrowser";

vi.mock("@/services/tauri", () => ({
  isTauri: () => true,
  pickExportPath: vi.fn(),
  api: {
    getTableMetadata: vi.fn(),
    getTableData: vi.fn(),
    updateRow: vi.fn(),
    insertRow: vi.fn(),
    deleteRows: vi.fn(),
    exportData: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const columns: ColumnInfo[] = [
  { name: "id", data_type: "BIGINT", nullable: false, primary_key: true, auto_increment: true },
  { name: "username", data_type: "VARCHAR", nullable: false, primary_key: false, auto_increment: false },
  { name: "password", data_type: "VARCHAR", nullable: true, primary_key: false, auto_increment: false },
];

const metadata: TableMetadata = {
  name: "sys_user",
  database: "catering_db",
  kind: "BASE TABLE",
  columns,
  indexes: [],
  foreign_keys: [],
  capabilities: { insert: true, update: true, delete: true, create: true, alter: true, truncate: true },
};

const data: TableDataResult = {
  columns,
  rows: [{ values: { id: 1, username: "finance", password: "secret" } }],
  total: 1,
  page: 1,
  page_size: 25,
  duration_ms: 5,
};

function renderBrowser() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DataBrowser connectionId="c1" database="catering_db" table="sys_user" dialect="mysql" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspace.setState({ pageSize: 25, showFieldTypes: false });
  vi.mocked(api.getTableMetadata).mockResolvedValue(metadata);
  vi.mocked(api.getTableData).mockResolvedValue(data);
  vi.mocked(api.updateRow).mockResolvedValue(1);
});

describe("DataBrowser inline editing", () => {
  it("edits a cell inline, tracks pending changes and submits them", async () => {
    const user = userEvent.setup();
    renderBrowser();
    const cell = await screen.findByText("finance");

    await user.click(cell);
    const input = screen.getByRole("textbox", { name: "编辑 username" });
    await user.clear(input);
    await user.type(input, "operator111{Enter}");

    expect(await screen.findByText("1 处修改")).toBeInTheDocument();
    expect(screen.getByText("operator111")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(api.updateRow).toHaveBeenCalledWith(expect.objectContaining({
      connection_id: "c1",
      database: "catering_db",
      table: "sys_user",
      values: { username: "operator111" },
      key_values: { id: "1" },
    })));
    expect(toast.success).toHaveBeenCalledWith("已提交 1 处修改");
  });

  it("rolls back pending cell edits without writing to the database", async () => {
    const user = userEvent.setup();
    renderBrowser();
    const cell = await screen.findByText("finance");

    await user.click(cell);
    const input = screen.getByRole("textbox", { name: "编辑 username" });
    await user.clear(input);
    await user.type(input, "temporary{Enter}");
    expect(await screen.findByText("1 处修改")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "回滚" }));
    expect(screen.queryByText("1 处修改")).not.toBeInTheDocument();
    expect(screen.getByText("finance")).toBeInTheDocument();
    expect(api.updateRow).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("已回滚未提交的修改");
  });

  it("cancels inline editing with Escape without creating a pending change", async () => {
    const user = userEvent.setup();
    renderBrowser();
    const cell = await screen.findByText("finance");

    await user.click(cell);
    const input = screen.getByRole("textbox", { name: "编辑 username" });
    await user.clear(input);
    await user.type(input, "discard{Escape}");

    expect(screen.queryByText("1 处修改")).not.toBeInTheDocument();
    expect(screen.getByText("finance")).toBeInTheDocument();
  });

  it("exports to a chosen desktop file path instead of returning huge content", async () => {
    const user = userEvent.setup();
    vi.mocked(pickExportPath).mockResolvedValue("C:/tmp/sys_user.csv");
    vi.mocked(api.exportData).mockResolvedValue({
      filename: "sys_user.csv",
      content: "",
      mime_type: "text/csv",
      path: "C:/tmp/sys_user.csv",
      rows: 1,
    });
    renderBrowser();
    await screen.findByText("finance");

    await user.click(screen.getByRole("button", { name: "导出" }));
    await user.click(screen.getByRole("button", { name: /CSV 表格文件/ }));

    await waitFor(() => expect(api.exportData).toHaveBeenCalledWith(expect.objectContaining({
      connection_id: "c1",
      database: "catering_db",
      table: "sys_user",
      page: 1,
      format: "csv",
      path: "C:/tmp/sys_user.csv",
    })));
    expect(toast.success).toHaveBeenCalledWith("已导出全部筛选结果 · sys_user.csv", { description: "C:/tmp/sys_user.csv" });
  });
});
