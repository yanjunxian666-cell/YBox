import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, ArrowLeft, Copy, FileText, Info, LoaderCircle, Pause, Pencil, Play, Plus, RotateCw, Square, Terminal, Trash2, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { cn, formatBytes } from "@/lib/utils";
import { ContainerLogs } from "./ContainerLogs";
import { dockerApi, type DockerAction, type DockerContainer, type DockerInspect, type DockerInspectNetwork, type DockerNetwork, type DockerUpdateRequest } from "./docker-api";
import { ResourceLimitFields } from "./ResourceLimitFields";
import { buildResourceUpdateRequest, currentCpuCores, emptyResourceLimits, resourceLimitsFromInspect, type ResourceLimitInput } from "./resource-limits";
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
  pause: "已暂停",
  unpause: "已恢复",
};

const DockerTerminal = lazy(() => import("./DockerTerminal").then((module) => ({ default: module.DockerTerminal })));

const healthLabels: Record<string, string> = {
  healthy: "健康",
  unhealthy: "异常",
  starting: "检查中",
};

function ContainerNetworksSection({
  containerId,
  containerName,
  networks,
}: {
  containerId: string;
  containerName: string;
  networks: DockerInspectNetwork[];
}) {
  const queryClient = useQueryClient();
  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectFor, setDisconnectFor] = useState<DockerInspectNetwork | null>(null);
  const connectedIds = new Set(networks.map((network) => network.networkId).filter(Boolean));
  const connectedNames = new Set(networks.map((network) => network.name));
  const available = useQuery({
    queryKey: ["docker", "networks"],
    queryFn: () => dockerApi.networks(),
    retry: false,
    enabled: connectOpen,
  });
  const candidates = (available.data ?? []).filter(
    (network) => !connectedIds.has(network.id) && !connectedNames.has(network.name),
  );
  const connect = useMutation({
    mutationFn: (network: DockerNetwork) => dockerApi.connectNetwork(network.id, containerId),
    onSuccess: (_data, network) => {
      toast.success(`已连接到网络 ${network.name}`);
      setConnectOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("连接网络失败", { description: errorText(error) }),
  });
  const disconnect = useMutation({
    mutationFn: (network: DockerInspectNetwork) => dockerApi.disconnectNetwork(network.networkId!, containerId),
    onSuccess: (_data, network) => {
      toast.success(`已从网络 ${network.name} 断开`);
      setDisconnectFor(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("断开网络失败", { description: errorText(error) }),
  });

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold text-muted-foreground">网络</h3>
        <Button size="sm" variant="secondary" aria-label="连接网络" onClick={() => setConnectOpen(true)}>
          <Plus className="size-3" />连接网络
        </Button>
      </div>
      {networks.length ? (
        <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono">
          {networks.map((network) => (
            <div key={network.name} className="flex items-center justify-between gap-2">
              <p className="min-w-0 break-all">
                {network.name} · IP {network.ipAddress || "—"} · 网关 {network.gateway || "—"}
              </p>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`断开网络 ${network.name}`}
                disabled={!network.networkId || disconnect.isPending}
                title={network.networkId ? undefined : "缺少网络 ID，无法断开"}
                onClick={() => setDisconnectFor(network)}
              >
                <Unplug className="size-3" />断开
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无网络信息</p>
      )}
      <Modal
        open={connectOpen}
        onOpenChange={setConnectOpen}
        title="连接网络"
        description={`为容器 ${containerName} 选择要加入的网络`}
        className="max-w-[520px]"
      >
        {available.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取网络列表…
          </p>
        ) : available.isError ? (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">
            读取网络列表失败：{errorText(available.error)}
          </p>
        ) : candidates.length ? (
          <div className="max-h-[320px] space-y-1 overflow-y-auto rounded-lg border border-border bg-panel-subtle p-2">
            {candidates.map((network) => (
              <div key={network.id} className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">{network.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">
                    {network.driver} · {network.subnet || "—"} · 网关 {network.gateway || "—"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`连接网络 ${network.name}`}
                  disabled={connect.isPending}
                  onClick={() => connect.mutate(network)}
                >
                  {connect.isPending && connect.variables?.id === network.id ? (
                    <LoaderCircle className="size-3 animate-spin" />
                  ) : null}
                  连接
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-xs text-muted-foreground">没有可连接的网络</p>
        )}
      </Modal>
      <ConfirmDialog
        open={Boolean(disconnectFor)}
        onOpenChange={(open) => { if (!open) setDisconnectFor(null); }}
        title="断开网络"
        description={`确定要将容器 ${containerName} 从网络 ${disconnectFor?.name ?? ""} 断开吗？断开后容器将无法通过该网络与其他容器通信。`}
        confirmText="确认断开"
        loading={disconnect.isPending}
        onConfirm={() => { if (disconnectFor) disconnect.mutate(disconnectFor); }}
      />
    </section>
  );
}

function ResourceLimitsDialog({
  open,
  onOpenChange,
  inspect,
  containerId,
  containerName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inspect: DockerInspect;
  containerId: string;
  containerName: string;
}) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<ResourceLimitInput>(emptyResourceLimits);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValues(resourceLimitsFromInspect(inspect));
    setError(null);
  }, [open, inspect]);

  const update = useMutation({
    mutationFn: (request: DockerUpdateRequest) => dockerApi.update(containerId, request),
    onSuccess: () => {
      toast.success("资源限制已更新");
      onOpenChange(false);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (reason) => setError(errorText(reason)),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    let request: DockerUpdateRequest;
    try {
      request = buildResourceUpdateRequest(inspect, values);
    } catch (reason) {
      setError(errorText(reason));
      return;
    }
    if (Object.keys(request).length === 0) {
      setError("资源限制未发生变化");
      return;
    }
    update.mutate(request);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!update.isPending) onOpenChange(next); }}
      title="编辑资源限制"
      description={`调整容器 ${containerName} 的 CPU、内存与 PID 限制，留空表示不限制。`}
      className="max-w-[560px]"
      footer={
        <>
          <Button variant="ghost" disabled={update.isPending} onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="submit" form="docker-resource-limits-form" variant="default" disabled={update.isPending}>
            {update.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {update.isPending ? "正在保存…" : "保存"}
          </Button>
        </>
      }
    >
      <form id="docker-resource-limits-form" onSubmit={submit} className="space-y-3 text-xs">
        <ResourceLimitFields value={values} onChange={setValues} disabled={update.isPending} />
        <p className="text-[11px] leading-5 text-muted-foreground">
          内存交换上限填写 -1 表示交换空间不限制；清除内存限制会同时清除内存交换上限。CPU 权重不支持解除，调整时请填写 1 至 262144。运行中的容器调整 CPU 与内存限制后立即生效，重启后仍保持。
        </p>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </form>
    </Modal>
  );
}

function InspectDetails({
  inspect,
  containerId,
  containerName,
}: {
  inspect: DockerInspect;
  containerId: string;
  containerName: string;
}) {
  const [editLimitsOpen, setEditLimitsOpen] = useState(false);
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
  const limitRows: Array<[string, string]> = [];
  const cpuCores = currentCpuCores(inspect);
  if (cpuCores !== null) {
    limitRows.push(["CPU 限制", `${cpuCores.toFixed(2)} 核`]);
  }
  if (inspect.cpuShares) {
    limitRows.push(["CPU 权重", String(inspect.cpuShares)]);
  }
  if (inspect.memoryLimit) {
    limitRows.push(["内存限制", formatBytes(inspect.memoryLimit)]);
    if (inspect.memorySwap && inspect.memorySwap !== inspect.memoryLimit) {
      limitRows.push(["内存交换上限", formatBytes(inspect.memorySwap)]);
    } else if (!inspect.memorySwap) {
      limitRows.push(["内存交换上限", "不限制"]);
    }
  }
  if (inspect.pidsLimit) {
    limitRows.push(["PID 限制", String(inspect.pidsLimit)]);
  }
  if (inspect.restartMaxRetries) {
    limitRows.push(["最大重试次数", String(inspect.restartMaxRetries)]);
  }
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
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold text-muted-foreground">资源限制</h3>
          <Button size="sm" variant="secondary" aria-label="编辑资源限制" onClick={() => setEditLimitsOpen(true)}>
            <Pencil className="size-3" />编辑
          </Button>
        </div>
        {limitRows.length > 0 ? (
          <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 min-[640px]:grid-cols-[auto_minmax(0,1fr)]">
            {limitRows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 font-mono break-all">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">未设置资源限制</p>
        )}
        <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
          未设置限制的容器默认使用宿主机全部可用资源。
        </p>
        <ResourceLimitsDialog
          open={editLimitsOpen}
          onOpenChange={setEditLimitsOpen}
          inspect={inspect}
          containerId={containerId}
          containerName={containerName}
        />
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
      <ContainerNetworksSection containerId={containerId} containerName={containerName} networks={inspect.networks} />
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
  const paused = state === "paused";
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
          {paused ? (
            <Button size="sm" variant="secondary" aria-label={`恢复 ${name}`} disabled={busy} onClick={() => action.mutate("unpause")}>
              {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}恢复
            </Button>
          ) : running ? (
            <>
              <Button size="sm" variant="secondary" aria-label={`停止 ${name}`} disabled={busy} onClick={() => action.mutate("stop")}>
                {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
              </Button>
              <Button size="sm" variant="secondary" aria-label={`暂停 ${name}`} disabled={busy} onClick={() => action.mutate("pause")}>
                <Pause className="size-3" />暂停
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
              <InspectDetails inspect={inspect.data} containerId={container.id} containerName={name} />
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
