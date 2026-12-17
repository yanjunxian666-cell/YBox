import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HomePage, type WorkbenchTarget } from "./HomePage";

const target: WorkbenchTarget = {
  kind: "sql",
  id: "mysql-1",
  name: "MySQL",
  address: "127.0.0.1:3306",
  tone: "mysql",
  connected: false,
};

describe("HomePage", () => {
  it("展示数据库工作台与选中的连接卡片", () => {
    render(<HomePage target={target} onConnect={vi.fn()} onEdit={vi.fn()} onNewConnection={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "数据库工作台" })).toBeInTheDocument();
    expect(screen.getByText("选择左侧连接，开始浏览和管理数据")).toBeInTheDocument();
    expect(screen.getByText("MySQL")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1:3306")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "连接" })).toBeInTheDocument();
  });

  it("点击连接、编辑与新建按钮时触发对应回调", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    const onEdit = vi.fn();
    const onNewConnection = vi.fn();
    render(<HomePage target={target} onConnect={onConnect} onEdit={onEdit} onNewConnection={onNewConnection} />);

    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(onConnect).toHaveBeenCalledWith(target);
    await user.click(screen.getByRole("button", { name: "编辑连接" }));
    expect(onEdit).toHaveBeenCalledWith(target);
    await user.click(screen.getByRole("button", { name: "新建连接" }));
    expect(onNewConnection).toHaveBeenCalledTimes(1);
  });

  it("没有连接时展示空状态并可新建连接", async () => {
    const user = userEvent.setup();
    const onNewConnection = vi.fn();
    render(<HomePage onConnect={vi.fn()} onEdit={vi.fn()} onNewConnection={onNewConnection} />);

    expect(screen.getByText(/还没有保存的连接/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑连接" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "新建连接" }));
    expect(onNewConnection).toHaveBeenCalledTimes(1);
  });
});
