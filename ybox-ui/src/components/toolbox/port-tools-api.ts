import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export interface ListeningPort {
  port: number;
  process_name: string;
  pid: number;
  local_address: string;
  state: string;
  protocol: string;
}

function desktopInvoke<T>(command: string, args?: Record<string, unknown>) {
  if (!isTauri()) return Promise.reject(new Error("清除端口需要在 YBox 桌面应用中运行。"));
  return invoke<T>(command, args);
}

export const portToolsApi = {
  list: () => desktopInvoke<ListeningPort[]>("list_listening_ports"),
  kill: (pid: number) => desktopInvoke<void>("kill_port_process", { pid }),
};
