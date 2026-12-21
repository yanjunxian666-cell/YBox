import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, Database, Layers, LoaderCircle, Network, RefreshCw, Server, Settings, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { cn, formatBytes } from "@/lib/utils";
import { dockerApi, type DockerView } from "./docker-api";
import { errorText } from "./utils";

type PruneOption = "containers" | "images" | "volumes" | "networks" | "buildCache";

const pruneOptions: Array<{ id: PruneOption; label: string; note: string }> = [
  { id: "containers", label: "已停止容器", note: "删除所有已停止的容器" },
  { id: "images", label: "悬空镜像", note: "删除所有未被使用的悬空镜像" },
  { id: "volumes", label: "未使用数据卷", note: "删除所有未被容器挂载的数据卷" },
  { id: "networks", label: "未使用网络", note: "删除所有未被容器使用的网络" },
  { id: "buildCache", label: "构建缓存", note: "清理 Docker 构建缓存" },
];

export function DockerOverview({
  visible,
  onNavigate,
  onOpenSettings,
}: {
  visible: boolean;
  onNavigate: (view: DockerView) => void;
  onOpenSettings: () => void;
}) {
  const overview = useQuery({
    queryKey: ["docker", "overview"],
    queryFn: dockerApi.overview,
    retry: false,
    enabled: visible,
    refetchOnWindowFocus: false,
  });
  const disk = useQuery({
    queryKey: ["docker", "disk-usage"],
    queryFn: dockerApi.diskUsage,
    retry: 1,
    retryDelay: 400,
    enabled: visible && Boolean(overview.data),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
  const queryClient = useQueryClient();
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruneTargets, setPruneTargets] = useState<PruneOption[]>(["images", "buildCache"]);
  const prune = useMutation({
    mutationFn: (targets: PruneOption[]) =>
      dockerApi.prune(targets.includes("containers"), targets.includes("images"), {
        volumes: targets.includes("volumes"),
        networks: targets.includes("networks"),
        buildCache: targets.includes("buildCache"),
      }),
    onSuccess: (report) => {
      toast.success(report || "已清理所选资源");
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("清理资源失败", { description: errorText(error) }),
  });
  const togglePruneTarget = (id: PruneOption) => {
    setPruneTargets((current) => (
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    ));
  };

  if (overview.isLoading) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] p-4">
          <p role="status" className="flex items-center gap-3 rounded-xl border border-border bg-panel px-4 py-3.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-5 shrink-0 animate-spin text-primary" />
            <span className="min-w-0 space-y-1">
              <span className="block text-sm font-medium text-foreground">正在连接虚拟 Docker 环境…</span>
              <span className="block">正在自动启动或连接 WSL 虚拟 Docker 环境，请稍候。此期间仍可切换功能或打开连接设置。</span>
            </span>
          </p>
        </div>
      </div>
    );
  }

  if (overview.isError || !overview.data) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] p-4">
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <div className="min-w-0">
              <p className="font-medium">无法连接虚拟 Docker 环境</p>
              <p className="mt-1 break-words">{overview.error ? errorText(overview.error) : "尚未获取到 Docker 引擎信息"}</p>
              <p className="mt-1 text-muted-foreground">请在「连接设置」中初始化并启动 WSL 虚拟 Docker 环境，或配置自定义 Docker 端点。</p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => {
                void dockerApi.retryConnection().catch(() => undefined).then(() => {
                  void overview.refetch();
                });
              }}>
                <RefreshCw className="size-3.5" />重试
              </Button>
              <Button variant="secondary" size="sm" onClick={onOpenSettings}>
                <Settings className="size-3.5" />连接设置
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const data = overview.data;
  const cards: Array<{ id: DockerView; label: string; value: number; note: string; icon: typeof Boxes }> = [
    {
      id: "containers",
      label: "容器",
      value: data.containersRunning,
      note: `运行中 / 共 ${data.containersTotal} · 已停止 ${data.containersStopped}${data.containersPaused ? ` · 已暂停 ${data.containersPaused}` : ""}`,
      icon: Boxes,
    },
    { id: "images", label: "镜像", value: data.images, note: "本机镜像数量", icon: Layers },
    { id: "networks", label: "网络", value: data.networks, note: "Docker 网络数量", icon: Network },
    { id: "volumes", label: "卷", value: data.volumes, note: "数据卷数量", icon: Database },
  ];
  const engineRows: Array<[string, string]> = [
    ["引擎版本", data.serverVersion || "—"],
    ["API 版本", data.apiVersion || "—"],
    ["主机名", data.name || "—"],
    ["操作系统", [data.os, data.osType].filter(Boolean).join(" / ") || "—"],
    ["架构", data.architecture || "—"],
    ["内核版本", data.kernelVersion || "—"],
    ["存储驱动", data.storageDriver || "—"],
    ["Docker 根目录", data.dockerRootDir || "—"],
    ["CPU / 内存", `${data.cpus || "—"} 核 · ${formatBytes(data.memoryTotal)}`],
    ["连接端点", data.endpoint || "—"],
    ["连接来源", data.source || "—"],
    ["传输方式", data.transport || "—"],
  ];
  const stateBreakdown = [
    { label: "运行中", value: data.containersRunning, tone: "bg-success" },
    { label: "已停止", value: data.containersStopped, tone: "bg-muted-foreground/40" },
    { label: "已暂停", value: data.containersPaused, tone: "bg-warning" },
  ].filter((item) => item.value > 0);
  const breakdownTotal = stateBreakdown.reduce((total, item) => total + item.value, 0);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-4">
        <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-4">
          {cards.map(({ id, label, value, note, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              className="rounded-xl border border-border bg-panel px-4 py-3 text-left transition-colors hover:border-border-strong hover:bg-muted/40"
            >
              <p className="flex items-center justify-between text-[11px] text-muted-foreground">
                {label}
                <Icon className="size-3.5" />
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">{note}</p>
            </button>
          ))}
        </div>

        {breakdownTotal > 0 && (
          <section aria-label="容器状态分布" className="rounded-xl border border-border bg-panel p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Boxes className="size-4 text-muted-foreground" />容器状态分布
              </h2>
              <span className="text-[11px] text-muted-foreground">共 {data.containersTotal} 个容器</span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
              {stateBreakdown.map((item) => (
                <span
                  key={item.label}
                  className={cn("block h-full", item.tone)}
                  style={{ width: `${(item.value / breakdownTotal) * 100}%` }}
                />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[11px] text-muted-foreground">
              {stateBreakdown.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span aria-hidden className={cn("size-2 rounded-full", item.tone)} />
                  {item.label}
                  <span className="font-medium tabular-nums text-foreground">{item.value}</span>
                </span>
              ))}
            </div>
          </section>
        )}

        <section className="rounded-xl border border-border bg-panel p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Server className="size-4 text-muted-foreground" />引擎信息
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2 py-0.5 text-[11px] text-success">
              <span aria-hidden className="size-1.5 rounded-full bg-success" />已连接
            </span>
          </div>
          <dl className="grid gap-x-6 gap-y-1.5 text-xs min-[760px]:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
            {engineRows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 font-mono break-all">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-xl border border-border bg-panel p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">磁盘占用</h2>
            <div className="flex flex-wrap items-center gap-2">
              {disk.data && <span className="text-[11px] text-muted-foreground">合计 {formatBytes(disk.data.totalSize)}</span>}
              <Button
                variant="secondary"
                size="sm"
                aria-label="清理磁盘资源"
                title="选择要清理的 Docker 资源"
                disabled={!disk.data || prune.isPending}
                onClick={() => setPruneOpen(true)}
              >
                {prune.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}清理资源
              </Button>
            </div>
          </div>
          {disk.isLoading ? (
            <p role="status" className="flex items-center gap-2 rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-3 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />正在统计磁盘占用…
            </p>
          ) : disk.isError || !disk.data ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
              <span className="break-all">统计磁盘占用失败：{errorText(disk.error)}</span>
              <Button size="sm" variant="secondary" onClick={() => void disk.refetch()}>重试</Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-4">
                {[
                  { label: "镜像", value: disk.data.imagesSize },
                  { label: "容器可写层", value: disk.data.containersSize },
                  { label: "数据卷", value: disk.data.volumesSize },
                  { label: "构建缓存", value: disk.data.buildCacheSize },
                ].map((item) => (
                  <div key={item.label} className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5">
                    <p className="text-[11px] text-muted-foreground">{item.label}</p>
                    <p className="mt-1 text-base font-semibold tabular-nums">{formatBytes(item.value)}</p>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">磁盘占用来自 Docker Engine 的 system df 统计，镜像共享层可能重复计算，仅供参考。</p>
            </>
          )}
        </section>
      </div>

      <Modal
        open={pruneOpen}
        onOpenChange={(open) => { if (!prune.isPending) setPruneOpen(open); }}
        title="清理磁盘资源"
        description="选择要清理的未使用 Docker 资源，清理后无法恢复。"
        className="max-w-[480px]"
        footer={
          <>
            <Button variant="ghost" disabled={prune.isPending} onClick={() => setPruneOpen(false)}>取消</Button>
            <Button
              type="button"
              variant="danger"
              disabled={prune.isPending || pruneTargets.length === 0}
              onClick={() => {
                prune.mutate(pruneTargets, { onSettled: () => setPruneOpen(false) });
              }}
            >
              {prune.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {prune.isPending ? "正在清理…" : "确认清理"}
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-xs">
          {pruneOptions.map((option) => (
            <label
              key={option.id}
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2"
            >
              <input
                type="checkbox"
                checked={pruneTargets.includes(option.id)}
                onChange={() => togglePruneTarget(option.id)}
                disabled={prune.isPending}
                className="mt-0.5 size-3.5 accent-primary"
              />
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{option.label}</span>
                <span className="block text-[11px] text-muted-foreground">{option.note}</span>
              </span>
            </label>
          ))}
          {pruneTargets.includes("volumes") && (
            <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[11px] text-danger">
              清理数据卷会永久删除卷内数据，请确认没有需要保留的内容。
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
