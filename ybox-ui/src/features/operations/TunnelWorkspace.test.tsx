import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { TunnelWorkspace } from "./OperationPanes";
import { ops, type SshEndpoint, type Tunnel } from "./operations-api";

vi.mock("@/services/tauri", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("./operations-api", () => ({
  ops: { tunnels: vi.fn(), startTunnel: vi.fn(), stopTunnel: vi.fn() },
}));

const server: SshEndpoint = { id: "s1", name: "生产服务器", host: "159.75.21.66", port: 22, username: "root" };
const tunnel: Tunnel = { localPort: 9999, sshHost: "159.75.21.66", targetHost: "127.0.0.1", targetPort: 80 };

function renderWorkspace(servers: SshEndpoint[] = [server], visible = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <TunnelWorkspace servers={servers} selectedId="" visible={visible} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ops.tunnels).mockResolvedValue([]);
  vi.mocked(ops.startTunnel).mockResolvedValue(tunnel);
  vi.mocked(ops.stopTunnel).mockResolvedValue(undefined);
});

describe("TunnelWorkspace", () => {
  it("校验输入并通过常用目标端口启动转发", async () => {
    const user = userEvent.setup();
    const started: Tunnel = { localPort: 9999, sshHost: "159.75.21.66", targetHost: "127.0.0.1", targetPort: 3306 };
    vi.mocked(ops.tunnels).mockResolvedValueOnce([]).mockResolvedValue([started]);
    vi.mocked(ops.startTunnel).mockResolvedValue(started);
    renderWorkspace();
    expect(await screen.findByText(/暂无运行中的转发/)).toBeInTheDocument();

    const localPortInput = screen.getByRole("textbox", { name: "本地端口" });
    await user.clear(localPortInput);
    await user.type(localPortInput, "9999");
    await user.click(screen.getByRole("button", { name: "MySQL 3306" }));
    expect(screen.getByRole("textbox", { name: "目标端口" })).toHaveValue("3306");
    expect(screen.getByText(/流量将经 生产服务器 转发至/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "启动转发" }));
    await waitFor(() => expect(ops.startTunnel).toHaveBeenCalledWith(server, 9999, "127.0.0.1", 3306));
    expect(toast.success).toHaveBeenCalledWith("SSH 本地转发已启动", {
      description: "127.0.0.1:9999 → 127.0.0.1:3306",
    });
    expect(await screen.findByText("127.0.0.1:9999 → 127.0.0.1:3306")).toBeInTheDocument();
    expect(screen.getByText(/本地端口 9999 已有运行中的转发/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动转发" })).toBeDisabled();
  });

  it("无效端口、主机或未选择服务器时禁用启动并提示原因", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    expect(await screen.findByText(/暂无运行中的转发/)).toBeInTheDocument();

    const localPortInput = screen.getByRole("textbox", { name: "本地端口" });
    await user.clear(localPortInput);
    expect(screen.getByText("本地端口需为 1–65535 的整数")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动转发" })).toBeDisabled();

    await user.type(localPortInput, "70000");
    expect(screen.getByText("本地端口需为 1–65535 的整数")).toBeInTheDocument();
    await user.clear(localPortInput);
    await user.type(localPortInput, "8080");

    const hostInput = screen.getByRole("textbox", { name: "目标主机" });
    await user.clear(hostInput);
    await user.type(hostInput, "root@159.75.21.66");
    expect(screen.getByText(/目标主机需为有效的主机名或 IP 地址/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动转发" })).toBeDisabled();
  });

  it("没有 SSH 服务器时不能启动转发", async () => {
    renderWorkspace([]);
    expect(await screen.findByText(/暂无运行中的转发/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动转发" })).toBeDisabled();
  });

  it("展示运行中的转发并支持复制本地地址和停止", async () => {
    const user = userEvent.setup();
    vi.mocked(ops.tunnels).mockResolvedValueOnce([tunnel]).mockResolvedValue([]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderWorkspace();

    expect(await screen.findByText("127.0.0.1:9999 → 127.0.0.1:80")).toBeInTheDocument();
    expect(screen.getByText("SSH 服务器：生产服务器 · 159.75.21.66")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "复制本地地址 127.0.0.1:9999" }));
    expect(writeText).toHaveBeenCalledWith("127.0.0.1:9999");
    expect(toast.success).toHaveBeenCalledWith("已复制本地地址 127.0.0.1:9999");

    await user.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() => expect(ops.stopTunnel).toHaveBeenCalledWith(9999));
    await waitFor(() => expect(screen.queryByText("127.0.0.1:9999 → 127.0.0.1:80")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("已停止本地转发 127.0.0.1:9999");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("转发在后台断开时提示用户", async () => {
    const user = userEvent.setup();
    vi.mocked(ops.tunnels).mockResolvedValueOnce([tunnel]).mockResolvedValueOnce([]);
    renderWorkspace();

    expect(await screen.findByText("127.0.0.1:9999 → 127.0.0.1:80")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith("本地转发 127.0.0.1:9999 已断开", {
        description: "159.75.21.66 → 127.0.0.1:80",
      }),
    );
  });

  it("运维页不可见时暂停隧道轮询", async () => {
    renderWorkspace([server], false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ops.tunnels).not.toHaveBeenCalled();
  });
});
