import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export interface SshEndpoint {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
}

export interface DockerContainer {
  id: string;
  names: string;
  image: string;
  status: string;
  ports: string;
}

export interface WebsiteResult {
  statusCode: number;
  durationMs: number;
}

export interface CertificateResult {
  subject: string;
  issuer: string;
  startsAt: string;
  expiresAt: string;
}

export interface Tunnel {
  localPort: number;
  sshHost: string;
  targetHost: string;
  targetPort: number;
}

export type RemoteMode = "terminal" | "files";

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error("此操作需要在 YBox 桌面应用中运行。");
  return invoke<T>(name, args);
}

export const ops = {
  openSession: (endpoint: SshEndpoint, mode: RemoteMode, remoteDirectory?: string) =>
    command<void>("open_remote_session", { endpoint, mode, remoteDirectory }),
  uploadFile: (endpoint: SshEndpoint, remoteDirectory: string, localPath: string) =>
    command<void>("upload_site_file", { endpoint, remoteDirectory, localPath }),
  containers: () => command<DockerContainer[]>("list_docker_containers"),
  logs: (containerId: string) => command<string>("read_docker_logs", { containerId }),
  website: (url: string, allowPrivate = false) => command<WebsiteResult>("check_website", { url, allowPrivate }),
  certificate: (url: string) => command<CertificateResult>("inspect_certificate", { url }),
  tunnels: () => command<Tunnel[]>("list_ssh_tunnels"),
  startTunnel: (endpoint: SshEndpoint, localPort: number, targetHost: string, targetPort: number) =>
    command<Tunnel>("start_ssh_tunnel", { endpoint, localPort, targetHost, targetPort }),
  stopTunnel: (localPort: number) => command<void>("stop_ssh_tunnel", { localPort }),
};

export function readSavedList<T>(key: string): T[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data)) return data;
  } catch {
    // The next save can replace an unusable preference.
  }
  return [];
}
