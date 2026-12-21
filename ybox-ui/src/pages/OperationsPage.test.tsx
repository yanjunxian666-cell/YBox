import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { OperationsPage, type OperationsServerCommand } from "./OperationsPage";
import { createProfile, profileKey } from "@/features/operations/profiles";
import { ops } from "@/features/operations/operations-api";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/features/operations/EmbeddedTerminal", () => ({
  default: ({ tab }: { tab: { endpoint: { name: string } } }) => <div data-testid="embedded-terminal">{tab.endpoint.name}</div>,
}));
vi.mock("@/features/operations/operations-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/operations/operations-api")>();
  return {
    ...actual,
    ops: {
      ...actual.ops,
      forget: vi.fn(async () => undefined),
      openSession: vi.fn(async () => undefined),
    },
  };
});

function savedServer() {
  return {
    ...createProfile("ssh"),
    id: "s1",
    name: "测试服务器",
    host: "159.75.21.66",
    port: 22,
    username: "root",
    credential: "cred-1",
    hasPassword: true,
  };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(profileKey, JSON.stringify([savedServer()]));
  vi.mocked(ops.forget).mockResolvedValue(undefined);
  vi.mocked(ops.openSession).mockResolvedValue(undefined);
});

function renderPage(serverCommand?: OperationsServerCommand) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <OperationsPage initialTab="servers" serverCommand={serverCommand} />
    </QueryClientProvider>,
  );
}

describe("OperationsPage 服务器连接", () => {
  it("展示连接统计与状态，支持复制地址、打开和关闭连接", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPage();

    expect(screen.getByText("连接列表 · 1")).toBeInTheDocument();
    expect(screen.getByText("0 已连接")).toBeInTheDocument();
    const row = screen.getByText("测试服务器").closest("button")!;
    expect(row).toHaveAttribute("title", expect.stringContaining("未连接"));

    await user.click(screen.getByRole("button", { name: "测试服务器 操作" }));
    let menu = screen.getByRole("menu", { name: "测试服务器 连接操作" });
    expect(within(menu).getByRole("menuitem", { name: "关闭连接" })).toBeDisabled();
    await user.click(within(menu).getByRole("menuitem", { name: "复制地址" }));
    expect(writeText).toHaveBeenCalledWith("root@159.75.21.66:22");
    expect(toast.success).toHaveBeenCalledWith("已复制地址");

    await user.click(screen.getByRole("button", { name: "测试服务器 操作" }));
    menu = screen.getByRole("menu", { name: "测试服务器 连接操作" });
    await user.click(within(menu).getByRole("menuitem", { name: "打开连接" }));
    expect(await screen.findByTestId("embedded-terminal")).toHaveTextContent("测试服务器");
    expect(screen.getByText("1 已连接")).toBeInTheDocument();
    expect(screen.getByText("1 会话")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "测试服务器 操作" }));
    menu = screen.getByRole("menu", { name: "测试服务器 连接操作" });
    expect(within(menu).getByRole("menuitem", { name: "关闭连接" })).toBeEnabled();
    await user.click(within(menu).getByRole("menuitem", { name: "关闭连接" }));
    expect(toast.success).toHaveBeenCalledWith("已关闭 1 个会话");
    expect(screen.getByText("0 已连接")).toBeInTheDocument();
    expect(screen.queryByTestId("embedded-terminal")).not.toBeInTheDocument();
  });

  it("删除连接前确认并清理凭据，同时关闭该连接的会话", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: "测试服务器 操作" }));
    await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "打开连接" }));
    expect(await screen.findByTestId("embedded-terminal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "测试服务器 操作" }));
    await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "删除连接" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/将同时关闭该连接的 1 个会话/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "删除连接" }));

    await waitFor(() => expect(ops.forget).toHaveBeenCalledWith("cred-1"));
    await waitFor(() => expect(screen.getByText("连接列表 · 0")).toBeInTheDocument());
    expect(screen.getByText("0 已连接")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(profileKey) ?? "[]")).toEqual([]);
  });

  it("支持搜索清空与右键打开连接菜单", async () => {
    const user = userEvent.setup();
    renderPage();

    const search = screen.getByRole("textbox", { name: "搜索服务器连接" });
    await user.type(search, "不存在");
    expect(screen.getByText("没有匹配的连接")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(search).toHaveValue("");
    expect(screen.getByText("测试服务器")).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText("测试服务器").closest("button")!);
    expect(screen.getByRole("menu", { name: "测试服务器 连接操作" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("响应左侧服务器命令并直接打开终端会话", async () => {
    renderPage({ id: 1, serverId: "s1", action: "terminal" });
    expect(await screen.findByTestId("embedded-terminal")).toHaveTextContent("测试服务器");
    expect(screen.getByText("1 已连接")).toBeInTheDocument();
  });
});
