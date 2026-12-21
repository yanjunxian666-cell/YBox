import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/services/tauri";

export interface DockerContainer {
  id: string;
  names: string;
  image: string;
  imageId?: string;
  status: string;
  ports: string;
  state?: string;
  createdAt?: string;
  runningFor?: string;
  command?: string;
  size?: string;
  networks?: string;
  mounts?: string;
  composeProject?: string | null;
  composeService?: string | null;
  composeWorkingDir?: string | null;
  composeConfigFiles?: string | null;
}

export interface DockerInspectPort {
  containerPort: string;
  hostIp: string | null;
  hostPort: string | null;
}

export interface DockerInspectMount {
  type: string;
  source: string;
  destination: string;
  readOnly: boolean;
}

export interface DockerInspectNetwork {
  name: string;
  networkId?: string;
  ipAddress: string;
  gateway: string;
}

export interface DockerEnvVar {
  key: string;
  value: string;
  masked: boolean;
}

export interface DockerInspect {
  id: string;
  name: string;
  image: string;
  imageId?: string;
  composeProject?: string | null;
  composeService?: string | null;
  composeWorkingDir?: string | null;
  composeConfigFiles?: string | null;
  created: string;
  platform: string;
  command: string;
  status: string;
  running: boolean;
  health?: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number;
  restartCount: number;
  restartPolicy: string;
  restartMaxRetries?: number;
  cpuShares?: number;
  cpuQuota?: number;
  cpuPeriod?: number;
  nanoCpus?: number;
  memoryLimit?: number;
  memorySwap?: number;
  pidsLimit?: number;
  ports: DockerInspectPort[];
  mounts: DockerInspectMount[];
  networks: DockerInspectNetwork[];
  environment?: DockerEnvVar[];
}

export type DockerView = "overview" | "projects" | "containers" | "images" | "networks" | "volumes" | "logs" | "events";

export type DockerAction = "start" | "stop" | "restart" | "remove" | "pause" | "unpause";

export interface DockerContainerStats {
  cpuPercent: number;
  memoryUsage: number;
  memoryLimit: number;
  memoryPercent: number;
  networkRx: number;
  networkTx: number;
  blockRead: number;
  blockWrite: number;
  pids: number;
}

export interface DockerLogChunk {
  text: string;
  finished: boolean;
  truncated: boolean;
  error: string | null;
}

export interface DockerImage {
  id: string;
  repoTags: string[];
  repoDigests: string[];
  size: number;
  created: number;
  containers: number;
  dangling: boolean;
}

export interface DockerImageHistory {
  id: string;
  created: number;
  size: number;
  comment: string;
  createdBy: string;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  attachable: boolean;
  ipv6: boolean;
  subnet: string;
  gateway: string;
  created: string;
  containerCount: number;
  containers: string[];
  composeProject?: string | null;
}

export interface DockerNetworkIpamConfig {
  subnet: string;
  gateway: string;
}

export interface DockerNetworkContainer {
  id: string;
  name: string;
  endpointId: string;
  macAddress: string;
  ipv4Address: string;
  ipv6Address: string;
}

export interface DockerNetworkDetail {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  attachable: boolean;
  ipv6: boolean;
  created: string;
  ipam: DockerNetworkIpamConfig[];
  labels: [string, string][];
  options: [string, string][];
  containers: DockerNetworkContainer[];
  composeProject?: string | null;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
  createdAt: string;
  scope: string;
  size?: number | null;
  refCount?: number | null;
  inUse: boolean;
  composeProject?: string | null;
}

export interface DockerVolumeDetail {
  name: string;
  driver: string;
  mountpoint: string;
  createdAt: string;
  scope: string;
  labels: [string, string][];
  options: [string, string][];
  usageData?: { size?: number | null; refCount?: number | null } | null;
  composeProject?: string | null;
}

export interface DockerDiskUsage {
  imagesSize: number;
  containersSize: number;
  volumesSize: number;
  buildCacheSize: number;
  totalSize: number;
}

export interface DockerOverview {
  endpoint: string;
  source: string;
  transport: string;
  serverVersion: string;
  apiVersion: string;
  os: string;
  osType: string;
  architecture: string;
  kernelVersion: string;
  storageDriver: string;
  dockerRootDir: string;
  name: string;
  cpus: number;
  memoryTotal: number;
  containersTotal: number;
  containersRunning: number;
  containersPaused: number;
  containersStopped: number;
  images: number;
  volumes: number;
  networks: number;
}

export type DockerConnectionMode = "wsl" | "auto" | "custom";

export interface DockerPreferences {
  endpoint: string | null;
  mode?: DockerConnectionMode | null;
  wslDistro?: string | null;
}

export interface WslDockerStatus {
  wslAvailable: boolean;
  distro: string | null;
  running: boolean;
  serverVersion: string | null;
  apiVersion: string | null;
  endpoint: string | null;
  error: string | null;
}

export type WslDockerAction = "prepare" | "start" | "stop" | "restart";

export interface DockerNetworkRequest {
  name: string;
  driver?: string;
  internal?: boolean;
  subnet?: string;
}

export interface DockerBuildRequest {
  context: string;
  dockerfile?: string;
  tag?: string;
  buildArgs?: string[];
  noCache?: boolean;
  target?: string;
}

export interface DockerBuildResult {
  success: boolean;
  output: string;
}

export type DockerComposeAction = "up" | "down" | "logs" | "ps";

export interface DockerContainerRequest {
  image: string;
  name?: string | null;
  command?: string[];
  ports?: string[];
  environment?: string[];
  volumes?: string[];
  restart?: string | null;
  composeProject?: string | null;
  composeService?: string | null;
  autoRemove?: boolean;
  nanoCpus?: number | null;
  cpuShares?: number | null;
  memory?: number | null;
  memorySwap?: number | null;
  pidsLimit?: number | null;
}

export interface DockerUpdateRequest {
  nanoCpus?: number;
  cpuShares?: number;
  memory?: number;
  memorySwap?: number;
  pidsLimit?: number;
}

export interface DockerComposeRequest {
  project: string;
  workingDir?: string | null;
  file?: string | null;
}

export interface DockerComposeResult {
  success: boolean;
  output: string;
}

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error("Docker 容器管理需要在 YBox 桌面应用中运行。");
  return invoke<T>(name, args);
}

export const dockerApi = {
  list: () => command<DockerContainer[]>("list_docker_containers"),
  action: (containerId: string, action: DockerAction) =>
    command<void>("docker_container_action", { containerId, action }),
  rename: (containerId: string, name: string) =>
    command<void>("rename_docker_container", { containerId, name }),
  update: (containerId: string, request: DockerUpdateRequest) =>
    command<void>("update_docker_container", { containerId, request }),
  create: (request: DockerContainerRequest) =>
    command<string>("create_docker_container", { request }),
  prune: (
    containers: boolean,
    images: boolean,
    options?: { volumes?: boolean; networks?: boolean; buildCache?: boolean },
  ) =>
    command<string>("prune_docker_resources", {
      containers,
      images,
      volumes: options?.volumes ?? false,
      networks: options?.networks ?? false,
      buildCache: options?.buildCache ?? false,
    }),
  imageHistory: (image: string) =>
    command<DockerImageHistory[]>("get_docker_image_history", { image }),
  logs: (containerId: string, tail?: number) =>
    command<string>("read_docker_logs", { containerId, tail: tail ?? null }),
  inspect: (containerId: string) =>
    command<DockerInspect>("inspect_docker_container", { containerId }),
  stats: (containerId: string) =>
    command<DockerContainerStats>("docker_container_stats", { containerId }),
  startLogs: (containerId: string, tail?: number) =>
    command<string>("start_docker_logs_stream", { containerId, tail: tail ?? null }),
  readLogs: (sessionId: string) =>
    command<DockerLogChunk>("read_docker_logs_stream", { sessionId }),
  stopLogs: (sessionId: string) =>
    command<void>("stop_docker_logs_stream", { sessionId }),
  images: () => command<DockerImage[]>("list_docker_images"),
  removeImage: (image: string) => command<void>("remove_docker_image", { image }),
  tagImage: (image: string, repo: string, tag?: string) =>
    command<void>("tag_docker_image", { image, repo, tag: tag ?? null }),
  untagImage: (image: string) => command<void>("untag_docker_image", { image }),
  pullImage: (reference: string) => command<string>("pull_docker_image", { reference }),
  cancelPull: () => command<void>("cancel_docker_pull_image"),
  buildImage: (request: DockerBuildRequest) =>
    command<DockerBuildResult>("build_docker_image", { request }),
  cancelBuild: () => command<void>("cancel_docker_build_image"),
  compose: (request: DockerComposeRequest, action: DockerComposeAction) =>
    command<DockerComposeResult>("run_docker_compose", { request, action }),
  networks: () => command<DockerNetwork[]>("list_docker_networks"),
  network: (networkId: string) =>
    command<DockerNetworkDetail>("inspect_docker_network", { networkId }),
  createNetwork: (request: DockerNetworkRequest) =>
    command<string>("create_docker_network", { request }),
  removeNetwork: (networkId: string) =>
    command<void>("remove_docker_network", { networkId }),
  connectNetwork: (networkId: string, containerId: string) =>
    command<void>("connect_docker_network", { networkId, containerId }),
  disconnectNetwork: (networkId: string, containerId: string, force?: boolean) =>
    command<void>("disconnect_docker_network", { networkId, containerId, force: force ?? false }),
  volumes: () => command<DockerVolume[]>("list_docker_volumes"),
  volume: (name: string) => command<DockerVolumeDetail>("inspect_docker_volume", { name }),
  createVolume: (name: string, driver?: string) =>
    command<string>("create_docker_volume", { name, driver: driver ?? null }),
  removeVolume: (name: string) => command<void>("remove_docker_volume", { name }),
  overview: () => command<DockerOverview>("get_docker_overview"),
  diskUsage: () => command<DockerDiskUsage>("get_docker_disk_usage"),
  startEvents: () => command<string>("start_docker_events"),
  stopEvents: (sessionId?: string | null) =>
    command<void>("stop_docker_events", { sessionId: sessionId ?? null }),
  listWslDistros: () => command<string[]>("list_wsl_distros"),
  wslStatus: () => command<WslDockerStatus>("get_wsl_docker_status"),
  controlWsl: (action: WslDockerAction) =>
    command<WslDockerStatus>("control_wsl_docker", { action }),
  preferences: () => command<DockerPreferences>("get_docker_preferences"),
  savePreferences: (preferences: DockerPreferences) =>
    command<DockerPreferences>("save_docker_preferences", { preferences }),
  openTerminal: (id: string, containerId: string, shell: string, cols: number, rows: number) =>
    command<void>("docker_terminal_open", { id, containerId, shell, cols, rows }),
  retryConnection: () => command<void>("retry_docker_connection"),
};

export function dockerPoll(visible: boolean, intervalMs = 10_000) {
  return (query: { state: { status: string } }) =>
    visible && query.state.status !== "error" ? intervalMs : false;
}
