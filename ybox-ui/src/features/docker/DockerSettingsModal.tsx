import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Play, RotateCw, Save, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { dockerApi, type DockerConnectionMode, type WslDockerAction } from "./docker-api";
import { errorText } from "./utils";

const modes: Array<{ id: DockerConnectionMode; label: string; description: string }> = [
  {
    id: "wsl",
    label: "WSL 虚拟环境",
    description: "在 WSL Ubuntu 中自动安装、启动并托管独立 Docker Engine，无需 Docker Desktop。",
  },
  {
    id: "auto",
    label: "自动（WSL / Docker Desktop）",
    description: "优先使用 WSL 虚拟环境，不可用时回退到本机 Docker 上下文与命令行。",
  },
  {
    id: "custom",
    label: "自定义端点",
    description: "手动指定命名管道或 Unix Socket，仅使用该端点连接 Docker Engine。",
  },
];

export function DockerSettingsModal({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<DockerConnectionMode>("wsl");
  const [endpoint, setEndpoint] = useState("");
  const [wslDistro, setWslDistro] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const syncedPreferences = useRef<unknown>(null);

  const preferences = useQuery({
    queryKey: ["docker", "preferences"],
    queryFn: dockerApi.preferences,
    enabled: open && native,
    retry: false,
  });
  const overview = useQuery({
    queryKey: ["docker", "overview"],
    queryFn: dockerApi.overview,
    enabled: open && native,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const wslStatus = useQuery({
    queryKey: ["docker", "wsl-status"],
    queryFn: dockerApi.wslStatus,
    enabled: open && native,
    retry: false,
  });
  const wslDistros = useQuery({
    queryKey: ["docker", "wsl-distros"],
    queryFn: dockerApi.listWslDistros,
    enabled: open && native,
    retry: false,
  });

  const refreshDockerQueries = () => {
    for (const key of ["overview", "containers", "images", "networks", "volumes", "disk-usage", "inspect", "stats", "wsl-status"]) {
      void queryClient.invalidateQueries({ queryKey: ["docker", key] });
    }
  };

  const control = useMutation({
    mutationFn: (action: WslDockerAction) => dockerApi.controlWsl(action),
    onSuccess: (status, action) => {
      setConfirmStop(false);
      setError(null);
      queryClient.setQueryData(["docker", "wsl-status"], status);
      const labels: Record<WslDockerAction, string> = {
        prepare: "WSL 虚拟 Docker 环境已就绪",
        start: "WSL Docker 引擎已启动",
        stop: "WSL Docker 引擎已停止",
        restart: "WSL Docker 引擎已重启",
      };
      toast.success(labels[action]);
      refreshDockerQueries();
    },
    onError: (reason) => {
      setConfirmStop(false);
      const message = errorText(reason);
      setError(message);
      toast.error("虚拟 Docker 环境操作失败", { description: message });
      void wslStatus.refetch();
    },
  });
  const save = useMutation({
    mutationFn: () => dockerApi.savePreferences(
      mode === "custom"
        ? { endpoint: endpoint.trim(), mode: "custom", wslDistro: null }
        : { endpoint: null, mode, wslDistro: wslDistro.trim() || null },
    ),
    onSuccess: () => {
      toast.success("Docker 连接设置已保存");
      setError(null);
      refreshDockerQueries();
      void queryClient.invalidateQueries({ queryKey: ["docker", "preferences"] });
      onSaved?.();
      onOpenChange(false);
    },
    onError: (reason) => {
      const message = errorText(reason);
      setError(message);
      toast.error("保存 Docker 连接设置失败", { description: message });
    },
  });
  const { reset: resetSave } = save;
  const { reset: resetControl } = control;

  useEffect(() => {
    if (!open) {
      syncedPreferences.current = null;
      return;
    }
    setError(null);
    setConfirmStop(false);
    resetSave();
    resetControl();
    const data = preferences.data;
    if (data && syncedPreferences.current !== data) {
      syncedPreferences.current = data;
      const prefsMode: DockerConnectionMode = data.mode === "wsl" || data.mode === "auto" || data.mode === "custom"
        ? data.mode
        : data.endpoint ? "custom" : "wsl";
      setMode(prefsMode);
      setEndpoint(data.endpoint ?? "");
      setWslDistro(data.wslDistro ?? "");
    }
    // Sync the form once per dialog opening; later query refetches must not overwrite edits.
  }, [open, preferences.data, resetSave, resetControl]);

  const submit = () => {
    if (mode === "custom" && !endpoint.trim()) {
      setError("请输入自定义 Docker 端点，或切换为 WSL 虚拟环境");
      return;
    }
    setError(null);
    save.mutate();
  };
  const current = overview.data;
  const status = wslStatus.data;
  const distros = wslDistros.data ?? [];
  const hasCurrentDistro = Boolean(wslDistro) && distros.includes(wslDistro);
  const busy = save.isPending || control.isPending;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) setConfirmStop(false);
        onOpenChange(next);
      }}
      title="Docker 连接设置"
      description="配置 YBox 使用 WSL 虚拟 Docker 环境或自定义端点；首次连接会自动在 WSL Ubuntu 中准备 Docker Engine。"
      className="max-w-[700px]"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={busy || !native || (mode === "custom" && !endpoint.trim())} onClick={submit}>
            {save.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            {save.isPending ? "正在保存…" : "保存设置"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        {!native && (
          <p className="rounded-lg border border-border bg-panel-subtle px-3 py-2 text-muted-foreground">
            Docker 连接设置需要在 YBox 桌面应用中修改。
          </p>
        )}

        <section>
          <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">当前连接</h3>
          {overview.isFetching ? (
            <p className="flex items-center gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2 text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />正在检测 Docker 环境…
            </p>
          ) : overview.isError ? (
            <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 break-all text-danger">
              当前未连接：{errorText(overview.error)}
            </p>
          ) : current ? (
            <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 min-[520px]:grid-cols-[auto_minmax(0,1fr)]">
              {([
                ["连接端点", current.endpoint || "—"],
                ["连接来源", current.source || "—"],
                ["传输方式", current.transport || "—"],
                ["引擎版本", current.serverVersion || "—"],
                ["API 版本", current.apiVersion || "—"],
              ] as Array<[string, string]>).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 font-mono break-all">{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">暂无连接信息</p>
          )}
        </section>

        <fieldset className="space-y-2">
          <legend className="mb-1 text-[11px] font-semibold text-muted-foreground">连接方式</legend>
          {modes.map((item) => (
            <label key={item.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2">
              <input
                type="radio"
                name="docker-connection-mode"
                checked={mode === item.id}
                disabled={busy}
                onChange={() => setMode(item.id)}
                className="mt-0.5 accent-primary"
              />
              <span className="min-w-0">
                <span className="block font-medium">{item.label}</span>
                <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">{item.description}</span>
              </span>
            </label>
          ))}

          {mode !== "custom" ? (
            <label className="block space-y-1.5 pl-1">
              <span className="text-muted-foreground">WSL 发行版</span>
              <Select
                aria-label="WSL 发行版"
                value={wslDistro}
                onChange={(event) => setWslDistro(event.target.value)}
                disabled={busy}
                className="w-full"
              >
                <option value="">自动选择 Ubuntu 发行版</option>
                {distros.map((name) => <option key={name} value={name}>{name}</option>)}
                {wslDistro && !hasCurrentDistro && <option value={wslDistro}>{wslDistro}</option>}
              </Select>
              <p className="text-[11px] leading-5 text-muted-foreground">
                需使用 WSL2 Ubuntu；留空会自动选择名称以 Ubuntu 开头的发行版。首次连接会在该发行版中安装并启动 Docker Engine。
              </p>
            </label>
          ) : (
            <div className="space-y-1.5 pl-1">
              <Input
                aria-label="Docker 端点"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="npipe:////./pipe/docker_engine"
                disabled={busy}
                className="font-mono"
              />
              <p className="text-[11px] leading-5 text-muted-foreground">
                Windows 示例：npipe:////./pipe/docker_engine；macOS/Linux 示例：unix:///var/run/docker.sock。暂不支持 TCP 远程 Docker 引擎。
              </p>
            </div>
          )}
        </fieldset>

        {mode !== "custom" && (
          <section aria-label="虚拟 Docker 环境" className="rounded-lg border border-border bg-panel-subtle/50 p-3">
            <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">虚拟 Docker 环境（WSL）</h3>
            {wslStatus.isLoading ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />正在检查 WSL 环境…
              </p>
            ) : wslStatus.isError ? (
              <p role="alert" className="break-all text-danger">无法检查 WSL 环境：{errorText(wslStatus.error)}</p>
            ) : status ? (
              <>
                <dl className="grid gap-x-4 gap-y-1.5 min-[520px]:grid-cols-[auto_minmax(0,1fr)]">
                  {([
                    ["发行版", status.distro || (status.wslAvailable ? "未找到 Ubuntu" : "未检测到 WSL")],
                    ["状态", status.running ? "运行中" : "未运行"],
                    ["引擎版本", status.serverVersion || "—"],
                    ["API 版本", status.apiVersion || "—"],
                    ["接入地址", status.endpoint || "—"],
                  ] as Array<[string, string]>).map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 font-mono break-all">{value}</dd>
                    </div>
                  ))}
                </dl>
                {status.error && !status.running && (
                  <p className="mt-2 text-[11px] leading-5 text-warning">{status.error}</p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {!status.running ? (
                    <Button
                      size="sm"
                      disabled={control.isPending || !status.wslAvailable}
                      onClick={() => control.mutate("prepare")}
                    >
                      {control.isPending && control.variables === "prepare"
                        ? <LoaderCircle className="size-3.5 animate-spin" />
                        : <Play className="size-3.5" />}
                      {control.isPending && control.variables === "prepare" ? "正在初始化环境…" : "初始化并启动"}
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={control.isPending}
                        onClick={() => control.mutate("restart")}
                      >
                        {control.isPending && control.variables === "restart"
                          ? <LoaderCircle className="size-3.5 animate-spin" />
                          : <RotateCw className="size-3.5" />}
                        重启引擎
                      </Button>
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        disabled={control.isPending}
                        onClick={() => {
                          if (confirmStop) control.mutate("stop");
                          else setConfirmStop(true);
                        }}
                      >
                        {control.isPending && control.variables === "stop"
                          ? <LoaderCircle className="size-3.5 animate-spin" />
                          : <Square className="size-3.5" />}
                        {confirmStop ? "确认停止引擎" : "停止引擎"}
                      </Button>
                      {confirmStop && (
                        <Button size="sm" variant="ghost" disabled={control.isPending} onClick={() => setConfirmStop(false)}>
                          取消
                        </Button>
                      )}
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={wslStatus.isFetching || control.isPending}
                    onClick={() => void wslStatus.refetch()}
                  >
                    <RotateCw className={cn("size-3.5", wslStatus.isFetching && "animate-spin")} />刷新状态
                  </Button>
                </div>
                {control.isPending && control.variables === "prepare" && (
                  <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                    首次初始化会在 WSL Ubuntu 中安装 Docker Engine（需要网络），可能需要数分钟。
                  </p>
                )}
                <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                  引擎运行在 WSL 虚拟 Linux 中，Docker API 仅监听 WSL 回环地址；停止引擎会停止其中所有容器，需在此重新启动。
                </p>
              </>
            ) : null}
          </section>
        )}

        {preferences.isError && (
          <p className="text-[11px] text-muted-foreground">读取已保存设置失败：{errorText(preferences.error)}</p>
        )}
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 break-all text-danger">{error}</p>
        )}
      </div>
    </Modal>
  );
}
