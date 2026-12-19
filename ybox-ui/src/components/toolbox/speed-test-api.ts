import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export type SpeedTestNode = "domestic" | "overseas";

export interface LatencyResult {
  latencyMs: number;
  jitterMs: number;
  samples: number;
}

export interface TransferResult {
  elapsedMs: number;
  mbps: number;
  bytes: number;
}

export type SpeedProgress = { runId: string } & (
  | { stage: "latency"; latencyMs: number; samples: number }
  | ({ stage: "download" | "upload" } & TransferResult)
);

export interface IpInfo {
  ip: string;
  family: "IPv4" | "IPv6";
  country: string | null;
  region: string | null;
  city: string | null;
  isp: string | null;
  timezone: string | null;
  source: string;
}

function desktopInvoke<T>(command: string, args?: Record<string, unknown>) {
  if (!isTauri()) return Promise.reject(new Error("网络测速需要在 YBox 桌面应用中运行。"));
  return invoke<T>(command, args);
}

export const speedTestApi = {
  latency: (node: SpeedTestNode, runId: string) => desktopInvoke<LatencyResult>("wifi_speed_latency", { node, runId }),
  download: (node: SpeedTestNode, runId: string, lite: boolean) => desktopInvoke<TransferResult>("wifi_speed_download", { node, runId, lite }),
  upload: (node: SpeedTestNode, runId: string, lite: boolean) => desktopInvoke<TransferResult>("wifi_speed_upload", { node, runId, lite }),
  cancel: (runId: string) => desktopInvoke<void>("wifi_speed_cancel", { runId }),
  ipInfo: () => desktopInvoke<IpInfo>("lookup_ip_info"),
  openMap: (query: string) => desktopInvoke<void>("open_ip_map", { query }),
};
