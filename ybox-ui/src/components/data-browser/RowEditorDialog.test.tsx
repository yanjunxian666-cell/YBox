import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ColumnInfo } from "../../types/domain";
import { RowEditorDialog } from "./RowEditorDialog";

function renderRowEditor(id: number | string | null = 1) {
  const columns: ColumnInfo[] = [
    { name: "id", data_type: "INT", nullable: false, primary_key: true, auto_increment: true },
    { name: "payload", data_type: "BLOB", nullable: false, primary_key: false, auto_increment: false },
    { name: "amount", data_type: "DECIMAL", nullable: false, primary_key: false, auto_increment: false },
    { name: "title", data_type: "VARCHAR", nullable: false, primary_key: false, auto_increment: false },
    { name: "note", data_type: "VARCHAR", nullable: false, primary_key: false, auto_increment: false },
  ];
  const onSubmit = vi.fn(async () => {});
  const onClose = vi.fn();

  render(
    <RowEditorDialog
      open
      target={{
        mode: "update",
        row: { values: { id, payload: "AAEC/w==", amount: "12345678901234567890.00100", title: "old", note: "" } },
      }}
      columns={columns}
      onClose={onClose}
      onSubmit={onSubmit}
    />,
  );

  return { onClose, onSubmit };
}

describe("RowEditorDialog", () => {
  it("omits the generated primary key when inserting", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => {});
    render(<RowEditorDialog open target={{ mode: "insert" }} onClose={vi.fn()} onSubmit={submit} columns={[
      { name: "id", data_type: "INT", primary_key: true, auto_increment: true, nullable: false },
      { name: "name", data_type: "VARCHAR", primary_key: false, auto_increment: false, nullable: false },
    ]} />);
    await user.type(screen.getAllByRole("textbox").find(el => !el.hasAttribute("disabled"))!, "alice");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(submit).toHaveBeenCalledWith({ name: "alice" }, "insert");
  });

  it("allows entering a manual integer primary key when inserting", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => {});
    render(<RowEditorDialog open target={{ mode: "insert" }} onClose={vi.fn()} onSubmit={submit} columns={[
      { name: "id", data_type: "INT", primary_key: true, auto_increment: false, nullable: false },
      { name: "name", data_type: "VARCHAR", primary_key: false, auto_increment: false, nullable: false },
    ]} />);
    await user.type(screen.getByRole("textbox", { name: /id/ }), "7");
    await user.type(screen.getByRole("textbox", { name: /name/ }), "alice");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(submit).toHaveBeenCalledWith({ id: "7", name: "alice" }, "insert");
  });

  it("submits NULL when choosing NULL for a boolean column", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => {});
    render(<RowEditorDialog
      open
      target={{ mode: "update", row: { values: { id: 1, active: 1 } } }}
      onClose={vi.fn()}
      onSubmit={submit}
      columns={[
        { name: "id", data_type: "INT", primary_key: true, auto_increment: true, nullable: false },
        { name: "active", data_type: "BOOLEAN", primary_key: false, auto_increment: false, nullable: true },
      ]}
    />);
    await user.selectOptions(screen.getByRole("combobox"), "");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(submit).toHaveBeenCalledWith({ active: null }, "update", { id: "1" });
  });

  it("does not submit untouched default expressions when inserting", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => {});
    render(<RowEditorDialog
      open
      target={{ mode: "insert" }}
      onClose={vi.fn()}
      onSubmit={submit}
      columns={[
        { name: "id", data_type: "INT", primary_key: true, auto_increment: true, nullable: false },
        { name: "name", data_type: "VARCHAR", primary_key: false, auto_increment: false, nullable: false },
        { name: "created_at", data_type: "TIMESTAMP", primary_key: false, auto_increment: false, nullable: false, default_value: "CURRENT_TIMESTAMP" },
        { name: "note", data_type: "VARCHAR", primary_key: false, auto_increment: false, nullable: true, default_value: "'draft'" },
      ]}
    />);
    await user.type(screen.getByRole("textbox", { name: /name/ }), "alice");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(submit).toHaveBeenCalledWith({ name: "alice" }, "insert");
  });

  it("skips an update if all values are unchanged", async () => {
    const user = userEvent.setup();
    const { onClose, onSubmit } = renderRowEditor();

    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("没有需要保存的更改。")).toBeInTheDocument();
  });

  it("omits unchanged binary, decimal, and empty text values from an update", async () => {
    const user = userEvent.setup();
    const { onClose, onSubmit } = renderRowEditor();
    const title = screen.getByRole("textbox", { name: /title/ });

    await user.clear(title);
    await user.type(title, "new");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ title: "new" }, "update", { id: "1" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps a large integer primary key exact when submitting an edit", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderRowEditor("9007199254740993");
    await user.type(screen.getByRole("textbox", { name: /title/ }), "!");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ title: "old!" }, "update", { id: "9007199254740993" });
  });

  it("blocks an edit when an existing row has a null primary key", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderRowEditor(null);
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("更新记录需要完整且非 NULL 的主键。")).toBeInTheDocument();
  });
});
