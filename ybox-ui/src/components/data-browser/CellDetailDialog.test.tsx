import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ColumnInfo } from "../../types/domain";
import { CellDetailDialog } from "./CellDetailDialog";

const textColumn: ColumnInfo = {
  name: "username",
  data_type: "VARCHAR",
  nullable: true,
  primary_key: false,
  auto_increment: false,
};

describe("CellDetailDialog", () => {
  it("edits a cell value and saves changes", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    const onClose = vi.fn();
    render(<CellDetailDialog column={textColumn} value="finance" editable onSave={onSave} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: "username 单元格值" });
    await user.clear(input);
    await user.type(input, "operator111");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith("operator111");
    expect(onClose).toHaveBeenCalled();
  });

  it("saves NULL for nullable cells", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    render(<CellDetailDialog column={textColumn} value="finance" editable onSave={onSave} onClose={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "设为 NULL" }));
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(null);
  });

  it("requires a value for non-nullable cells and reports unchanged edits", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    const required: ColumnInfo = { ...textColumn, nullable: false };
    const { unmount } = render(<CellDetailDialog column={required} value="finance" editable onSave={onSave} onClose={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "username 单元格值" });
    await user.clear(input);
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText("必填字段不能为空。")).toBeInTheDocument();
    unmount();

    render(<CellDetailDialog column={textColumn} value="finance" editable onSave={onSave} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("没有需要保存的更改。")).toBeInTheDocument();
  });

  it("shows read-only content and note when editing is unavailable", () => {
    render(<CellDetailDialog column={textColumn} value="finance" onClose={vi.fn()} readOnlyNote="只读连接不可修改数据。" />);

    expect(screen.getByText("finance")).toBeInTheDocument();
    expect(screen.getByText("只读连接不可修改数据。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument();
  });

  it("edits boolean values with a select", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    const booleanColumn: ColumnInfo = { ...textColumn, name: "active", data_type: "BOOLEAN" };
    render(<CellDetailDialog column={booleanColumn} value={1} editable onSave={onSave} onClose={vi.fn()} />);

    const select = screen.getByRole("combobox", { name: "active 单元格值" });
    expect(select).toHaveValue("1");
    await user.selectOptions(select, "0");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith("0");
  });
});
