import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Copy,
  Database,
  FileText,
  FolderGit2,
  Info,
  Layers,
  LoaderCircle,
  Network,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  RotateCw,
  Search,
  Square,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn, formatBytes } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { ContainerLogs } from "./ContainerLogs";
import {
  dockerApi,
  type DockerAction,
  type DockerComposeAction,
  type DockerContainer,
  type DockerImage,
  type DockerNetwork,
  type DockerVolume,
} from "./docker-api";
import {
  activeStates,
  runningStates,
  containerName,
  containerState,
  copyText,
  errorText,
  shortId,
  stateLabels,
  stateTone,
} from "./utils";

type BulkAction = "start" | "stop" | "restart";
type SingleAction = Exclude<DockerAction, "remove">;

const actionLabels: Record<DockerAction, string> = {
  start: "已启动",
  stop: "已停止",
  restart: "已重启",
  remove: "已删除",
  pause: "已暂停",
  unpause: "已恢复",
};

export interface DockerProjectGroup {
  id: string;
  name: string;
  standalone: boolean;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  workingDir: string | null;
  configFiles: string | null;
  running: number;
  stopped: number;
}

function repoTagMatches(ref: string, tag: string) {
  if (!tag || tag === "<none>:<none>") return false;
  if (tag === ref) return true;
  return !ref.includes(":") && !ref.includes("@") && tag.startsWith(`${ref}:`);
}

function imageMatchesContainer(image: DockerImage, container: DockerContainer) {
  const imageId = (container.imageId ?? "").trim().replace(/^sha256:/, "");
  const id = image.id.replace(/^sha256:/, "");
  if (imageId && (id === imageId || id.startsWith(imageId) || imageId.startsWith(id))) return true;
  const ref = (container.image ?? "").trim();
  if (!ref) return false;
  return image.repoTags.some((tag) => repoTagMatches(ref, tag));
}

function belongsToProject(projectLabel: string | null | undefined, projectName: string, resourceName: string) {
  const label = projectLabel?.trim();
  if (label) return label === projectName;
  return resourceName.startsWith(`${projectName}_`);
}

export function groupDockerProjects(input: {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}): { projects: DockerProjectGroup[]; standalone: DockerProjectGroup | null } {
  const byProject = new Map<string, DockerContainer[]>();
  const standaloneContainers: DockerContainer[] = [];
  for (const container of input.containers) {
    const project = container.composeProject?.trim();
    if (!project) {
      standaloneContainers.push(container);
      continue;
    }
    const list = byProject.get(project) ?? [];
    list.push(container);
    byProject.set(project, list);
  }

  const buildGroup = (name: string, containers: DockerContainer[], standalone: boolean): DockerProjectGroup => {
    const sorted = [...containers].sort((a, b) =>
      (a.composeService ?? containerName(a)).localeCompare(b.composeService ?? containerName(b), "zh-CN"),
    );
    const running = sorted.filter((container) => runningStates.has(containerState(container))).length;
    const workingDir = sorted.map((container) => container.composeWorkingDir?.trim()).find(Boolean) ?? null;
    const configFiles = sorted.map((container) => container.composeConfigFiles?.trim()).find(Boolean) ?? null;
    return {
      id: standalone ? "__standalone__" : name,
      name,
      standalone,
      containers: sorted,
      images: standalone
        ? []
        : input.images
          .filter((image) => sorted.some((container) => imageMatchesContainer(image, container)))
          .sort((a, b) => b.created - a.created),
      volumes: standalone
        ? []
        : input.volumes.filter((volume) => belongsToProject(volume.composeProject, name, volume.name)),
      networks: standalone
        ? []
        : input.networks.filter((network) => belongsToProject(network.composeProject, name, network.name)),
      workingDir,
      configFiles,
      running,
      stopped: sorted.length - running,
    };
  };

  const projects = [...byProject.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "zh-CN"))
    .map(([name, containers]) => buildGroup(name, containers, false));
  return {
    projects,
    standalone: standaloneContainers.length ? buildGroup("未分组容器", standaloneContainers, true) : null,
  };
}

function ProjectResource({
  title,
  icon: Icon,
  count,
  emptyText,
  loading,
  children,
}: {
  title: string;
  icon: typeof Layers;
  count: number;
  emptyText: string;
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-1.5">
      <h4 className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
        <Icon className="size-3.5" />{title}
        <span className="font-normal tabular-nums">（{count}）</span>
      </h4>
      {loading ? (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />正在同步…
        </p>
      ) : count === 0 ? (
        <p className="text-[11px] text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="max-h-36 space-y-1 overflow-y-auto pr-1 text-[11px]">{children}</div>
      )}
    </section>
  );
}

function ProjectCard({
  project,
  collapsed,
  onToggle,
  bulkBusy,
  bulkAction,
  singleBusyId,
  resourcesLoading,
  composeBusy,
  composeAction,
  onBulk,
  onSingle,
  onOpenLogs,
  onOpenContainer,
  onCompose,
  onDismissComposeOutput,
  composeOutput,
}: {
  project: DockerProjectGroup;
  collapsed: boolean;
  onToggle: () => void;
  bulkBusy: boolean;
  bulkAction: BulkAction | null;
  singleBusyId: string | null;
  resourcesLoading: boolean;
  composeBusy: boolean;
  composeAction: DockerComposeAction | null;
  onBulk: (action: BulkAction, targets: DockerContainer[]) => void;
  onSingle: (container: DockerContainer, action: SingleAction) => void;
  onOpenLogs: (containerId?: string) => void;
  onOpenContainer: (containerId: string) => void;
  onCompose: (action: DockerComposeAction) => void;
  onDismissComposeOutput: (projectName: string) => void;
  composeOutput?: string;
}) {
  const runningTargets = project.containers.filter((container) => runningStates.has(containerState(container)));
  const stoppedTargets = project.containers.filter((container) => !activeStates.has(containerState(container)));
  const statusLabel = project.stopped === 0 ? "运行中" : project.running === 0 ? "已停止" : "部分运行";
  const statusTone = project.stopped === 0
    ? "bg-success-soft text-success"
    : project.running === 0
      ? "bg-muted text-muted-foreground"
      : "bg-warning-soft text-warning";

  return (
    <section aria-label={`项目 ${project.name}`} className="overflow-hidden rounded-xl border border-border bg-panel">
      <header className="flex flex-wrap items-start gap-2 px-4 py-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "展开" : "折叠"}项目 ${project.name}`}
          className="mt-0.5 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronDown className={cn("size-4 transition-transform", collapsed && "-rotate-90")} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{project.name}</h3>
            <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", statusTone)}>
              <span aria-hidden className="size-1.5 rounded-full bg-current" />{statusLabel}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {project.running}/{project.containers.length} 个容器运行中{!project.standalone ? ` · ${project.containers.length} 个服务` : ""}
            </span>
          </div>
          {project.workingDir && (
            <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={project.workingDir}>
              工作目录：{project.workingDir}
            </p>
          )}
          {project.configFiles && (
            <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground" title={project.configFiles}>
              Compose 文件：{project.configFiles}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            aria-label={`启动 ${project.name} 的全部容器`}
            disabled={bulkBusy || stoppedTargets.length === 0}
            onClick={() => onBulk("start", stoppedTargets)}
          >
            {bulkBusy && bulkAction === "start" ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}全部启动
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`停止 ${project.name} 的全部容器`}
            disabled={bulkBusy || runningTargets.length === 0}
            onClick={() => onBulk("stop", runningTargets)}
          >
            {bulkBusy && bulkAction === "stop" ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}全部停止
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`重启 ${project.name} 的全部容器`}
            disabled={bulkBusy || runningTargets.length === 0}
            onClick={() => onBulk("restart", runningTargets)}
          >
            {bulkBusy && bulkAction === "restart" ? <LoaderCircle className="size-3 animate-spin" /> : <RotateCw className="size-3" />}全部重启
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`查看 ${project.name} 的日志`}
            disabled={project.containers.length === 0}
            onClick={() => onOpenLogs()}
          >
            <FileText className="size-3" />项目日志
          </Button>
          {!project.standalone && project.workingDir && (
            <>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`使用 Compose 启动 ${project.name}`}
                disabled={composeBusy}
                title="在项目目录执行 docker compose up -d"
                onClick={() => onCompose("up")}
              >
                {composeBusy && composeAction === "up" ? <LoaderCircle className="size-3 animate-spin" /> : <Rocket className="size-3" />}Compose 启动
              </Button>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`使用 Compose 停止 ${project.name}`}
                disabled={composeBusy}
                title="在项目目录执行 docker compose down"
                onClick={() => onCompose("down")}
              >
                {composeBusy && composeAction === "down" ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}Compose 停止
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`查看 ${project.name} 的 Compose 日志`}
                disabled={composeBusy}
                title="在项目目录执行 docker compose logs"
                onClick={() => onCompose("logs")}
              >
                {composeBusy && composeAction === "logs" ? <LoaderCircle className="size-3 animate-spin" /> : <FileText className="size-3" />}Compose 日志
              </Button>
            </>
          )}
        </div>
      </header>

      {!collapsed && (
        <>
          <div className="overflow-x-auto border-t border-border">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead className="bg-panel-subtle text-muted-foreground">
                <tr>
                  {["服务", "容器", "镜像", "端口", "状态", "操作"].map((title) => (
                    <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {project.containers.map((container) => {
                  const name = containerName(container);
                  const state = containerState(container);
                  const active = activeStates.has(state);
                  const busy = bulkBusy || singleBusyId === container.id;
                  return (
                    <tr key={container.id} className="border-t border-border align-top">
                      <td className="px-3 py-2.5">
                        {container.composeService ? (
                          <span className="inline-flex rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium">
                            {container.composeService}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium break-all">{name}</span>
                          <button
                            type="button"
                            aria-label={`复制 ${name} 的容器 ID`}
                            title="复制容器 ID"
                            onClick={() => copyText(container.id, "已复制容器 ID")}
                            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <Copy className="size-3" />
                          </button>
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{container.id.slice(0, 12)}</p>
                      </td>
                      <td className="px-3 py-2.5 font-mono break-all">{container.image || "—"}</td>
                      <td className="px-3 py-2.5 break-all text-muted-foreground">{container.ports || "—"}</td>
                      <td className="px-3 py-2.5">
                        <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium", stateTone(state))}>
                          {stateLabels[state] ?? state}
                        </span>
                        <p className="mt-1 text-[10px] text-muted-foreground">{container.status || "—"}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          {state === "paused" ? (
                            <Button size="sm" variant="ghost" aria-label={`恢复 ${name}`} disabled={busy} onClick={() => onSingle(container, "unpause")}>
                              {singleBusyId === container.id ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}恢复
                            </Button>
                          ) : active ? (
                            <>
                              <Button size="sm" variant="ghost" aria-label={`停止 ${name}`} disabled={busy} onClick={() => onSingle(container, "stop")}>
                                {singleBusyId === container.id ? <LoaderCircle className="size-3 animate-spin" /> : <Square className="size-3" />}停止
                              </Button>
                              <Button size="sm" variant="ghost" aria-label={`暂停 ${name}`} disabled={busy} onClick={() => onSingle(container, "pause")}>
                                <Pause className="size-3" />暂停
                              </Button>
                              <Button size="sm" variant="ghost" aria-label={`重启 ${name}`} disabled={busy} onClick={() => onSingle(container, "restart")}>
                                <RotateCw className="size-3" />重启
                              </Button>
                            </>
                          ) : (
                            <Button size="sm" variant="ghost" aria-label={`启动 ${name}`} disabled={busy} onClick={() => onSingle(container, "start")}>
                              {singleBusyId === container.id ? <LoaderCircle className="size-3 animate-spin" /> : <Play className="size-3" />}启动
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" aria-label={`查看 ${name} 日志`} onClick={() => onOpenLogs(container.id)}>
                            <FileText className="size-3" />日志
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={`查看 ${name} 详情`} onClick={() => onOpenContainer(container.id)}>
                            <Info className="size-3" />详情
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {!project.standalone && (
            <div
              role="group"
              aria-label={`${project.name} 的项目资源`}
              className="grid gap-4 border-t border-border bg-panel-subtle/40 px-4 py-3 min-[900px]:grid-cols-3"
            >
              <ProjectResource title="镜像" icon={Layers} count={project.images.length} emptyText="暂无匹配镜像" loading={resourcesLoading}>
                {project.images.map((image) => {
                  const label = image.repoTags.find((tag) => tag && tag !== "<none>:<none>");
                  return (
                    <div key={image.id} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono" title={label ?? image.id}>
                        {label ?? shortId(image.id)}
                      </span>
                      <span className="shrink-0 text-muted-foreground">{formatBytes(image.size)}</span>
                    </div>
                  );
                })}
              </ProjectResource>
              <ProjectResource title="数据卷" icon={Database} count={project.volumes.length} emptyText="暂无项目数据卷" loading={resourcesLoading}>
                {project.volumes.map((volume) => (
                  <div key={volume.name} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono" title={volume.name}>{volume.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {volume.inUse ? "使用中" : "未使用"}{volume.size !== null && volume.size !== undefined ? ` · ${formatBytes(volume.size)}` : ""}
                    </span>
                  </div>
                ))}
              </ProjectResource>
              <ProjectResource title="网络" icon={Network} count={project.networks.length} emptyText="暂无项目网络" loading={resourcesLoading}>
                {project.networks.map((network) => (
                  <div key={network.id} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono" title={network.name}>{network.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {network.driver || "network"}{network.subnet ? ` · ${network.subnet}` : ""}
                    </span>
                  </div>
                ))}
              </ProjectResource>
            </div>
          )}

          {composeOutput && (
            <div className="border-t border-border px-4 py-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-muted-foreground">Compose 输出</p>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`关闭 ${project.name} 的 Compose 输出`}
                  onClick={() => onDismissComposeOutput(project.name)}
                >
                  <X className="size-3" />关闭
                </Button>
              </div>
              <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap">
                {composeOutput || "（无输出）"}
              </pre>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function DockerProjects({
  visible,
  onOpenContainer,
}: {
  visible: boolean;
  onOpenContainer: (containerId: string) => void;
}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [logsFor, setLogsFor] = useState<{ projectId: string; selectedId: string } | null>(null);
  const [composeOutput, setComposeOutput] = useState<Record<string, string>>({});

  const containers = useQuery({
    queryKey: ["docker", "containers"],
    queryFn: dockerApi.list,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const images = useQuery({
    queryKey: ["docker", "images"],
    queryFn: dockerApi.images,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const volumes = useQuery({
    queryKey: ["docker", "volumes"],
    queryFn: dockerApi.volumes,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const networks = useQuery({
    queryKey: ["docker", "networks"],
    queryFn: dockerApi.networks,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });

  const groups = useMemo(
    () => groupDockerProjects({
      containers: containers.data ?? [],
      images: images.data ?? [],
      volumes: volumes.data ?? [],
      networks: networks.data ?? [],
    }),
    [containers.data, images.data, volumes.data, networks.data],
  );

  const groupsById = useMemo(() => {
    const map = new Map<string, DockerProjectGroup>();
    for (const project of groups.projects) map.set(project.id, project);
    if (groups.standalone) map.set(groups.standalone.id, groups.standalone);
    return map;
  }, [groups]);

  useEffect(() => {
    if (logsFor && !groupsById.has(logsFor.projectId)) setLogsFor(null);
  }, [logsFor, groupsById]);

  const stats = useMemo(() => ({
    projects: groups.projects.length,
    running: groups.projects.filter((project) => project.stopped === 0).length,
    containers: groups.projects.reduce((total, project) => total + project.containers.length, 0),
    volumes: groups.projects.reduce((total, project) => total + project.volumes.length, 0),
  }), [groups.projects]);

  const normalizedKeyword = keyword.trim().toLowerCase();
  const matchesKeyword = (project: DockerProjectGroup) => {
    if (!normalizedKeyword) return true;
    const text = [
      project.name,
      project.workingDir ?? "",
      project.configFiles ?? "",
      ...project.containers.flatMap((container) => [
        containerName(container),
        container.composeService ?? "",
        container.image,
        container.ports,
        container.status,
      ]),
      ...project.images.flatMap((image) => image.repoTags),
      ...project.volumes.map((volume) => volume.name),
      ...project.networks.map((network) => network.name),
    ].join(" ").toLowerCase();
    return text.includes(normalizedKeyword);
  };
  const visibleProjects = groups.projects.filter(matchesKeyword);
  const visibleStandalone = groups.standalone && matchesKeyword(groups.standalone) ? groups.standalone : null;

  const single = useMutation({
    mutationFn: ({ container, action }: { container: DockerContainer; action: SingleAction }) =>
      dockerApi.action(container.id, action),
    onSuccess: (_data, variables) => {
      toast.success(`${containerName(variables.container)} ${actionLabels[variables.action]}`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("容器操作失败", { description: errorText(error) }),
  });

  const bulk = useMutation({
    mutationFn: async ({
      containers: targets,
      action,
    }: {
      projectName: string;
      containers: DockerContainer[];
      action: BulkAction;
    }) => {
      const results = await Promise.allSettled(targets.map((container) => dockerApi.action(container.id, action)));
      const failures = results.flatMap((result) => (result.status === "rejected" ? [errorText(result.reason)] : []));
      return { total: targets.length, failed: failures.length, error: failures[0] ?? null };
    },
    onSuccess: (result, variables) => {
      if (result.failed > 0) {
        toast.error(`项目 ${variables.projectName} 部分操作失败`, {
          description: `${result.failed}/${result.total} 个容器失败：${result.error ?? "未知错误"}`,
        });
      } else {
        toast.success(`项目 ${variables.projectName} ${actionLabels[variables.action]} ${result.total} 个容器`);
      }
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
  });

  const refreshing = containers.isFetching || images.isFetching || volumes.isFetching || networks.isFetching;
  const resourcesLoading = images.isLoading || volumes.isLoading || networks.isLoading;
  const refreshAll = () => {
    void Promise.all([containers.refetch(), images.refetch(), volumes.refetch(), networks.refetch()]);
  };

  const compose = useMutation({
    mutationFn: ({ project, action }: { project: DockerProjectGroup; action: DockerComposeAction }) =>
      dockerApi.compose(
        {
          project: project.name,
          workingDir: project.workingDir,
          file: project.configFiles,
        },
        action,
      ),
    onSuccess: (result, variables) => {
      const labels: Record<DockerComposeAction, string> = {
        up: "已启动",
        down: "已停止",
        logs: "日志",
        ps: "服务列表",
      };
      if (variables.action === "logs") {
        setComposeOutput((current) => ({ ...current, [variables.project.name]: result.output }));
        setCollapsed((current) => {
          const next = new Set(current);
          next.delete(variables.project.id);
          return next;
        });
      } else if (result.success) {
        toast.success(`项目 ${variables.project.name} ${labels[variables.action]}`);
      } else {
        toast.error(`项目 ${variables.project.name} ${labels[variables.action]}失败`, {
          description: result.output.slice(0, 400) || "请查看 Compose 输出",
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (reason) => toast.error("Compose 操作失败", { description: errorText(reason) }),
  });

  const toggleProject = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulk = (project: DockerProjectGroup, action: BulkAction, targets: DockerContainer[]) => {
    if (!targets.length) return;
    bulk.mutate({ projectName: project.name, containers: targets, action });
  };

  const openLogs = (project: DockerProjectGroup, containerId?: string) => {
    const selectedId = containerId ?? project.containers[0]?.id;
    if (!selectedId) return;
    setLogsFor({ projectId: project.id, selectedId });
  };

  const secondaryError = [images, volumes, networks].find((query) => query.isError);
  const logsProject = logsFor ? groupsById.get(logsFor.projectId) : undefined;
  const logsContainer = logsProject
    ? logsProject.containers.find((container) => container.id === logsFor?.selectedId) ?? logsProject.containers[0]
    : undefined;
  const logsOpen = Boolean(logsProject && logsContainer);
  const hasAnyGroup = groups.projects.length > 0 || Boolean(groups.standalone);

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
            { label: "Compose 项目", value: stats.projects },
            { label: "全部运行中", value: stats.running },
            { label: "项目容器", value: stats.containers },
            { label: "项目数据卷", value: stats.volumes },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-border bg-panel px-4 py-3">
              <p className="text-[11px] text-muted-foreground">{item.label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{item.value}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              aria-label="搜索项目"
              placeholder="按项目、服务、容器、镜像、卷或网络搜索"
              className="h-9 pl-8"
            />
          </div>
          <Button variant="secondary" size="sm" disabled={!native || refreshing} onClick={refreshAll}>
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />刷新项目
          </Button>
        </div>

        {secondaryError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/25 bg-warning-soft px-4 py-2.5 text-xs text-warning">
            <span className="break-all">部分项目资源读取失败，项目展示可能不完整：{errorText(secondaryError.error)}</span>
            <Button variant="secondary" size="sm" onClick={refreshAll}>重试</Button>
          </div>
        )}

        {containers.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <div className="min-w-0">
              <p className="break-words">无法读取 Docker 容器：{errorText(containers.error)}</p>
              <p className="mt-1 text-muted-foreground">请确认 WSL Ubuntu 可用，并在「连接设置」中初始化或启动虚拟 Docker 环境。</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void containers.refetch()}>重试</Button>
          </div>
        ) : containers.isLoading ? (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在识别项目环境…
          </p>
        ) : !hasAnyGroup ? (
          <div className="rounded-xl border border-dashed border-border bg-panel px-6 py-10 text-center">
            <FolderGit2 className="mx-auto size-8 text-muted-foreground/70" />
            <h2 className="mt-2 text-sm font-semibold">尚未检测到项目环境</h2>
            <p className="mx-auto mt-1 max-w-[560px] text-xs leading-6 text-muted-foreground">
              在项目目录执行 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">docker compose up -d</code> 后，
              YBox 会自动通过 Compose 标签识别项目并展示其容器、镜像、数据卷与网络。
            </p>
            <Button variant="secondary" size="sm" className="mt-3" disabled={!native || refreshing} onClick={refreshAll}>
              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />刷新项目
            </Button>
          </div>
        ) : (
          <>
            {groups.projects.length === 0 && (
              <p className="rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs leading-5 text-muted-foreground">
                未检测到 Docker Compose 项目，以下为未归入项目的独立容器。在项目目录执行{" "}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">docker compose up -d</code>{" "}
                后会自动识别并展示项目环境。
              </p>
            )}
            {visibleProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                collapsed={collapsed.has(project.id)}
                onToggle={() => toggleProject(project.id)}
                bulkBusy={bulk.isPending && bulk.variables?.projectName === project.name}
                bulkAction={bulk.isPending && bulk.variables?.projectName === project.name ? bulk.variables?.action ?? null : null}
                singleBusyId={single.isPending ? single.variables?.container.id ?? null : null}
                resourcesLoading={resourcesLoading}
                composeBusy={compose.isPending && compose.variables?.project.name === project.name}
                composeAction={compose.isPending && compose.variables?.project.name === project.name ? compose.variables?.action ?? null : null}
                onBulk={(action, targets) => handleBulk(project, action, targets)}
                onSingle={(container, action) => single.mutate({ container, action })}
                onOpenLogs={(containerId) => openLogs(project, containerId)}
                onOpenContainer={onOpenContainer}
                onCompose={(action) => compose.mutate({ project, action })}
                onDismissComposeOutput={(name) => setComposeOutput((current) => {
                  const next = { ...current };
                  delete next[name];
                  return next;
                })}
                composeOutput={composeOutput[project.name]}
              />
            ))}
            {visibleStandalone && (
              <ProjectCard
                project={visibleStandalone}
                collapsed={collapsed.has(visibleStandalone.id)}
                onToggle={() => toggleProject(visibleStandalone.id)}
                bulkBusy={bulk.isPending && bulk.variables?.projectName === visibleStandalone.name}
                bulkAction={bulk.isPending && bulk.variables?.projectName === visibleStandalone.name ? bulk.variables?.action ?? null : null}
                singleBusyId={single.isPending ? single.variables?.container.id ?? null : null}
                resourcesLoading={resourcesLoading}
                composeBusy={false}
                composeAction={null}
                onBulk={(action, targets) => handleBulk(visibleStandalone, action, targets)}
                onSingle={(container, action) => single.mutate({ container, action })}
                onOpenLogs={(containerId) => openLogs(visibleStandalone, containerId)}
                onOpenContainer={onOpenContainer}
                onCompose={(action) => compose.mutate({ project: visibleStandalone, action })}
                onDismissComposeOutput={(name) => setComposeOutput((current) => {
                  const next = { ...current };
                  delete next[name];
                  return next;
                })}
                composeOutput={composeOutput[visibleStandalone.name]}
              />
            )}
            {visibleProjects.length === 0 && !visibleStandalone && (
              <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
                没有匹配的项目或容器，请调整搜索条件
              </p>
            )}
          </>
        )}

        <p className="text-[11px] leading-5 text-muted-foreground">
          说明：YBox 根据容器、数据卷与网络上 Docker Compose 写入的标签自动识别项目环境，并支持项目级启动、停止、重启与日志查看；不会修改项目中的 Compose 文件。
        </p>
      </div>

      <Modal
        open={logsOpen}
        onOpenChange={(open) => { if (!open) setLogsFor(null); }}
        title={logsProject ? `项目日志 · ${logsProject.name}` : "项目日志"}
        description={logsProject ? `${logsProject.containers.length} 个容器 · 实时日志流` : undefined}
        className="max-w-[920px]"
      >
        {logsProject && logsContainer && (
          <div className="space-y-3">
            <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              容器
              <Select
                aria-label="选择项目日志容器"
                value={logsContainer.id}
                onChange={(event) => setLogsFor({ projectId: logsProject.id, selectedId: event.target.value })}
                className="h-8 min-w-60"
              >
                {logsProject.containers.map((container) => (
                  <option key={container.id} value={container.id}>
                    {container.composeService ? `${container.composeService} · ` : ""}{containerName(container)} · {container.status || container.state || ""}
                  </option>
                ))}
              </Select>
            </label>
            <ContainerLogs
              key={logsContainer.id}
              containerId={logsContainer.id}
              containerName={containerName(logsContainer)}
              active={visible && logsOpen}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
