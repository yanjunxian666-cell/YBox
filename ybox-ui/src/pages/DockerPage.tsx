import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  Copy,
  FileText,
  Info,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { cn } from "../lib/utils";
import { isTauri } from "../services/tauri";
import {
  dockerApi,
  type DockerAction,
  type DockerContainer,
  type DockerInspect,
} from "../components/docker/docker-api";

const stateLabels: Record<string, string> = {
  running: "运行中",
  exited: "已停止",
  created: "已创建",
  paused: "已暂停",
  restarting: "重启中",
  removing: "删除中",
  dead: "异常",
};

const actionLabels: Record<DockerAction, string> = {
  start: "已启动",
  stop: "已停止",
  restart: "已重启",
  remove: "已删除",
};

const activeStates = new Set(["running", "restarting", "paused"]);

function containerState(container: DockerContainer) {
  const state = (container.state ?? "").trim().toLowerCase();
  if (state) return state;
  const status = (container.status ?? "").trim().toLowerCase();
  if (status.startsWith("up")) return "running";
  return status.split(/[\s(]/)[0] || "unknown";
}

function containerName(container: DockerContainer) {
  const first = (container.names ?? "").split(",")[0]?.trim();
  return first?.replace(/^\//, "") || container.id.slice(0, 12);
}

function stateTone(state: string) {
  if (state === "running") return "bg-success-soft text-success";
  if (state === "restarting" || state === "paused") return "bg-warning-soft text-warning";
  if (state === "dead" || state === "removing") return "bg-danger-soft text-danger";
  return "bg-muted text-muted-foreground";
}

function formatTime(value?: string | null) {
  if (!value || value.startsWith("0001-")) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function copyText(value: string, message: string) {
  void navigator.clipboard.writeText(value).then(
    () => toast.success(message),
    () => toast.error("无法访问剪贴板"),
  );
}

function InspectDetails({ inspect }: { inspect: DockerInspect }) {
  const rows: Array<[string, string]> = [
    ["容器 ID", inspect.id || "—"],
    ["名称", inspect.name || "—"],
    ["镜像", inspect.image || "—"],
    ["状态", `${stateLabels[inspect.status] ?? inspect.status}${inspect.running ? "（运行中）" : ""}`],
    ["平台", inspect.platform || "—"],
    ["命令", inspect.command || "—"],
    ["启动时间", formatTime(inspect.startedAt)],
    ["结束时间", formatTime(inspect.finishedAt)],
    ["退出码", String(inspect.exitCode)],
    ["重启次数", String(inspect.restartCount)],
    ["重启策略", inspect.restartPolicy || "—"],
  ];
  return (
    <div className="space-y-4 text-xs">
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">基本信息</h3>
        <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 @min-[640px]:grid-cols-[auto_minmax(0,1fr)]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-all font-mono">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">端口映射</h3>
        {inspect.ports.length ? (
          <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono">
            {inspect.ports.map((port, index) => (
              <p key={`${port.containerPort}-${port.hostIp ?? ""}-${port.hostPort ?? ""}-${index}`} className="break-all">
                {port.hostPort ? `${port.hostIp || "0.0.0.0"}:${port.hostPort} → ${port.containerPort}` : `${port.containerPort}（未映射到宿主机）`}
              </p>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无端口映射</p>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">挂载</h3>
        {inspect.mounts.length ? (
          <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono">
            {inspect.mounts.map((mount, index) => (
              <p key={`${mount.source}-${mount.destination}-${index}`} className="break-all">
                {mount.type || "mount"} {mount.source || "—"} → {mount.destination || "—"}
                {mount.readOnly ? "（只读）" : ""}
              </p>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无挂载</p>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">网络</h3>
        {inspect.networks.length ? (
          <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono">
            {inspect.networks.map((network) => (
              <p key={network.name} className="break-all">
                {network.name} · IP {network.ipAddress || "—"} · 网关 {network.gateway || "—"}
              </p>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无网络信息</p>
        )}
      </section>
    </div>
  );
}

export function DockerPage({ visible = true }: { visible?: boolean } = {}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "running" | "stopped">("all");
  const [keyword, setKeyword] = useState("");
  const [logsFor, setLogsFor] = useState<DockerContainer | null>(null);
  const [logTail, setLogTail] = useState(200);
  const [inspectFor, setInspectFor] = useState<DockerContainer | null>(null);
  const [removeFor, setRemoveFor] = useState<DockerContainer | null>(null);

  const containers = useQuery({
    queryKey: ["docker", "containers"],
    queryFn: dockerApi.list,
    retry: false,
    enabled: native,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });

  const action = useMutation({
    mutationFn: ({ container, action: next }: { container: DockerContainer; action: DockerAction }) =>
      dockerApi.action(container.id, next),
    onSuccess: (_data, variables) => {
      toast.success(`${containerName(variables.container)} ${actionLabels[variables.action]}`);
      void queryClient.invalidateQueries({ queryKey: ["docker", "containers"] });
    },
    onError: (error) => toast.error("容器操作失败", { description: errorText(error) }),
  });

  const logs = useQuery({
    queryKey: ["docker", "logs", logsFor?.id, logTail],
    queryFn: () => dockerApi.logs(logsFor!.id, logTail),
    retry: false,
    enabled: Boolean(logsFor) && native,
  });

  const inspect = useQuery({
    queryKey: ["docker", "inspect", inspectFor?.id],
    queryFn: () => dockerApi.inspect(inspectFor!.id),
    retry: false,
    enabled: Boolean(inspectFor) && native,
  });

  const list = containers.data ?? [];
  const stats = useMemo(() => {
    const running = list.filter((item) => activeStates.has(containerState(item))).length;
    const images = new Set(list.map((item) => item.image).filter(Boolean)).size;
    return { total: list.length, running, stopped: list.length - running, images };
  }, [list]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return list.filter((item) => {
      const state = containerState(item);
      const active = activeStates.has(state);
      if (filter === "running" && !active) return false;
      if (filter === "stopped" && active) return false;
      if (!query) return true;
      return [item.names, item.image, item.ports, item.status, item.id, item.state ?? ""]
        .some((value) => (value ?? "").toLowerCase().includes(query));
    });
  }, [list, filter, keyword]);

  async function confirmRemove() {
    if (!removeFor) return;
    try {
      await action.mutateAsync({ container: removeFor, action: "remove" });
      setRemoveFor(null);
    } catch {
      // 错误提示由 mutation onError 处理
    }
  }

  function runAction(container: DockerContainer, next: DockerAction) {
    action.mutate({ container, action: next });
  }

  const filterItems = [
    { id: "all" as const, label: "全部", count: stats.total },
    { id: "running" as const, label: "运行中", count: stats.running },
    { id: "stopped" as const, label: "已停止", count: stats.stopped },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-2.5">
        <h1 className="flex items-center gap-2 text-sm font-semibold">
          <Boxes className="size-4 text-muted-foreground" />Docker容器管理
        </h1>
        <span className="text-[11px] text-muted-foreground">使用系统 Docker CLI 管理本机容器</span>
        <div className="ml-auto flex items-center gap-2">
          {containers.dataUpdatedAt > 0 && (
            <span className="text-[11px] text-muted-foreground">
              最近更新 {new Date(containers.dataUpdatedAt).toLocaleTimeString("zh-CN", { hour12: false })}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={!native || containers.isFetching}
            onClick={() => void containers.refetch()}
          >
            <RefreshCw className={cn("size-3.5", containers.isFetching && "animate-spin")} />刷新
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-4">
          {!native && (
            <p className="rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs text-muted-foreground">
              Docker 容器管理需要在 YBox 桌面应用中运行。
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 @min-[760px]:grid-cols-4">
            {[
              { label: "容器总数", value: stats.total },
              { label: "运行中", value: stats.running },
              { label: "已停止", value: stats.stopped },
              { label: "镜像数量", value: stats.images },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-border bg-panel px-4 py-3">
                <p className="text-[11px] text-muted-foreground">{item.label}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">{item.value}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="容器状态筛选" className="flex rounded-lg bg-muted p-0.5">
              {filterItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs transition-colors",
                    filter === item.id ? "bg-panel font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                  <span className="text-[10px] tabular-nums text-muted-foreground">{item.count}</span>
                </button>
              ))}
            </div>
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                aria-label="搜索容器"
                placeholder="按容器名、镜像、端口、状态或 ID 搜索"
                className="h-9 pl-8"
              />
            </div>
          </div>

          {containers.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
              <div className="min-w-0">
                <p className="break-words">无法读取 Docker 容器：{errorText(containers.error)}</p>
                <p className="mt-1 text-muted-foreground">请确认已安装 Docker Desktop 或 Docker CLI，并且 Docker 服务正在运行。</p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void containers.refetch()}>重试</Button>
            </div>
          ) : containers.isLoading ? (
            <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />正在读取容器…
            </p>
          ) : filtered.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
              {list.length === 0 ? "当前 Docker 环境没有容器" : "没有匹配的容器，请调整筛选或搜索条件"}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-panel">
              <table className="w-full min-w-[920px] text-left text-xs">
                <thead className="bg-panel-subtle text-muted-foreground">
                  <tr>
                    {["容器", "镜像", "状态", "端口", "创建时间", "操作"].map((title) => (
                      <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((container) => {
                    const name = containerName(container);
                    const state = containerState(container);
                    const active = activeStates.has(state);
                    const busy = action.isPending && action.variables?.container.id === container.id;
                    return (
                      <tr key={container.id} className="border-t border-border align-top">
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium">{name}</span>
                            <button
                              type="button"
                              aria-label={`复制 ${name} 的容器 ID`}
                              title="复制容器 ID"
                              onClick={() => copyText(container.id, "已复制容器 ID")}
                              className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Copy className="size-3" />
                            </button>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{container.id.slice(0, 12)}</p>
                        </td>
                        <td className="px-3 py-2.5 break-all font-mono">{container.image}</td>
                        <td className="px-3 py-2.5">
                          <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium", stateTone(state))}>
                            {stateLabels[state] ?? state}
                          </span>
                          <p className="mt-1 text-[10px] text-muted-foreground">{container.status || "—"}</p>
                        </td>
                        <td className="px-3 py-2.5 break-all text-muted-foreground">{container.ports || "—"}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{container.runningFor || container.createdAt || "—"}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {active ? (
                              <>
                                <Button size="sm" variant="ghost" aria-label={`停止 ${name}`} disabled={busy} onClick={() => runAction(container, "stop")}>
                                  {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
                                </Button>
                                <Button size="sm" variant="ghost" aria-label={`重启 ${name}`} disabled={busy} onClick={() => runAction(container, "restart")}>
                                  <RotateCw className="size-3" />重启
                                </Button>
                              </>
                            ) : (
                              <Button size="sm" variant="ghost" aria-label={`启动 ${name}`} disabled={busy} onClick={() => runAction(container, "start")}>
                                {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}启动
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" aria-label={`查看 ${name} 日志`} onClick={() => { setLogTail(200); setLogsFor(container); }}>
                              <FileText className="size-3" />日志
                            </Button>
                            <Button size="sm" variant="ghost" aria-label={`查看 ${name} 详情`} onClick={() => setInspectFor(container)}>
                              <Info className="size-3" />详情
                            </Button>
                            {!active && (
                              <Button size="sm" variant="ghost" aria-label={`删除 ${name}`} disabled={busy} onClick={() => setRemoveFor(container)}>
                                <Trash2 className="size-3" />删除
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-[11px] leading-5 text-muted-foreground">
            说明：容器列表与操作通过本机 Docker CLI 执行，每 10 秒自动刷新一次；删除仅对已停止容器可用，且不可恢复。
          </p>
        </div>
      </div>

      <Modal
        open={Boolean(logsFor)}
        onOpenChange={(open) => { if (!open) setLogsFor(null); }}
        title="容器日志"
        description={logsFor ? `${containerName(logsFor)} · 最近 ${logTail} 行` : undefined}
        className="max-w-[860px]"
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              行数
              <Select
                aria-label="日志行数"
                value={logTail}
                onChange={(event) => setLogTail(Number(event.target.value))}
                className="h-8 text-xs"
              >
                <option value={200}>200 行</option>
                <option value={500}>500 行</option>
                <option value={1000}>1000 行</option>
              </Select>
            </label>
            <Button size="sm" variant="secondary" disabled={logs.isFetching} onClick={() => void logs.refetch()}>
              <RefreshCw className={cn("size-3.5", logs.isFetching && "animate-spin")} />刷新日志
            </Button>
            <Button size="sm" variant="ghost" disabled={!logs.data} onClick={() => logs.data && copyText(logs.data, "已复制容器日志")}>
              <Copy className="size-3.5" />复制日志
            </Button>
          </div>
          <pre
            aria-label="容器日志内容"
            className="max-h-[420px] overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap"
          >
            {logs.isFetching ? "读取中…" : logs.isError ? `读取日志失败：${errorText(logs.error)}` : logs.data || "没有日志"}
          </pre>
        </div>
      </Modal>

      <Modal
        open={Boolean(inspectFor)}
        onOpenChange={(open) => { if (!open) setInspectFor(null); }}
        title="容器详情"
        description={inspectFor ? `${containerName(inspectFor)} · ${inspectFor.id.slice(0, 12)}` : undefined}
        className="max-w-[860px]"
      >
        {inspect.isFetching ? (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取容器详情…
          </p>
        ) : inspect.isError ? (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
            读取容器详情失败：{errorText(inspect.error)}
          </p>
        ) : inspect.data ? (
          <InspectDetails inspect={inspect.data} />
        ) : null}
      </Modal>

      <Modal
        open={Boolean(removeFor)}
        onOpenChange={(open) => { if (!open) setRemoveFor(null); }}
        title="删除容器"
        description="删除后容器及其可写层将被移除，此操作无法撤销。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoveFor(null)}>取消</Button>
            <Button variant="danger" disabled={action.isPending} onClick={() => void confirmRemove()}>
              {action.isPending ? "正在删除…" : "确认删除"}
            </Button>
          </>
        }
      >
        {removeFor && (
          <p className="text-xs leading-6">
            确定要删除容器 <strong>{containerName(removeFor)}</strong>（镜像 {removeFor.image}）吗？
          </p>
        )}
      </Modal>
    </div>
  );
}
