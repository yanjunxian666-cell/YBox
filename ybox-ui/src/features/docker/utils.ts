import { toast } from "sonner";
import type { DockerContainer } from "./docker-api";

export const stateLabels: Record<string, string> = {
  running: "运行中",
  exited: "已停止",
  created: "已创建",
  paused: "已暂停",
  restarting: "重启中",
  removing: "删除中",
  dead: "异常",
};

export const activeStates = new Set(["running", "restarting", "paused"]);

/** Containers that are running or restarting; paused containers are not counted as running. */
export const runningStates = new Set(["running", "restarting"]);

export const pausedStates = new Set(["paused"]);

export function containerState(container: DockerContainer) {
  const state = (container.state ?? "").trim().toLowerCase();
  if (state) return state;
  const status = (container.status ?? "").trim().toLowerCase();
  if (status.startsWith("up")) return "running";
  return status.split(/[\s(]/)[0] || "unknown";
}

export function containerName(container: Pick<DockerContainer, "names" | "id">) {
  const first = (container.names ?? "").split(",")[0]?.trim();
  return first?.replace(/^\//, "") || container.id.slice(0, 12);
}

export function stateTone(state: string) {
  if (state === "running") return "bg-success-soft text-success";
  if (state === "restarting" || state === "paused") return "bg-warning-soft text-warning";
  if (state === "dead" || state === "removing") return "bg-danger-soft text-danger";
  return "bg-muted text-muted-foreground";
}

export function formatTime(value?: string | null) {
  if (!value || value.startsWith("0001-")) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

export function formatUnixTime(seconds?: number | null) {
  if (seconds === undefined || seconds === null) return "—";
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

export function shortId(id: string, length = 12) {
  const value = id.replace(/^sha256:/, "");
  return value.slice(0, length);
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function copyText(value: string, message: string) {
  void navigator.clipboard.writeText(value).then(
    () => toast.success(message),
    () => toast.error("无法访问剪贴板"),
  );
}

export function validContainerId(value: string) {
  return /^[a-fA-F0-9]{12,64}$/.test(value);
}
