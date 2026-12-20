import { useQuery } from "@tanstack/react-query";
import { Boxes, Database, Layers, LoaderCircle, Network, RefreshCw, Server, Settings } from "lucide-react";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { formatBytes } from "../../lib/utils";
import { dockerApi, type DockerView } from "./docker-api";
import { errorText } from "./utils";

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
    retry: false,
    enabled: visible && Boolean(overview.data),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  if (overview.isLoading) {
    return (
      <Modal
        open
        onOpenChange={() => undefined}
        title="连接虚拟 Docker 环境"
        description="正在检测 WSL Ubuntu 中的 Docker Engine，首次初始化或启动可能需要稍等片刻。"
        className="max-w-md"
        showClose={false}
      >
        <p role="status" className="flex items-center gap-3 rounded-xl border border-border bg-panel-subtle px-4 py-3.5 text-xs text-muted-foreground">
          <LoaderCircle className="size-5 shrink-0 animate-spin text-primary" />
          <span className="min-w-0 space-y-1">
            <span className="block text-sm font-medium text-foreground">正在连接虚拟 Docker 环境…</span>
            <span className="block">正在自动启动或连接 WSL 虚拟 Docker 环境，请稍候。</span>
          </span>
        </p>
      </Modal>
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
              <Button variant="secondary" size="sm" onClick={() => void overview.refetch()}>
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
            {disk.data && <span className="text-[11px] text-muted-foreground">合计 {formatBytes(disk.data.totalSize)}</span>}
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
    </div>
  );
}
