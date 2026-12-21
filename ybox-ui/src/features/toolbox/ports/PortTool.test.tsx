import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { PortTool } from "./PortTool";
import { portToolsApi, type ListeningPort } from "./port-tools-api";

vi.mock("./port-tools-api", () => ({
  portToolsApi: { list: vi.fn(), kill: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const entries: ListeningPort[] = [
  { port: 3306, process_name: "mysqld.exe", pid: 7216, local_address: "127.0.0.1:3306", state: "LISTENING", protocol: "TCP" },
  { port: 8080, process_name: "node.exe", pid: 24808, local_address: "0.0.0.0:8080", state: "LISTENING", protocol: "TCP" },
  { port: 135, process_name: "System", pid: 4, local_address: "0.0.0.0:135", state: "LISTENING", protocol: "TCP" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(portToolsApi.list).mockResolvedValue(entries);
  vi.mocked(portToolsApi.kill).mockResolvedValue(undefined);
});

describe("PortTool", () => {
  it("加载监听端口并统计数量，输入即筛选并支持清空", async () => {
    const user = userEvent.setup();
    render(<PortTool />);

    expect(await screen.findByText("mysqld.exe")).toBeInTheDocument();
    expect(screen.getByText("node.exe")).toBeInTheDocument();
    expect(screen.getByText(":3306")).toBeInTheDocument();
    expect(screen.getByText("共 3 个")).toBeInTheDocument();

    const input = screen.getByRole("textbox", { name: "搜索端口或进程" });
    await user.type(input, "node");
    expect(screen.getByText("node.exe")).toBeInTheDocument();
    expect(screen.queryByText("mysqld.exe")).not.toBeInTheDocument();
    expect(screen.getByText("匹配 1 / 3 个")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(input).toHaveValue("");
    expect(screen.getByText("mysqld.exe")).toBeInTheDocument();
    expect(screen.getByText("共 3 个")).toBeInTheDocument();

    await user.type(input, ":8080");
    expect(screen.getByText("node.exe")).toBeInTheDocument();
    expect(screen.queryByText("mysqld.exe")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(input).toHaveValue("");
    expect(screen.getByText("mysqld.exe")).toBeInTheDocument();
  });

  it("常用端口可快速筛选并再次点击取消", async () => {
    const user = userEvent.setup();
    render(<PortTool />);

    expect(await screen.findByText("mysqld.exe")).toBeInTheDocument();
    const common = screen.getByRole("button", { name: "3306" });
    await user.click(common);
    expect(common).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("mysqld.exe")).toBeInTheDocument();
    expect(screen.queryByText("node.exe")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "搜索端口或进程" })).toHaveValue("3306");

    await user.click(common);
    expect(common).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("node.exe")).toBeInTheDocument();
    expect(screen.getByText("共 3 个")).toBeInTheDocument();
  });

  it("筛选无结果时展示空状态并可一键清除筛选", async () => {
    const user = userEvent.setup();
    render(<PortTool />);

    expect(await screen.findByText("mysqld.exe")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "搜索端口或进程" }), "9999");

    expect(screen.getByText("未找到与「9999」匹配的端口占用")).toBeInTheDocument();
    expect(screen.getByText("匹配 0 / 3 个")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("mysqld.exe")).toBeInTheDocument();
    expect(screen.getByText("共 3 个")).toBeInTheDocument();
  });

  it("确认后结束进程并刷新列表，系统进程按钮禁用", async () => {
    const user = userEvent.setup();
    render(<PortTool />);

    const systemRow = (await screen.findByText("System")).closest("tr")!;
    expect(within(systemRow).getByRole("button", { name: /结束进程/ })).toBeDisabled();

    const nodeRow = screen.getByText("node.exe").closest("tr")!;
    await user.click(within(nodeRow).getByRole("button", { name: /结束进程/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("24808")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "结束进程" }));

    await waitFor(() => expect(portToolsApi.kill).toHaveBeenCalledWith(24808));
    await waitFor(() => expect(portToolsApi.list).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalled();
  });

  it("结束进程失败时提示错误并刷新列表", async () => {
    const user = userEvent.setup();
    vi.mocked(portToolsApi.kill).mockRejectedValueOnce(new Error("拒绝访问"));
    render(<PortTool />);

    const nodeRow = (await screen.findByText("node.exe")).closest("tr")!;
    await user.click(within(nodeRow).getByRole("button", { name: /结束进程/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "结束进程" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("结束进程失败", { description: "拒绝访问" }));
    await waitFor(() => expect(portToolsApi.list).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("读取失败时展示错误并支持重试", async () => {
    const user = userEvent.setup();
    vi.mocked(portToolsApi.list).mockRejectedValueOnce(new Error("netstat 执行失败"));
    render(<PortTool />);

    expect(await screen.findByRole("alert")).toHaveTextContent("netstat 执行失败");
    expect(screen.getByText("读取失败，未能获取监听端口")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("mysqld.exe")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("结束进程前说明同一进程占用的其他端口", async () => {
    const user = userEvent.setup();
    vi.mocked(portToolsApi.list).mockResolvedValue([
      ...entries,
      { port: 8081, process_name: "node.exe", pid: 24808, local_address: "0.0.0.0:8081", state: "LISTENING", protocol: "TCP" },
    ]);
    render(<PortTool />);
    const nodeRow = (await screen.findByText(":8080")).closest("tr")!;
    await user.click(within(nodeRow).getByRole("button", { name: /结束进程/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(":8081");
  });
});
