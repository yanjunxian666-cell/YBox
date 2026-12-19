import type { Profile, Protocol, Secrets } from "./profiles";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export interface SshEndpoint {
  protocol?: Protocol;
  sftp?: boolean;
  pure?: boolean;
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

export const terminal = {
  open: (id: string, endpoint: Profile, mode: RemoteMode, cols: number, rows: number, record: boolean) =>
    command<void>("terminal_open", { id, endpoint, mode, cols, rows, record }),
  read: (id: string) => command<ArrayBuffer>("terminal_read", { id }),
  input: (id: string, text: string) => command<void>("terminal_input", { id, text }),
  resize: (id: string, cols: number, rows: number) => command<void>("terminal_resize", { id, cols, rows }),
  close: (id: string) => command<void>("terminal_close", { id }),
  logs: () => command<void>("terminal_logs"),
};

export const ops = {
  prepare: (endpoint: Profile, secrets: Secrets, test: boolean) =>
    command<string>("prepare_server", { endpoint, secrets, test }),
  forget: (credential: string) => command<void>("forget_server_secret", { credential }),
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
