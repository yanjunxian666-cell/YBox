import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FileText, Info, LoaderCircle, Play, RefreshCw, RotateCw, Search, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { cn } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { ContainerLogs } from "./ContainerLogs";
import { ContainerDetail } from "./ContainerDetail";
import { dockerApi, type DockerAction, type DockerContainer } from "./docker-api";
import { activeStates, containerName, containerState, copyText, errorText, stateLabels, stateTone } from "./utils";

const actionLabels: Record<DockerAction, string> = {
  start: "已启动",
  stop: "已停止",
  restart: "已重启",
  remove: "已删除",
};

export function ContainersView({
  visible,
  focusContainerId,
  onFocusHandled,
}: {
  visible: boolean;
  focusContainerId?: string | null;
  onFocusHandled?: () => void;
}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "running" | "stopped">("all");
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [logsFor, setLogsFor] = useState<DockerContainer | null>(null);
  const [removeFor, setRemoveFor] = useState<DockerContainer | null>(null);

  useEffect(() => {
    if (!focusContainerId) return;
    setSelectedId(focusContainerId);
    onFocusHandled?.();
  }, [focusContainerId, onFocusHandled]);

  const containers = useQuery({
    queryKey: ["docker", "containers"],
    queryFn: dockerApi.list,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });

  const action = useMutation({
    mutationFn: ({ container, action: next }: { container: DockerContainer; action: DockerAction }) =>
      dockerApi.action(container.id, next),
    onSuccess: (_data, variables) => {
      toast.success(`${containerName(variables.container)} ${actionLabels[variables.action]}`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("容器操作失败", { description: errorText(error) }),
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
      return [
        item.names,
        item.image,
        item.ports,
        item.status,
        item.id,
        item.state ?? "",
        item.composeProject ?? "",
        item.composeService ?? "",
      ].some((value) => (value ?? "").toLowerCase().includes(query));
    });
  }, [list, filter, keyword]);

  const selected = selectedId ? list.find((item) => item.id === selectedId) : undefined;
  if (selected) {
    return <ContainerDetail container={selected} visible={visible} onBack={() => setSelectedId(null)} />;
  }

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
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-4">
        {!native && (
          <p className="rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs text-muted-foreground">
            Docker 容器管理需要在 YBox 桌面应用中运行。
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-4">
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
                <span className="text-[10px] text-muted-foreground tabular-nums">{item.count}</span>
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
          <Button variant="secondary" size="sm" disabled={!native || containers.isFetching} onClick={() => void containers.refetch()}>
            <RefreshCw className={cn("size-3.5", containers.isFetching && "animate-spin")} />刷新列表
          </Button>
        </div>

        {containers.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <div className="min-w-0">
              <p className="break-words">无法读取 Docker 容器：{errorText(containers.error)}</p>
              <p className="mt-1 text-muted-foreground">请确认 WSL Ubuntu 可用，并在「连接设置」中初始化或启动虚拟 Docker 环境，或选择正确的自定义端点。</p>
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
                          <button
                            type="button"
                            onClick={() => setSelectedId(container.id)}
                            className="font-medium hover:underline"
                            title="查看容器详情"
                          >
                            {name}
                          </button>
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
                        {container.composeProject && (
                          <p className="mt-1 inline-flex max-w-full items-center truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground" title={`Compose 项目：${container.composeProject}`}>
                            {container.composeProject}{container.composeService ? ` / ${container.composeService}` : ""}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono break-all">{container.image}</td>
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
                          <Button size="sm" variant="ghost" aria-label={`查看 ${name} 日志`} onClick={() => setLogsFor(container)}>
                            <FileText className="size-3" />日志
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={`查看 ${name} 详情`} onClick={() => setSelectedId(container.id)}>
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
          说明：容器列表最多显示最近 200 个容器，每 10 秒自动刷新一次；点击容器名或「详情」查看基本信息、日志、资源统计、环境变量与容器终端。删除仅对已停止容器可用，且不可恢复。
        </p>
      </div>

      <Modal
        open={Boolean(logsFor)}
        onOpenChange={(open) => { if (!open) setLogsFor(null); }}
        title="容器日志"
        description={logsFor ? `${containerName(logsFor)} · 实时日志流` : undefined}
        className="max-w-[920px]"
      >
        {logsFor && (
          <ContainerLogs
            containerId={logsFor.id}
            containerName={containerName(logsFor)}
            active={visible}
          />
        )}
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
