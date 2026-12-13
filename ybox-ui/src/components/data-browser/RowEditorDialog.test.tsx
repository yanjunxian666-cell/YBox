import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ColumnInfo } from "../../types/domain";
import { RowEditorDialog } from "./RowEditorDialog";

function renderRowEditor() {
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
        row: { values: { id: 1, payload: "AAEC/w==", amount: "12345678901234567890.00100", title: "old", note: "" } },
      }}
      columns={columns}
      onClose={onClose}
      onSubmit={onSubmit}
    />,
  );

  return { onClose, onSubmit };
}

describe("RowEditorDialog", () => {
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
});
