import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { DockerPage, type DockerView } from "./DockerPage";
import {
  dockerApi,
  type DockerContainer,
  type DockerContainerStats,
  type DockerDiskUsage,
  type DockerImage,
  type DockerInspect,
  type DockerLogChunk,
  type DockerNetwork,
  type DockerOverview,
  type DockerVolume,
  type WslDockerStatus,
} from "../components/docker/docker-api";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("../services/tauri", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("../components/docker/DockerTerminal", () => ({
  DockerTerminal: ({ containerId, containerName, running }: { containerId: string; containerName: string; running: boolean }) => (
    <div data-testid="docker-terminal">{containerName} · {containerId.slice(0, 12)} · {running ? "running" : "stopped"}</div>
  ),
}));
vi.mock("../components/docker/docker-api", () => ({
  dockerApi: {
    list: vi.fn(),
    action: vi.fn(),
    logs: vi.fn(),
    inspect: vi.fn(),
    stats: vi.fn(),
    startLogs: vi.fn(),
    readLogs: vi.fn(),
    stopLogs: vi.fn(),
    images: vi.fn(),
    removeImage: vi.fn(),
    pullImage: vi.fn(),
    cancelPull: vi.fn(),
    buildImage: vi.fn(),
    cancelBuild: vi.fn(),
    networks: vi.fn(),
    createNetwork: vi.fn(),
    removeNetwork: vi.fn(),
    volumes: vi.fn(),
    createVolume: vi.fn(),
    removeVolume: vi.fn(),
    overview: vi.fn(),
    diskUsage: vi.fn(),
    startEvents: vi.fn(),
    stopEvents: vi.fn(),
    listWslDistros: vi.fn(),
    wslStatus: vi.fn(),
    controlWsl: vi.fn(),
    preferences: vi.fn(),
    savePreferences: vi.fn(),
    openTerminal: vi.fn(),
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
  imageId: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  composeProject: "backend",
  composeService: "web",
  composeWorkingDir: "C:\\projects\\backend",
  composeConfigFiles: "C:\\projects\\backend\\docker-compose.yml",
  created: "2026-12-19T10:00:00Z",
  platform: "linux",
  command: "nginx -g daemon off;",
  status: "running",
  running: true,
  health: "healthy",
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
  environment: [
    { key: "NODE_ENV", value: "production", masked: false },
    { key: "SECRET_TOKEN", value: "••••••••", masked: true },
    { key: "DB_PASSWORD", value: "••••••••", masked: true },
  ],
};

const statsData: DockerContainerStats = {
  cpuPercent: 12.5,
  memoryUsage: 104_857_600,
  memoryLimit: 1_073_741_824,
  memoryPercent: 9.77,
  networkRx: 2048,
  networkTx: 1024,
  blockRead: 4096,
  blockWrite: 8192,
  pids: 7,
};

const imagesData: DockerImage[] = [
  {
    id: "sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7",
    repoTags: ["nginx:latest"],
    repoDigests: ["nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7"],
    size: 243_892_999,
    created: 1_797_646_637,
    containers: 1,
    dangling: false,
  },
  {
    id: "sha256:aaaa1a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7",
    repoTags: [],
    repoDigests: [],
    size: 1024,
    created: 1_797_600_000,
    containers: 0,
    dangling: true,
  },
];

const networksData: DockerNetwork[] = [
  {
    id: "bfc505b6d65aae2c2d5d2088433a5a4cb0eb1c14428fa8cf2a3aaa7e622eae6e",
    name: "bridge",
    driver: "bridge",
    scope: "local",
    internal: false,
    attachable: false,
    ipv6: false,
    subnet: "172.17.0.0/16",
    gateway: "172.17.0.1",
    created: "2026-12-19T12:26:11Z",
    containerCount: 1,
    containers: ["web"],
  },
  {
    id: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    name: "app_net",
    driver: "bridge",
    scope: "local",
    internal: true,
    attachable: true,
    ipv6: false,
    subnet: "172.30.0.0/16",
    gateway: "172.30.0.1",
    created: "2026-12-19T12:30:00Z",
    containerCount: 0,
    containers: [],
  },
];

const volumesData: DockerVolume[] = [
  {
    name: "pgdata",
    driver: "local",
    mountpoint: "/var/lib/docker/volumes/pgdata/_data",
    createdAt: "2026-12-19T10:00:00Z",
    scope: "local",
    size: 4096,
    refCount: 2,
    inUse: true,
  },
  {
    name: "build-cache",
    driver: "local",
    mountpoint: "/var/lib/docker/volumes/build-cache/_data",
    createdAt: "2026-12-19T10:05:00Z",
    scope: "local",
    size: 1024,
    refCount: 0,
    inUse: false,
  },
];

const overviewData: DockerOverview = {
  endpoint: "wsl://Ubuntu-22.04",
  source: "WSL 虚拟环境（Ubuntu-22.04）",
  transport: "WSL 虚拟环境",
  serverVersion: "29.1.3",
  apiVersion: "1.52",
  os: "Ubuntu 22.04.5 LTS",
  osType: "linux",
  architecture: "x86_64",
  kernelVersion: "6.18.58.1-microsoft-standard-WSL2",
  storageDriver: "overlayfs",
  dockerRootDir: "/var/lib/docker",
  name: "Ubuntu-22.04",
  cpus: 20,
  memoryTotal: 33_543_778_304,
  containersTotal: 2,
  containersRunning: 1,
  containersPaused: 0,
  containersStopped: 1,
  images: 2,
  volumes: 1,
  networks: 2,
};

const wslStatusData: WslDockerStatus = {
  wslAvailable: true,
  distro: "Ubuntu-22.04",
  running: true,
  serverVersion: "29.1.3",
  apiVersion: "1.52",
  endpoint: "wsl://Ubuntu-22.04",
  error: null,
};

const diskUsageData: DockerDiskUsage = {
  imagesSize: 243_894_023,
  containersSize: 12_288,
  volumesSize: 4096,
  buildCacheSize: 1024,
  totalSize: 243_911_431,
};

const logChunk = "2026-12-19T10:00:01Z line one started\n2026-12-19T10:00:02Z line two ok\n";

function mockLogStream(chunks: DockerLogChunk[] = [
  { text: logChunk, finished: false, truncated: false, error: null },
  { text: "", finished: true, truncated: false, error: null },
]) {
  const queue = [...chunks];
  vi.mocked(dockerApi.startLogs).mockResolvedValue("session-1");
  vi.mocked(dockerApi.readLogs).mockImplementation(async () => queue.shift() ?? { text: "", finished: true, truncated: false, error: null });
  vi.mocked(dockerApi.stopLogs).mockResolvedValue(undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dockerApi.list).mockResolvedValue(containers);
  vi.mocked(dockerApi.action).mockResolvedValue(undefined);
  vi.mocked(dockerApi.logs).mockResolvedValue("2026-12-19T10:00:01Z started\n");
  vi.mocked(dockerApi.inspect).mockResolvedValue(inspectData);
  vi.mocked(dockerApi.stats).mockResolvedValue(statsData);
  mockLogStream();
  vi.mocked(dockerApi.images).mockResolvedValue(imagesData);
  vi.mocked(dockerApi.removeImage).mockResolvedValue(undefined);
  vi.mocked(dockerApi.pullImage).mockResolvedValue("Status: Downloaded newer image");
  vi.mocked(dockerApi.cancelPull).mockResolvedValue(undefined);
  vi.mocked(dockerApi.buildImage).mockResolvedValue({ success: true, output: "#1 [internal] load build definition" });
  vi.mocked(dockerApi.cancelBuild).mockResolvedValue(undefined);
  vi.mocked(dockerApi.networks).mockResolvedValue(networksData);
  vi.mocked(dockerApi.createNetwork).mockResolvedValue("new-network-id");
  vi.mocked(dockerApi.removeNetwork).mockResolvedValue(undefined);
  vi.mocked(dockerApi.volumes).mockResolvedValue(volumesData);
  vi.mocked(dockerApi.createVolume).mockResolvedValue("newvol");
  vi.mocked(dockerApi.removeVolume).mockResolvedValue(undefined);
  vi.mocked(dockerApi.overview).mockResolvedValue(overviewData);
  vi.mocked(dockerApi.diskUsage).mockResolvedValue(diskUsageData);
  vi.mocked(dockerApi.startEvents).mockResolvedValue("events-session-1");
  vi.mocked(dockerApi.stopEvents).mockResolvedValue(undefined);
  vi.mocked(dockerApi.stopEvents).mockClear();
  vi.mocked(listen).mockImplementation(async () => () => undefined);
  vi.mocked(dockerApi.preferences).mockResolvedValue({ endpoint: null, mode: "wsl", wslDistro: null });
  vi.mocked(dockerApi.savePreferences).mockResolvedValue({ endpoint: "npipe:////./pipe/docker_engine", mode: "custom", wslDistro: null });
  vi.mocked(dockerApi.listWslDistros).mockResolvedValue(["Ubuntu-22.04"]);
  vi.mocked(dockerApi.wslStatus).mockResolvedValue(wslStatusData);
  vi.mocked(dockerApi.controlWsl).mockResolvedValue(wslStatusData);
  vi.mocked(dockerApi.openTerminal).mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

function renderPage(initialView: DockerView = "overview") {
  function Harness() {
    const [view, setView] = useState<DockerView>(initialView);
    return <DockerPage view={view} onViewChange={setView} />;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
}

describe("DockerPage 概览与导航", () => {
  it("展示引擎信息、统计卡片与磁盘占用，并支持切换到容器视图", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("引擎信息")).toBeInTheDocument();
    expect(screen.getByText("29.1.3")).toBeInTheDocument();
    expect(screen.getByText("1.52")).toBeInTheDocument();
    expect(screen.getByText("wsl://Ubuntu-22.04")).toBeInTheDocument();
    expect(screen.getByText(/20 核/)).toBeInTheDocument();
    expect(screen.getByText("运行中 / 共 2 · 已停止 1")).toBeInTheDocument();
    expect(await screen.findByText("合计 232.6 MB")).toBeInTheDocument();
    expect(screen.getByText("磁盘占用")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "容器" }));
    expect(await screen.findByText("web")).toBeInTheDocument();
    expect(dockerApi.list).toHaveBeenCalled();
  });

  it("连接虚拟 Docker 环境时以加载弹窗提示", async () => {
    let resolveOverview!: (value: DockerOverview) => void;
    vi.mocked(dockerApi.overview).mockImplementationOnce(
      () => new Promise<DockerOverview>((resolve) => { resolveOverview = resolve; }),
    );
    renderPage();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("正在连接虚拟 Docker 环境…")).toBeInTheDocument();
    expect(within(dialog).getByRole("status")).toHaveTextContent("正在自动启动或连接 WSL 虚拟 Docker 环境");
    expect(within(dialog).queryByRole("button", { name: "关闭" })).not.toBeInTheDocument();
    await act(async () => { resolveOverview(overviewData); });
    expect(await screen.findByText("引擎信息")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("展示 Docker 不可用错误并支持重试", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.overview).mockRejectedValueOnce(new Error("无法连接 Docker 环境"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("无法连接虚拟 Docker 环境");
    expect(screen.getByText("Docker 未连接")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("引擎信息")).toBeInTheDocument();
  });

  it("收到 Docker 事件后按类型刷新活动查询", async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation(async (name, handler) => {
      handlers.set(name, handler as (event: { payload: unknown }) => void);
      return () => undefined;
    });
    const { unmount } = renderPage("containers");
    expect(await screen.findByText("web")).toBeInTheDocument();
    expect(dockerApi.startEvents).toHaveBeenCalled();
    const initialListCalls = vi.mocked(dockerApi.list).mock.calls.length;
    const initialOverviewCalls = vi.mocked(dockerApi.overview).mock.calls.length;
    await act(async () => {
      handlers.get("docker-event")?.({ payload: { type: "container", action: "start" } });
      await new Promise((resolve) => window.setTimeout(resolve, 360));
    });
    await waitFor(() => expect(vi.mocked(dockerApi.list).mock.calls.length).toBeGreaterThan(initialListCalls));
    expect(vi.mocked(dockerApi.overview).mock.calls.length).toBeGreaterThan(initialOverviewCalls);
    expect(dockerApi.diskUsage).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(dockerApi.stopEvents).toHaveBeenCalled());
  });

  it("磁盘占用统计失败不影响概览并可单独重试", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.diskUsage).mockRejectedValueOnce(new Error("system df timeout"));
    renderPage();
    expect(await screen.findByText("引擎信息")).toBeInTheDocument();
    expect(await screen.findByText(/统计磁盘占用失败/)).toBeInTheDocument();
    expect(screen.getByText("29.1.3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("合计 232.6 MB")).toBeInTheDocument();
  });
});

describe("DockerPage 项目环境", () => {
  const composeContainers: DockerContainer[] = [
    {
      ...containers[0],
      id: "c1b2c3d4e5f6a1b2c3d4e5f6",
      names: "backend-web-1",
      image: "nginx:latest",
      imageId: "sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7",
      state: "running",
      status: "Up 2 hours",
      composeProject: "backend",
      composeService: "web",
      composeWorkingDir: "C:\\projects\\backend",
      composeConfigFiles: "C:\\projects\\backend\\docker-compose.yml",
    },
    {
      ...containers[1],
      id: "c2b2c3d4e5f6b1b2c3d4e5f6",
      names: "backend-db-1",
      image: "redis:7-alpine",
      imageId: "sha256:redis-image",
      state: "exited",
      status: "Exited (0) 5 minutes ago",
      composeProject: "backend",
      composeService: "db",
      composeWorkingDir: "C:\\projects\\backend",
      composeConfigFiles: "C:\\projects\\backend\\docker-compose.yml",
    },
  ];
  const composeImages: DockerImage[] = [
    ...imagesData,
    {
      id: "sha256:redis-image",
      repoTags: ["redis:7-alpine"],
      repoDigests: [],
      size: 50_000_000,
      created: 1_797_000_000,
      containers: 1,
      dangling: false,
    },
  ];
  const composeVolumes: DockerVolume[] = [
    ...volumesData,
    {
      name: "backend_db_data",
      driver: "local",
      mountpoint: "/var/lib/docker/volumes/backend_db_data/_data",
      createdAt: "2026-12-19T10:00:00Z",
      scope: "local",
      size: 2048,
      refCount: 1,
      inUse: true,
      composeProject: "backend",
    },
  ];
  const composeNetworks: DockerNetwork[] = [
    ...networksData,
    {
      id: "batch000000000000000000000000000000000000000000000000000000000000",
      name: "backend_default",
      driver: "bridge",
      scope: "local",
      internal: false,
      attachable: false,
      ipv6: false,
      subnet: "172.20.0.0/16",
      gateway: "172.20.0.1",
      created: "2026-12-19T10:00:00Z",
      containerCount: 2,
      containers: ["backend-web-1", "backend-db-1"],
      composeProject: "backend",
    },
  ];

  it("自动识别 Compose 项目并展示容器、镜像、数据卷与网络，支持批量操作和项目日志", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.list).mockResolvedValue(composeContainers);
    vi.mocked(dockerApi.images).mockResolvedValue(composeImages);
    vi.mocked(dockerApi.volumes).mockResolvedValue(composeVolumes);
    vi.mocked(dockerApi.networks).mockResolvedValue(composeNetworks);
    renderPage("projects");

    const project = await screen.findByRole("region", { name: "项目 backend" });
    expect(within(project).getByText("部分运行")).toBeInTheDocument();
    expect(within(project).getByText("1/2 个容器运行中 · 2 个服务")).toBeInTheDocument();
    expect(within(project).getByTitle("C:\\projects\\backend")).toBeInTheDocument();
    expect(within(project).getByTitle("C:\\projects\\backend\\docker-compose.yml")).toBeInTheDocument();
    expect(within(project).getByText("backend-web-1")).toBeInTheDocument();
    expect(within(project).getByText("backend-db-1")).toBeInTheDocument();
    expect(screen.getByText("Compose 项目").parentElement).toHaveTextContent("1");

    const resources = within(project).getByRole("group", { name: "backend 的项目资源" });
    expect(within(resources).getByText("nginx:latest")).toBeInTheDocument();
    expect(within(resources).getByText("redis:7-alpine")).toBeInTheDocument();
    expect(within(resources).getByText("backend_db_data")).toBeInTheDocument();
    expect(within(resources).getByText("backend_default")).toBeInTheDocument();

    await user.click(within(project).getByRole("button", { name: "启动 backend 的全部容器" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(composeContainers[1].id, "start"));
    expect(toast.success).toHaveBeenCalledWith("项目 backend 已启动 1 个容器");

    await user.click(within(project).getByRole("button", { name: "停止 backend 的全部容器" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledWith(composeContainers[0].id, "stop"));
    expect(toast.success).toHaveBeenCalledWith("项目 backend 已停止 1 个容器");

    await user.click(within(project).getByRole("button", { name: "停止 backend-web-1" }));
    await waitFor(() => expect(dockerApi.action).toHaveBeenCalledTimes(3));

    await user.click(within(project).getByRole("button", { name: "查看 backend-web-1 日志" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("项目日志 · backend")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("选择项目日志容器")).toHaveValue(composeContainers[0].id);
    expect(await within(dialog).findByText(/line one started/)).toBeInTheDocument();
    expect(dockerApi.startLogs).toHaveBeenCalledWith(composeContainers[0].id, 200);

    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "容器" }));
    expect(await screen.findByText("backend / web")).toBeInTheDocument();
  });

  it("项目卡片可直接打开容器详情，并在资源同步期间显示加载状态", async () => {
    const user = userEvent.setup();
    let resolveImages!: (value: DockerImage[]) => void;
    vi.mocked(dockerApi.list).mockResolvedValue(composeContainers);
    vi.mocked(dockerApi.images).mockImplementationOnce(
      () => new Promise<DockerImage[]>((resolve) => { resolveImages = resolve; }),
    );
    vi.mocked(dockerApi.volumes).mockResolvedValue(composeVolumes);
    vi.mocked(dockerApi.networks).mockResolvedValue(composeNetworks);
    renderPage("projects");

    const project = await screen.findByRole("region", { name: "项目 backend" });
    expect(within(project).getAllByText("正在同步…")).toHaveLength(3);
    await act(async () => { resolveImages(composeImages); });
    const resources = within(project).getByRole("group", { name: "backend 的项目资源" });
    expect(await within(resources).findByText("nginx:latest")).toBeInTheDocument();

    await user.click(within(project).getByRole("button", { name: "查看 backend-web-1 详情" }));
    expect(await screen.findByText("nginx -g daemon off;")).toBeInTheDocument();
    expect(screen.getByText("Compose 项目")).toBeInTheDocument();
    expect(screen.getByText("Compose 服务")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回容器" })).toBeInTheDocument();
  });

  it("没有 Compose 项目时展示提示与未分组容器，并支持搜索与折叠", async () => {
    const user = userEvent.setup();
    renderPage("projects");
    expect(await screen.findByText(/未检测到 Docker Compose 项目/)).toBeInTheDocument();
    const standalone = screen.getByRole("region", { name: "项目 未分组容器" });
    expect(within(standalone).getByText("web")).toBeInTheDocument();
    expect(within(standalone).getByText("redis-cache")).toBeInTheDocument();
    expect(screen.getByText("Compose 项目").parentElement).toHaveTextContent("0");

    await user.click(within(standalone).getByRole("button", { name: "折叠项目 未分组容器" }));
    expect(within(standalone).queryByText("web")).not.toBeInTheDocument();
    expect(within(standalone).getByRole("button", { name: "展开项目 未分组容器" })).toBeInTheDocument();

    await user.type(screen.getByLabelText("搜索项目"), "no-such-project");
    expect(screen.getByText("没有匹配的项目或容器，请调整搜索条件")).toBeInTheDocument();
  });
});

describe("DockerPage 容器管理", () => {
  it("展示容器列表、统计与筛选搜索", async () => {
    const user = userEvent.setup();
    renderPage("containers");

    expect(await screen.findByText("web")).toBeInTheDocument();
    expect(screen.getByText("redis-cache")).toBeInTheDocument();
    expect(screen.getByText("容器总数").parentElement).toHaveTextContent("2");
    expect(screen.getByText("镜像数量").parentElement).toHaveTextContent("2");
    expect(screen.getByText("0.0.0.0:8080->80/tcp")).toBeInTheDocument();
    const filterGroup = screen.getByRole("group", { name: "容器状态筛选" });
    expect(within(filterGroup).getByRole("button", { name: /全部/ })).toHaveTextContent("2");
    expect(within(filterGroup).getByRole("button", { name: /运行中/ })).toHaveTextContent("1");
    expect(within(filterGroup).getByRole("button", { name: /已停止/ })).toHaveTextContent("1");

    await user.click(within(filterGroup).getByRole("button", { name: /已停止/ }));
    expect(screen.getByText("redis-cache")).toBeInTheDocument();
    expect(screen.queryByText("web")).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole("button", { name: /全部/ }));
    await user.type(screen.getByLabelText("搜索容器"), "nginx");
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.queryByText("redis-cache")).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText("搜索容器"));
    await user.type(screen.getByLabelText("搜索容器"), "no-such-container");
    expect(screen.getByText(/没有匹配的容器/)).toBeInTheDocument();
  });

  it("支持启动、停止、重启与确认删除容器", async () => {
    const user = userEvent.setup();
    renderPage("containers");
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

  it("展示容器详情、脱敏环境变量、资源统计与终端入口", async () => {
    const user = userEvent.setup();
    renderPage("containers");
    await screen.findByText("web");

    await user.click(screen.getByRole("button", { name: "查看 web 详情" }));
    expect(await screen.findByText("nginx -g daemon off;")).toBeInTheDocument();
    expect(screen.getByText("Compose 项目")).toBeInTheDocument();
    expect(screen.getByText("backend")).toBeInTheDocument();
    expect(screen.getByText("0.0.0.0:8080 → 80/tcp")).toBeInTheDocument();
    expect(screen.getByText("443/tcp（未映射到宿主机）")).toBeInTheDocument();
    expect(screen.getByText(/bind \/data → \/usr\/share\/nginx\/html（只读）/)).toBeInTheDocument();
    expect(screen.getByText(/bridge · IP 172\.17\.0\.2 · 网关 172\.17\.0\.1/)).toBeInTheDocument();
    expect(screen.getByText("NODE_ENV")).toBeInTheDocument();
    expect(screen.getByText("production")).toBeInTheDocument();
    expect(screen.getAllByText("••••••••")).toHaveLength(2);
    expect(screen.getAllByText("已脱敏")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "监控" }));
    expect(await screen.findByText("CPU 使用率")).toBeInTheDocument();
    expect(screen.getByText("12.50%")).toBeInTheDocument();
    expect(screen.getByText("9.77%")).toBeInTheDocument();
    expect(screen.getByText("100.0 MB / 1.0 GB")).toBeInTheDocument();
    expect(screen.getByText(/进程数 7/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "终端" }));
    expect(await screen.findByTestId("docker-terminal")).toHaveTextContent("web");
    expect(screen.getByTestId("docker-terminal")).toHaveTextContent("running");

    await user.click(screen.getByRole("button", { name: "返回容器" }));
    expect(screen.getByText("redis-cache")).toBeInTheDocument();
  });

  it("支持实时日志、搜索、暂停恢复与复制日志", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.startLogs).mockResolvedValue("session-1");
    vi.mocked(dockerApi.stopLogs).mockResolvedValue(undefined);
    let firstChunk = true;
    vi.mocked(dockerApi.readLogs).mockImplementation(async () => {
      if (firstChunk) {
        firstChunk = false;
        return { text: logChunk, finished: false, truncated: false, error: null };
      }
      return { text: "", finished: false, truncated: false, error: null };
    });
    renderPage("containers");
    await screen.findByText("web");

    await user.click(screen.getByRole("button", { name: "查看 web 日志" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/line one started/)).toBeInTheDocument();
    expect(dockerApi.startLogs).toHaveBeenCalledWith(containers[0].id, 200);
    expect(within(dialog).getByText("实时读取中")).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("搜索日志"), "started");
    expect(within(dialog).getByText("仅显示匹配（1）")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: /仅显示匹配/ }));
    expect(within(dialog).getByText(/line one started/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/line two ok/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "暂停" }));
    expect(await within(dialog).findByText("日志已暂停")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "继续" }));
    expect(await within(dialog).findByText("实时读取中")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "复制日志" }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(logChunk));
    expect(within(dialog).getByRole("button", { name: "导出日志" })).toBeEnabled();

    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(dockerApi.stopLogs).toHaveBeenCalled());
  });

  it("切换日志行数会重新开始日志流", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.readLogs)
      .mockResolvedValueOnce({ text: logChunk, finished: false, truncated: false, error: null })
      .mockResolvedValue({ text: "", finished: false, truncated: false, error: null });
    renderPage("containers");
    await screen.findByText("web");
    await user.click(screen.getByRole("button", { name: "查看 web 日志" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/line one started/)).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText("日志行数"), "500");
    await waitFor(() => expect(dockerApi.startLogs).toHaveBeenCalledWith(containers[0].id, 500));
    expect(within(dialog).getByRole("button", { name: "导出日志" })).toBeInTheDocument();
  });

  it("容器列表读取失败时显示错误并支持重试", async () => {
    const user = userEvent.setup();
    vi.mocked(dockerApi.list).mockRejectedValueOnce(new Error("docker 操作失败：Cannot connect to the Docker daemon"));
    renderPage("containers");
    expect(await screen.findByRole("alert")).toHaveTextContent("无法读取 Docker 容器");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("web")).toBeInTheDocument();
  });
});

describe("DockerPage 镜像、网络与卷", () => {
  it("展示镜像并支持拉取、构建与删除镜像", async () => {
    const user = userEvent.setup();
    renderPage("images");
    expect(await screen.findByText("nginx:latest")).toBeInTheDocument();
    expect(screen.getByText("悬空")).toBeInTheDocument();
    expect(screen.getByText("镜像总数").parentElement).toHaveTextContent("2");

    await user.click(screen.getByRole("button", { name: "拉取镜像" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "镜像名称" }), "alpine:3");
    await user.click(within(dialog).getByRole("button", { name: "开始拉取" }));
    await waitFor(() => expect(dockerApi.pullImage).toHaveBeenCalledWith("alpine:3"));
    expect(await within(dialog).findByText("Status: Downloaded newer image")).toBeInTheDocument();
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "构建镜像" }));
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("构建上下文目录"), "/tmp/app");
    await user.type(within(dialog).getByLabelText("镜像标签"), "demo:1");
    await user.type(within(dialog).getByLabelText("构建参数"), "A=1{enter}B=2");
    await user.click(within(dialog).getByRole("button", { name: "开始构建" }));
    await waitFor(() => expect(dockerApi.buildImage).toHaveBeenCalledWith({
      context: "/tmp/app",
      dockerfile: undefined,
      tag: "demo:1",
      target: undefined,
      buildArgs: ["A=1", "B=2"],
      noCache: false,
    }));
    expect(await within(dialog).findByText("构建成功")).toBeInTheDocument();
    expect(within(dialog).getByText("#1 [internal] load build definition")).toBeInTheDocument();
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "删除镜像 nginx:latest" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(dockerApi.removeImage).toHaveBeenCalledWith("nginx:latest"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("镜像拉取与构建支持取消", async () => {
    const user = userEvent.setup();
    let rejectPull!: (reason?: unknown) => void;
    vi.mocked(dockerApi.pullImage).mockImplementation(() => new Promise((_, reject) => { rejectPull = reject; }));
    vi.mocked(dockerApi.cancelPull).mockImplementation(async () => { rejectPull(new Error("已取消拉取镜像")); });
    renderPage("images");
    await screen.findByText("nginx:latest");
    await user.click(screen.getByRole("button", { name: "拉取镜像" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "镜像名称" }), "alpine:3");
    await user.click(within(dialog).getByRole("button", { name: "开始拉取" }));
    await user.click(await within(dialog).findByRole("button", { name: "取消拉取" }));
    await waitFor(() => expect(dockerApi.cancelPull).toHaveBeenCalled());
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("已取消拉取镜像"));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    let rejectBuild!: (reason?: unknown) => void;
    vi.mocked(dockerApi.buildImage).mockImplementation(() => new Promise((_, reject) => { rejectBuild = reject; }));
    vi.mocked(dockerApi.cancelBuild).mockImplementation(async () => { rejectBuild(new Error("已取消构建镜像")); });
    await user.click(screen.getByRole("button", { name: "构建镜像" }));
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("构建上下文目录"), "/tmp/app");
    await user.click(within(dialog).getByRole("button", { name: "开始构建" }));
    expect(await within(dialog).findByText("正在构建…")).toBeInTheDocument();
    expect(within(dialog).getByText("正在等待构建输出…")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消构建" }));
    await waitFor(() => expect(dockerApi.cancelBuild).toHaveBeenCalled());
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("已取消构建镜像"));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "开始构建" })).toBeEnabled();
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("展示网络并支持新建与删除网络", async () => {
    const user = userEvent.setup();
    renderPage("networks");
    expect(await screen.findByText("app_net")).toBeInTheDocument();
    expect(screen.getByText("172.30.0.0/16")).toBeInTheDocument();
    expect(screen.getByText("1 个容器")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除网络 bridge" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "新建网络" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("网络名称"), "new_net");
    await user.type(within(dialog).getByLabelText("子网"), "172.31.0.0/16");
    await user.click(within(dialog).getByRole("checkbox", { name: /内部网络/ }));
    await user.click(within(dialog).getByRole("button", { name: "创建网络" }));
    await waitFor(() => expect(dockerApi.createNetwork).toHaveBeenCalledWith({
      name: "new_net",
      driver: "bridge",
      internal: true,
      subnet: "172.31.0.0/16",
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "删除网络 app_net" }));
    const confirm = await screen.findByRole("dialog");
    await user.click(within(confirm).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(dockerApi.removeNetwork).toHaveBeenCalledWith("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"));
  });

  it("展示卷并支持新建与删除卷", async () => {
    const user = userEvent.setup();
    renderPage("volumes");
    expect(await screen.findByText("pgdata")).toBeInTheDocument();
    expect(screen.getByText(/使用中 · 2/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除卷 pgdata" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "新建卷" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("卷名称"), "newvol");
    await user.click(within(dialog).getByRole("button", { name: "创建卷" }));
    await waitFor(() => expect(dockerApi.createVolume).toHaveBeenCalledWith("newvol", "local"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "删除卷 build-cache" }));
    const confirm = await screen.findByRole("dialog");
    await user.click(within(confirm).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(dockerApi.removeVolume).toHaveBeenCalledWith("build-cache"));
  });
});

describe("DockerPage 日志视图与连接设置", () => {
  it("日志视图可选择容器并显示实时日志", async () => {
    const user = userEvent.setup();
    renderPage("logs");
    const select = await screen.findByLabelText("选择日志容器");
    await waitFor(() => expect(within(select).getByRole("option", { name: /web/ })).toBeInTheDocument());
    expect(screen.getByText("选择上方容器后开始实时读取日志")).toBeInTheDocument();
    await user.selectOptions(select, containers[0].id);
    expect(await screen.findByText(/line one started/)).toBeInTheDocument();
    expect(dockerApi.startLogs).toHaveBeenCalledWith(containers[0].id, 200);
  });

  it("连接设置可切换自定义端点并保存", async () => {
    const user = userEvent.setup();
    renderPage("overview");
    await screen.findByText("引擎信息");
    await user.click(screen.getByRole("button", { name: "连接设置" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("当前连接")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("radio", { name: /自定义端点/ }));
    const endpoint = within(dialog).getByLabelText("Docker 端点");
    await user.type(endpoint, "npipe:////./pipe/docker_engine");
    await user.click(within(dialog).getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(dockerApi.savePreferences).toHaveBeenCalledWith({
      endpoint: "npipe:////./pipe/docker_engine",
      mode: "custom",
      wslDistro: null,
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(dockerApi.startEvents).toHaveBeenCalledTimes(2));
  });

  it("WSL 虚拟环境支持初始化启动、重启与两步停止", async () => {
    const user = userEvent.setup();
    let running = false;
    const currentStatus = () => running
      ? wslStatusData
      : { ...wslStatusData, running: false, serverVersion: null, apiVersion: null };
    vi.mocked(dockerApi.wslStatus).mockImplementation(async () => currentStatus());
    vi.mocked(dockerApi.controlWsl).mockImplementation(async (action) => {
      running = action !== "stop";
      return currentStatus();
    });
    renderPage("overview");
    await screen.findByText("引擎信息");
    await user.click(screen.getByRole("button", { name: "连接设置" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("虚拟 Docker 环境（WSL）")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("WSL 发行版")).toHaveValue("");
    expect(within(dialog).getByRole("option", { name: "Ubuntu-22.04" })).toBeInTheDocument();

    await user.click(await within(dialog).findByRole("button", { name: "初始化并启动" }));
    await waitFor(() => expect(dockerApi.controlWsl).toHaveBeenCalledWith("prepare"));
    await user.click(await within(dialog).findByRole("button", { name: "重启引擎" }));
    await waitFor(() => expect(dockerApi.controlWsl).toHaveBeenCalledWith("restart"));
    await user.click(within(dialog).getByRole("button", { name: "停止引擎" }));
    const confirm = within(dialog).getByRole("button", { name: "确认停止引擎" });
    await user.click(confirm);
    await waitFor(() => expect(dockerApi.controlWsl).toHaveBeenCalledWith("stop"));
  });
});
