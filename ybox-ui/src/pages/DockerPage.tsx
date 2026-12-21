import { useCallback, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, Container, Database, FileText, FolderGit2, Layers, LayoutDashboard, Network, RefreshCw, Settings, Zap } from "lucide-react";
import { Button } from "../components/ui/Button";
import { cn } from "../lib/utils";
import { isTauri } from "../services/tauri";
import { ContainersView } from "@/features/docker/ContainersView";
import { DockerImages } from "@/features/docker/DockerImages";
import { DockerLogsView } from "@/features/docker/DockerLogsView";
import { DockerNetworks } from "@/features/docker/DockerNetworks";
import { DockerOverview } from "@/features/docker/DockerOverview";
import { DockerEventsView } from "@/features/docker/DockerEventsView";
import { DockerProjects } from "@/features/docker/DockerProjects";
import { DockerSettingsModal } from "@/features/docker/DockerSettingsModal";
import { DockerVolumes } from "@/features/docker/DockerVolumes";
import { useDockerEvents } from "@/features/docker/useDockerEvents";
import { dockerApi, dockerPoll, type DockerView } from "@/features/docker/docker-api";
import { errorText } from "@/features/docker/utils";

export type { DockerView } from "@/features/docker/docker-api";

const views: Array<{ id: DockerView; label: string; icon: typeof Boxes }> = [
  { id: "overview", label: "概览", icon: LayoutDashboard },
  { id: "projects", label: "项目", icon: FolderGit2 },
  { id: "containers", label: "容器", icon: Container },
  { id: "images", label: "镜像", icon: Layers },
  { id: "networks", label: "网络", icon: Network },
  { id: "volumes", label: "卷", icon: Database },
  { id: "logs", label: "日志", icon: FileText },
  { id: "events", label: "事件", icon: Zap },
];

export function DockerPage({
  visible = true,
  view,
  onViewChange,
}: {
  visible?: boolean;
  view?: DockerView;
  onViewChange?: (view: DockerView) => void;
} = {}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [localView, setLocalView] = useState<DockerView>("overview");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const [focusedContainerId, setFocusedContainerId] = useState<string | null>(null);
  const active = view ?? localView;
  const setActive = useCallback((next: DockerView) => {
    if (onViewChange) onViewChange(next);
    else setLocalView(next);
  }, [onViewChange]);
  const openContainerDetail = useCallback((containerId: string) => {
    setFocusedContainerId(containerId);
    setActive("containers");
  }, [setActive]);
  const clearContainerFocus = useCallback(() => setFocusedContainerId(null), []);
  const fetching = useIsFetching({ queryKey: ["docker"] }) > 0;
  const overview = useQuery({
    queryKey: ["docker", "overview"],
    queryFn: dockerApi.overview,
    retry: false,
    enabled: native && visible,
    refetchOnWindowFocus: false,
    refetchInterval: dockerPoll(visible, 15_000),
    refetchIntervalInBackground: false,
  });
  const connectionStatus = overview.isError
    ? { tone: "bg-danger", text: "Docker 未连接", title: errorText(overview.error) }
    : overview.data
      ? {
        tone: "bg-success",
        text: `Docker ${overview.data.serverVersion || overview.data.apiVersion || "已连接"}`,
        title: `${overview.data.endpoint} · ${overview.data.source}`,
      }
      : { tone: "bg-muted-foreground/50", text: "正在检测 Docker…", title: undefined };
  useDockerEvents(native && visible, connectionEpoch);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-2.5">
        <h1 className="flex items-center gap-2 text-sm font-semibold">
          <Boxes className="size-4 text-muted-foreground" />Docker容器管理
        </h1>
        <span className="text-[11px] text-muted-foreground">通过 WSL 虚拟 Docker 环境管理项目环境、容器、镜像、网络与数据卷</span>
        <div className="ml-auto flex items-center gap-2">
          {native && (
            <span role="status" title={connectionStatus.title} className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span aria-hidden className={cn("size-1.5 rounded-full", connectionStatus.tone)} />
              {connectionStatus.text}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={!native}
            onClick={() => {
              void dockerApi.retryConnection().catch(() => undefined).then(() => {
                void queryClient.invalidateQueries({ queryKey: ["docker"] });
              });
            }}
          >
            <RefreshCw className={cn("size-3.5", fetching && "animate-spin")} />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)}>
            <Settings className="size-3.5" />连接设置
          </Button>
        </div>
      </header>

      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-panel px-4 py-2">
        <nav aria-label="Docker 功能导航" className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5">
          {views.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={active === id ? "page" : undefined}
              aria-pressed={active === id}
              onClick={() => setActive(id)}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs transition-colors",
                active === id
                  ? "bg-panel font-semibold text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />{label}
            </button>
          ))}
        </nav>
      </div>

      {!native ? (
        <div className="p-4">
          <p className="rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs text-muted-foreground">
            Docker 容器管理需要在 YBox 桌面应用中运行。
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          {active === "overview" && (
            <DockerOverview visible={visible} onNavigate={setActive} onOpenSettings={() => setSettingsOpen(true)} />
          )}
          {active === "projects" && <DockerProjects visible={visible} onOpenContainer={openContainerDetail} />}
          {active === "containers" && (
            <ContainersView visible={visible} focusContainerId={focusedContainerId} onFocusHandled={clearContainerFocus} />
          )}
          {active === "images" && <DockerImages visible={visible} />}
          {active === "networks" && <DockerNetworks visible={visible} />}
          {active === "volumes" && <DockerVolumes visible={visible} />}
          {active === "logs" && <DockerLogsView visible={visible} />}
          {active === "events" && <DockerEventsView visible={visible} />}
        </div>
      )}

      <DockerSettingsModal
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onSaved={() => setConnectionEpoch((value) => value + 1)}
      />
    </div>
  );
}
