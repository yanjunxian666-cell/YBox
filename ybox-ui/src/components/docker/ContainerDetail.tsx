import { lazy, Suspense, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, ArrowLeft, Copy, FileText, Info, LoaderCircle, Play, RotateCw, Square, Terminal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { cn, formatBytes } from "../../lib/utils";
import { ContainerLogs } from "./ContainerLogs";
import { dockerApi, type DockerAction, type DockerContainer, type DockerInspect } from "./docker-api";
import { activeStates, containerName, containerState, copyText, errorText, formatTime, shortId, stateLabels, stateTone } from "./utils";

type DetailTab = "overview" | "logs" | "stats" | "terminal";

const tabs: Array<{ id: DetailTab; label: string; icon: typeof Info }> = [
  { id: "overview", label: "概览", icon: Info },
  { id: "logs", label: "日志", icon: FileText },
  { id: "stats", label: "监控", icon: Activity },
  { id: "terminal", label: "终端", icon: Terminal },
];

const actionLabels: Record<DockerAction, string> = {
  start: "已启动",
  stop: "已停止",
  restart: "已重启",
  remove: "已删除",
};

const DockerTerminal = lazy(() => import("./DockerTerminal").then((module) => ({ default: module.DockerTerminal })));

const healthLabels: Record<string, string> = {
  healthy: "健康",
  unhealthy: "异常",
  starting: "检查中",
};

function InspectDetails({ inspect }: { inspect: DockerInspect }) {
  const env = inspect.environment ?? [];
  const rows: Array<[string, string]> = [
    ["容器 ID", inspect.id || "—"],
    ["名称", inspect.name || "—"],
    ["镜像", inspect.image || "—"],
    ["镜像 ID", inspect.imageId ? shortId(inspect.imageId) : "—"],
    ["状态", `${stateLabels[inspect.status] ?? inspect.status}${inspect.running ? "（运行中）" : ""}`],
    ["健康状态", inspect.health ? healthLabels[inspect.health] ?? inspect.health : "—"],
    ["平台", inspect.platform || "—"],
    ["命令", inspect.command || "—"],
    ["创建时间", formatTime(inspect.created)],
    ["启动时间", formatTime(inspect.startedAt)],
    ["结束时间", formatTime(inspect.finishedAt)],
    ["退出码", String(inspect.exitCode)],
    ["重启次数", String(inspect.restartCount)],
    ["重启策略", inspect.restartPolicy || "—"],
  ];
  const composeRows: Array<[string, string]> = [];
  if (inspect.composeProject) {
    composeRows.push(["Compose 项目", inspect.composeProject]);
    if (inspect.composeService) composeRows.push(["Compose 服务", inspect.composeService]);
    if (inspect.composeWorkingDir) composeRows.push(["项目工作目录", inspect.composeWorkingDir]);
    if (inspect.composeConfigFiles) composeRows.push(["Compose 文件", inspect.composeConfigFiles]);
    rows.splice(2, 0, ...composeRows);
  }
  return (
    <div className="space-y-4 text-xs">
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">基本信息</h3>
        <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 min-[640px]:grid-cols-[auto_minmax(0,1fr)]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 font-mono break-all">{value}</dd>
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
      <section>
        <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">环境变量</h3>
        {env.length ? (
          <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 min-[640px]:grid-cols-[minmax(120px,auto)_minmax(0,1fr)]">
            {env.map((entry, index) => (
              <div key={`${entry.key}-${index}`} className="contents">
                <dt className="break-all text-muted-foreground">{entry.key}</dt>
                <dd className="min-w-0 font-mono break-all">
                  {entry.value}
                  {entry.masked && (
                    <span className="ml-1.5 rounded bg-muted px-1 py-0.5 text-[10px] font-sans text-muted-foreground">已脱敏</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无环境变量</p>
        )}
      </section>
    </div>
  );
}

function Meter({ value, tone }: { value: number; tone?: string }) {
  const width = Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={cn("h-full rounded-full bg-primary transition-[width] duration-300", tone)} style={{ width: `${width}%` }} />
    </div>
  );
}

function ContainerStatsPanel({ container, active }: { container: DockerContainer; active: boolean }) {
  const running = activeStates.has(containerState(container));
  const stats = useQuery({
    queryKey: ["docker", "stats", container.id],
    queryFn: () => dockerApi.stats(container.id),
    retry: false,
    enabled: active && running,
    refetchInterval: active && running ? 2500 : false,
    refetchIntervalInBackground: false,
  });
  if (!running) {
    return (
      <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-8 text-center text-xs text-muted-foreground">
        容器未运行，无法读取资源统计
      </p>
    );
  }
  if (stats.isLoading) {
    return (
      <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />正在读取资源统计…
      </p>
    );
  }
  if (stats.isError || !stats.data) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
        <p className="break-all">读取资源统计失败：{errorText(stats.error)}</p>
        <Button size="sm" variant="secondary" onClick={() => void stats.refetch()}>重试</Button>
      </div>
    );
  }
  const data = stats.data;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 min-[760px]:grid-cols-2">
        <div className="rounded-xl border border-border bg-panel p-4">
          <div className="flex items-baseline justify-between">
            <p className="text-[11px] text-muted-foreground">CPU 使用率</p>
            <p className="text-lg font-semibold tabular-nums">{data.cpuPercent.toFixed(2)}%</p>
          </div>
          <div className="mt-3"><Meter value={data.cpuPercent} tone={data.cpuPercent >= 90 ? "bg-danger" : data.cpuPercent >= 70 ? "bg-warning" : undefined} /></div>
        </div>
        <div className="rounded-xl border border-border bg-panel p-4">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">内存使用</p>
            <p className="text-lg font-semibold tabular-nums">{data.memoryPercent.toFixed(2)}%</p>
          </div>
          <div className="mt-3"><Meter value={data.memoryPercent} tone={data.memoryPercent >= 90 ? "bg-danger" : data.memoryPercent >= 70 ? "bg-warning" : undefined} /></div>
          <p className="mt-2 text-[11px] text-muted-foreground tabular-nums">
            {formatBytes(data.memoryUsage)} / {formatBytes(data.memoryLimit)}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-4">
        {[
          { label: "网络接收", value: formatBytes(data.networkRx) },
          { label: "网络发送", value: formatBytes(data.networkTx) },
          { label: "磁盘读取", value: formatBytes(data.blockRead) },
          { label: "磁盘写入", value: formatBytes(data.blockWrite) },
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-panel px-4 py-3">
            <p className="text-[11px] text-muted-foreground">{item.label}</p>
            <p className="mt-1 text-base font-semibold tabular-nums">{item.value}</p>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">进程数 {data.pids} · 每 2.5 秒自动刷新</p>
    </div>
  );
}

export function ContainerDetail({
  container,
  visible,
  onBack,
}: {
  container: DockerContainer;
  visible: boolean;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<DetailTab>("overview");
  const [visited, setVisited] = useState<Set<DetailTab>>(() => new Set<DetailTab>(["overview"]));
  const [removeOpen, setRemoveOpen] = useState(false);
  const name = containerName(container);
  const state = containerState(container);
  const running = activeStates.has(state);
  const inspect = useQuery({
    queryKey: ["docker", "inspect", container.id],
    queryFn: () => dockerApi.inspect(container.id),
    retry: false,
    enabled: visible,
  });
  const action = useMutation({
    mutationFn: (next: DockerAction) => dockerApi.action(container.id, next),
    onSuccess: (_data, next) => {
      toast.success(`${name} ${actionLabels[next]}`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("容器操作失败", { description: errorText(error) }),
  });
  const selectTab = (next: DetailTab) => {
    setTab(next);
    setVisited((current) => (current.has(next) ? current : new Set([...current, next])));
  };
  async function confirmRemove() {
    try {
      await action.mutateAsync("remove");
      setRemoveOpen(false);
      onBack();
    } catch {
      // The mutation error toast explains the failure.
    }
  }
  const busy = action.isPending;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="size-3.5" />返回容器
        </Button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold">{name}</h2>
            <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium", stateTone(state))}>
              {stateLabels[state] ?? state}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{container.id.slice(0, 12)} · {container.image}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {running ? (
            <>
              <Button size="sm" variant="secondary" aria-label={`停止 ${name}`} disabled={busy} onClick={() => action.mutate("stop")}>
                {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
              </Button>
              <Button size="sm" variant="secondary" aria-label={`重启 ${name}`} disabled={busy} onClick={() => action.mutate("restart")}>
                <RotateCw className="size-3" />重启
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="secondary" aria-label={`启动 ${name}`} disabled={busy} onClick={() => action.mutate("start")}>
                {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}启动
              </Button>
              <Button size="sm" variant="danger-ghost" aria-label={`删除 ${name}`} disabled={busy} onClick={() => setRemoveOpen(true)}>
                <Trash2 className="size-3" />删除
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`复制 ${name} 的容器 ID`}
            onClick={() => copyText(container.id, "已复制容器 ID")}
          >
            <Copy className="size-3" />复制 ID
          </Button>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5 border-b border-border bg-panel px-4 py-1.5">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => selectTab(id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-colors",
              tab === id ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />{label}
          </button>
        ))}
      </div>

      {visited.has("terminal") && (
        <div className={cn("min-h-0 flex-1 flex-col bg-panel", tab === "terminal" ? "flex" : "hidden")}>
          <Suspense
            fallback={(
              <p role="status" className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />正在加载终端…
              </p>
            )}
          >
            <DockerTerminal containerId={container.id} containerName={name} running={running} active={tab === "terminal" && visible} />
          </Suspense>
        </div>
      )}

      {tab === "overview" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[960px] p-4">
            {inspect.isLoading ? (
              <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />正在读取容器详情…
              </p>
            ) : inspect.isError ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
                <span className="break-all">读取容器详情失败：{errorText(inspect.error)}</span>
                <Button size="sm" variant="secondary" onClick={() => void inspect.refetch()}>重试</Button>
              </div>
            ) : inspect.data ? (
              <InspectDetails inspect={inspect.data} />
            ) : null}
          </div>
        </div>
      )}

      {tab === "logs" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1100px] p-4">
            <ContainerLogs containerId={container.id} containerName={name} active={visible} />
          </div>
        </div>
      )}

      {tab === "stats" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[960px] p-4">
            <ContainerStatsPanel container={container} active={visible} />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title="删除容器"
        description={`确定要删除容器 ${name}（镜像 ${container.image}）吗？删除后容器及其可写层将被移除，此操作无法撤销。`}
        confirmText="确认删除"
        loading={action.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
