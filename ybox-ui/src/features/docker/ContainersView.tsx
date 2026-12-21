import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FileText, Info, LoaderCircle, Pause, Pencil, Play, Plus, RefreshCw, RotateCw, Search, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { ContainerLogs } from "./ContainerLogs";
import { ContainerDetail } from "./ContainerDetail";
import { CreateContainerDialog } from "./CreateContainerDialog";
import { dockerApi, type DockerAction, type DockerContainer } from "./docker-api";
import { activeStates, containerName, containerState, copyText, errorText, runningStates, stateLabels, stateTone } from "./utils";

const actionLabels: Record<DockerAction, string> = {
  start: "已启动",
  stop: "已停止",
  restart: "已重启",
  remove: "已删除",
  pause: "已暂停",
  unpause: "已恢复",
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
  const [filter, setFilter] = useState<"all" | "running" | "paused" | "stopped">("all");
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [logsFor, setLogsFor] = useState<DockerContainer | null>(null);
  const [removeFor, setRemoveFor] = useState<DockerContainer | null>(null);
  const [renameFor, setRenameFor] = useState<DockerContainer | null>(null);
  const [renameName, setRenameName] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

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

  const rename = useMutation({
    mutationFn: ({ container, name }: { container: DockerContainer; name: string }) =>
      dockerApi.rename(container.id, name),
    onSuccess: (_data, variables) => {
      toast.success(`容器已重命名为 ${variables.name}`);
      setRenameFor(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("重命名容器失败", { description: errorText(error) }),
  });

  const bulk = useMutation({
    mutationFn: async ({ containers: targets, action: next }: { containers: DockerContainer[]; action: DockerAction }) => {
      const results = await Promise.allSettled(targets.map((container) => dockerApi.action(container.id, next)));
      const failedIds = results.flatMap((result, index) => (result.status === "rejected" ? [targets[index].id] : []));
      const errors = results.flatMap((result) => (result.status === "rejected" ? [errorText(result.reason)] : []));
      return { total: targets.length, failed: failedIds.length, failedIds, error: errors[0] ?? null };
    },
    onSuccess: (result, variables) => {
      if (result.failed > 0) {
        toast.error("批量操作部分失败", {
          description: `${result.failed}/${result.total} 个容器失败：${result.error ?? "未知错误"}`,
        });
        setSelected(new Set(result.failedIds));
      } else {
        toast.success(`${result.total} 个容器${actionLabels[variables.action]}`);
        setSelected(new Set());
      }
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("批量操作失败", { description: errorText(error) }),
  });

  const list = containers.data ?? [];
  useEffect(() => {
    if (!containers.data) return;
    const ids = new Set(containers.data.map((item) => item.id));
    setSelected((current) => {
      if (!current.size) return current;
      const next = new Set([...current].filter((id) => ids.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [containers.data]);
  const stats = useMemo(() => {
    const running = list.filter((item) => runningStates.has(containerState(item))).length;
    const paused = list.filter((item) => containerState(item) === "paused").length;
    const images = new Set(list.map((item) => item.image).filter(Boolean)).size;
    return { total: list.length, running, paused, stopped: list.length - running - paused, images };
  }, [list]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const keywords = query ? query.split(/\s+/) : [];
    return list.filter((item) => {
      const state = containerState(item);
      const active = activeStates.has(state);
      const running = runningStates.has(state);
      if (filter === "running" && !running) return false;
      if (filter === "paused" && state !== "paused") return false;
      if (filter === "stopped" && active) return false;
      if (!keywords.length) return true;
      const haystack = [
        item.names,
        item.image,
        item.ports,
        item.status,
        item.id,
        item.state ?? "",
        item.composeProject ?? "",
        item.composeService ?? "",
      ].join(" ").toLowerCase();
      return keywords.every((keyword) => haystack.includes(keyword));
    });
  }, [list, filter, keyword]);

  const visibleSelected = useMemo(
    () => filtered.filter((item) => selected.has(item.id)),
    [filtered, selected],
  );
  const bulkTargets = useMemo(() => {
    const start = visibleSelected.filter((item) => !activeStates.has(containerState(item)));
    const running = visibleSelected.filter((item) => runningStates.has(containerState(item)));
    const paused = visibleSelected.filter((item) => containerState(item) === "paused");
    return { start, stop: running, pause: running, unpause: paused, restart: running };
  }, [visibleSelected]);

  const selectedContainer = selectedId ? list.find((item) => item.id === selectedId) : undefined;
  if (selectedContainer) {
    return <ContainerDetail container={selectedContainer} visible={visible} onBack={() => setSelectedId(null)} />;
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

  function openRename(container: DockerContainer) {
    setRenameFor(container);
    setRenameName(containerName(container));
  }

  async function confirmRename() {
    if (!renameFor) return;
    const name = renameName.trim();
    if (!name) return;
    try {
      await rename.mutateAsync({ container: renameFor, name });
    } catch {
      // 错误提示由 mutation onError 处理
    }
  }

  const filterItems = [
    { id: "all" as const, label: "全部", count: stats.total },
    { id: "running" as const, label: "运行中", count: stats.running },
    { id: "paused" as const, label: "已暂停", count: stats.paused },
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

        <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-5">
          {[
            { label: "容器总数", value: stats.total },
            { label: "运行中", value: stats.running },
            { label: "已暂停", value: stats.paused },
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
              placeholder="按容器名、镜像、端口、状态、ID 或项目搜索"
              className="h-9 pl-8"
            />
          </div>
          <Button variant="secondary" size="sm" disabled={!native || containers.isFetching} onClick={() => void containers.refetch()}>
            <RefreshCw className={cn("size-3.5", containers.isFetching && "animate-spin")} />刷新列表
          </Button>
          <Button variant="secondary" size="sm" disabled={!native} onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />新建容器
          </Button>
        </div>

        {selected.size > 0 && (
          <div role="group" aria-label="批量操作" className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary-soft/40 px-4 py-2.5">
            <span className="text-xs font-medium">
              已选择 {selected.size} 个容器
              {visibleSelected.length < selected.size && (
                <span className="ml-1 text-muted-foreground">（当前列表可见 {visibleSelected.length} 个）</span>
              )}
            </span>
            <Button
              size="sm"
              variant="secondary"
              aria-label="启动选中的容器"
              disabled={bulk.isPending || bulkTargets.start.length === 0}
              onClick={() => bulk.mutate({ containers: bulkTargets.start, action: "start" })}
            >
              {bulk.isPending && bulk.variables?.action === "start" ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}启动
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label="停止选中的容器"
              disabled={bulk.isPending || bulkTargets.stop.length === 0}
              onClick={() => bulk.mutate({ containers: bulkTargets.stop, action: "stop" })}
            >
              {bulk.isPending && bulk.variables?.action === "stop" ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label="暂停选中的容器"
              disabled={bulk.isPending || bulkTargets.pause.length === 0}
              onClick={() => bulk.mutate({ containers: bulkTargets.pause, action: "pause" })}
            >
              {bulk.isPending && bulk.variables?.action === "pause" ? <LoaderCircle className="size-3 animate-spin" /> : <Pause className="size-3" />}暂停
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label="恢复选中的容器"
              disabled={bulk.isPending || bulkTargets.unpause.length === 0}
              onClick={() => bulk.mutate({ containers: bulkTargets.unpause, action: "unpause" })}
            >
              {bulk.isPending && bulk.variables?.action === "unpause" ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}恢复
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label="重启选中的容器"
              disabled={bulk.isPending || bulkTargets.restart.length === 0}
              onClick={() => bulk.mutate({ containers: bulkTargets.restart, action: "restart" })}
            >
              {bulk.isPending && bulk.variables?.action === "restart" ? <LoaderCircle className="size-3 animate-spin" /> : <RotateCw className="size-3" />}重启
            </Button>
            <Button size="sm" variant="ghost" aria-label="取消选择容器" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
          </div>
        )}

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
                  <th className="w-9 px-3 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="选择全部容器"
                      checked={filtered.length > 0 && visibleSelected.length === filtered.length}
                      ref={(node) => {
                        if (node) node.indeterminate = visibleSelected.length > 0 && visibleSelected.length < filtered.length;
                      }}
                      onChange={(event) => {
                        setSelected(event.target.checked ? new Set(filtered.map((item) => item.id)) : new Set());
                      }}
                      className="size-3.5 accent-primary"
                    />
                  </th>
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
                  const paused = state === "paused";
                  const busy = action.isPending && action.variables?.container.id === container.id;
                  const checked = selected.has(container.id);
                  return (
                    <tr key={container.id} className={cn("border-t border-border align-top", checked && "bg-primary-soft/40")}>
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`选择容器 ${name}`}
                          checked={checked}
                          onChange={(event) => {
                            setSelected((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(container.id);
                              else next.delete(container.id);
                              return next;
                            });
                          }}
                          className="size-3.5 accent-primary"
                        />
                      </td>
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
                          {paused ? (
                            <Button size="sm" variant="ghost" aria-label={`恢复 ${name}`} disabled={busy} onClick={() => runAction(container, "unpause")}>
                              {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}恢复
                            </Button>
                          ) : active ? (
                            <>
                              <Button size="sm" variant="ghost" aria-label={`停止 ${name}`} disabled={busy} onClick={() => runAction(container, "stop")}>
                                {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
                              </Button>
                              <Button size="sm" variant="ghost" aria-label={`暂停 ${name}`} disabled={busy} onClick={() => runAction(container, "pause")}>
                                <Pause className="size-3" />暂停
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
                          <Button size="sm" variant="ghost" aria-label={`重命名 ${name}`} disabled={busy} onClick={() => openRename(container)}>
                            <Pencil className="size-3" />重命名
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

      <CreateContainerDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={() => void containers.refetch()} />

      <Modal
        open={Boolean(renameFor)}
        onOpenChange={(open) => { if (!open) setRenameFor(null); }}
        title="重命名容器"
        description={renameFor ? `当前名称：${containerName(renameFor)}` : undefined}
        className="max-w-[480px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameFor(null)}>取消</Button>
            <Button
              variant="default"
              disabled={rename.isPending || !renameName.trim()}
              onClick={() => void confirmRename()}
            >
              {rename.isPending ? "正在重命名…" : "确认重命名"}
            </Button>
          </>
        }
      >
        <label className="block space-y-1.5 text-xs">
          <span className="text-muted-foreground">新名称</span>
          <Input
            aria-label="新容器名称"
            value={renameName}
            maxLength={128}
            disabled={rename.isPending}
            placeholder="例如 backend-web"
            onChange={(event) => setRenameName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !rename.isPending) {
                event.preventDefault();
                void confirmRename();
              }
            }}
          />
          <span className="block text-[11px] leading-5 text-muted-foreground">
            仅支持字母、数字、点、下划线与连字符，且需以字母或数字开头。
          </span>
        </label>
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
