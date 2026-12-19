import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export interface DockerContainer {
  id: string;
  names: string;
  image: string;
  status: string;
  ports: string;
  state?: string;
  createdAt?: string;
  runningFor?: string;
  command?: string;
  size?: string;
  networks?: string;
  mounts?: string;
  labels?: string;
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
  ipAddress: string;
  gateway: string;
}

export interface DockerInspect {
  id: string;
  name: string;
  image: string;
  created: string;
  platform: string;
  command: string;
  status: string;
  running: boolean;
  startedAt: string;
  finishedAt: string;
  exitCode: number;
  restartCount: number;
  restartPolicy: string;
  ports: DockerInspectPort[];
  mounts: DockerInspectMount[];
  networks: DockerInspectNetwork[];
}

export type DockerAction = "start" | "stop" | "restart" | "remove";

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error("Docker 容器管理需要在 YBox 桌面应用中运行。");
  return invoke<T>(name, args);
}

export const dockerApi = {
  list: () => command<DockerContainer[]>("list_docker_containers"),
  action: (containerId: string, action: DockerAction) =>
    command<void>("docker_container_action", { containerId, action }),
  logs: (containerId: string, tail?: number) =>
    command<string>("read_docker_logs", { containerId, tail: tail ?? null }),
  inspect: (containerId: string) =>
    command<DockerInspect>("inspect_docker_container", { containerId }),
};
