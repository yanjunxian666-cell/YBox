import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { DockerPage } from "./DockerPage";
import { dockerApi, type DockerContainer, type DockerInspect } from "../components/docker/docker-api";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("../services/tauri", () => ({ isTauri: () => true }));
vi.mock("../components/docker/docker-api", () => ({
  dockerApi: {
    list: vi.fn(),
    action: vi.fn(),
    logs: vi.fn(),
    inspect: vi.fn(),
  },
}));

const containers: DockerContainer[] = [
  {
    id: "a1b2c3d4e5f6a1b2c3d4e5f6",
    names: "web",
    image: "nginx:latest",
    status: "Up 2 hours",
    state: "running",
    ports: "0.0.0.0:8080->80/tcp",
    runningFor: "2 hours ago",
  },
  {
    id: "b1b2c3d4e5f6b1b2c3d4e5f6",
    names: "redis-cache",
    image: "redis:7-alpine",
    status: "Exited (0) 5 minutes ago",
    state: "exited",
    ports: "",
    runningFor: "3 hours ago",
  },
];

const inspectData: DockerInspect = {
  id: "a1b2c3d4e5f6a1b2c3d4e5f6",
  name: "web",
  image: "nginx:latest",
  created: "2026-12-19T10:00:00Z",
  platform: "linux",
  command: "nginx -g daemon off;",
  status: "running",
  running: true,
  startedAt: "2026-12-19T10:00:01Z",
  finishedAt: "0001-01-01T00:00:00Z",
  exitCode: 0,
  restartCount: 2,
  restartPolicy: "always",
  ports: [
    { containerPort: "80/tcp", hostIp: "0.0.0.0", hostPort: "8080" },
    { containerPort: "443/tcp", hostIp: null, hostPort: null },
  ],
  mounts: [{ type: "bind", source: "/data", destination: "/usr/share/nginx/html", readOnly: true }],
  networks: [{ name: "bridge", ipAddress: "172.17.0.2", gateway: "172.17.0.1" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dockerApi.list).mockResolvedValue(containers);
  vi.mocked(dockerApi.action).mockResolvedValue(undefined);
  vi.mocked(dockerApi.logs).mockResolvedValue("2026-12-19T10:00:01Z started\n");
  vi.mocked(dockerApi.inspect).mockResolvedValue(inspectData);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DockerPage />
    </QueryClientProvider>,
  );
}

describe("DockerPage", () => {
  it("展示容器列表、统计与筛选搜索", async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText("web")).toBeInTheDocument();
    expect(screen.getByText("redis-cache")).toBeInTheDocument();
    expect(screen.getByText("容器总数").parentElement).toHaveTextContent("2");
    expect(screen.getByText("镜像数量").parentElement).toHaveTextContent("2");
    const filterGroup = screen.getByRole("group", { name: "容器状态筛选" });
    expect(within(filterGroup).getByRole("button", { name: /全部/ })).toHaveTextContent("2");
    expect(within(filterGroup).getByRole("button", { name: /运行中/ })).toHaveTextContent("1");
    expect(within(filterGroup).getByRole("button", { name: /已停止/ })).toHaveTextContent("1");
    expect(screen.getByText("0.0.0.0:8080->80/tcp")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /已停止/ }));
    expect(screen.getByText("redis-cache")).toBeInTheDocument();
    expect(screen.queryByText("web")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /全部/ }));
    await user.type(screen.getByLabelText("搜索容器"), "nginx");
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.queryByText("redis-cache")).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText("搜索容器"));
    await user.type(screen.getByLabelText("搜索容器"), "no-such-container");
    expect(screen.getByText(/没有匹配的容器/)).toBeInTheDocument();
  });

  it("支持启动、停止、重启与确认删除容器", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("web");

    await user.click(screen.getByRole("button", { name: "停止 web" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(containers[0].id, "stop"));
    expect(toast.success).toHaveBeenCalledWith("web 已停止");

    await user.click(screen.getByRole("button", { name: "重启 web" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(containers[0].id, "restart"));

    await user.click(screen.getByRole("button", { name: "启动 redis-cache" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(containers[1].id, "start"));

    await user.click(screen.getByRole("button", { name: "删除 redis-cache" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/确定要删除容器/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(containers[1].id, "remove"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("支持查看容器日志、切换行数并复制日志", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("web");

    await user.click(screen.getByRole("button", { name: "查看 web 日志" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/started/)).toBeInTheDocument();
    expect(dockerApi.logs).toHaveBeenCalledWith(containers[0].id, 200);

    await user.selectOptions(within(dialog).getByLabelText("日志行数"), "500");
    await waitFor(() => expect(dockerApi.logs).toHaveBeenCalledWith(containers[0].id, 500));

    await user.click(within(dialog).getByRole("button", { name: "复制日志" }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("2026-12-19T10:00:01Z started\n"));
  });

  it("支持查看容器详情并隐藏敏感信息", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("web");

    await user.click(screen.getByRole("button", { name: "查看 web 详情" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("nginx -g daemon off;")).toBeInTheDocument();
    expect(within(dialog).getByText("0.0.0.0:8080 → 80/tcp")).toBeInTheDocument();
    expect(within(dialog).getByText("443/tcp（未映射到宿主机）")).toBeInTheDocument();
    expect(within(dialog).getByText(/bind \/data → \/usr\/share\/nginx\/html（只读）/)).toBeInTheDocument();
    expect(within(dialog).getByText(/bridge · IP 172\.17\.0\.2 · 网关 172\.17\.0\.1/)).toBeInTheDocument();
  });

  it("展示 Docker 不可用错误并支持重试", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.list).mockRejectedValueOnce(new Error("docker 操作失败：Cannot connect to the Docker daemon"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("无法读取 Docker 容器");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("web")).toBeInTheDocument();
  });
});
