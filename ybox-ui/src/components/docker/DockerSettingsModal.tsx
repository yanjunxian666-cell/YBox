import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { isTauri } from "../../services/tauri";
import { dockerApi } from "./docker-api";
import { errorText } from "./utils";

export function DockerSettingsModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"auto" | "custom">("auto");
  const [endpoint, setEndpoint] = useState("");
  const [error, setError] = useState<string | null>(null);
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
  const save = useMutation({
    mutationFn: () => dockerApi.savePreferences({ endpoint: mode === "custom" ? endpoint.trim() || null : null }),
    onSuccess: () => {
      toast.success("Docker 连接设置已保存");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
      onOpenChange(false);
    },
    onError: (reason) => {
      setError(errorText(reason));
      toast.error("保存 Docker 连接设置失败", { description: errorText(reason) });
    },
  });

  useEffect(() => {
    if (!open) return;
    setError(null);
    save.reset();
    if (preferences.data) {
      if (preferences.data.endpoint) {
        setMode("custom");
        setEndpoint(preferences.data.endpoint);
      } else {
        setMode("auto");
        setEndpoint("");
      }
    }
    // Only sync the form when the dialog opens or stored preferences change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preferences.data]);

  const submit = () => {
    if (mode === "custom" && !endpoint.trim()) {
      setError("请输入自定义 Docker 端点，或切换为自动检测");
      return;
    }
    setError(null);
    save.mutate();
  };
  const current = overview.data;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!save.isPending) onOpenChange(next); }}
      title="Docker 连接设置"
      description="配置 YBox 连接 Docker Engine 的方式。保存后会重新检测连接。"
      className="max-w-[620px]"
      footer={
        <>
          <Button variant="ghost" disabled={save.isPending} onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={save.isPending || !native} onClick={submit}>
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
              <LoaderCircle className="size-3.5 animate-spin" />正在检测 Docker Engine…
            </p>
          ) : overview.isError ? (
            <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 break-all text-danger">
              无法连接 Docker 引擎：{errorText(overview.error)}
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
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2">
            <input
              type="radio"
              name="docker-connection-mode"
              checked={mode === "auto"}
              onChange={() => setMode("auto")}
              className="mt-0.5 accent-primary"
            />
            <span>
              <span className="block font-medium">自动检测</span>
              <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">
                依次检查 DOCKER_HOST 环境变量、Docker 上下文以及平台默认端点（Windows 命名管道、Unix Socket）。
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2">
            <input
              type="radio"
              name="docker-connection-mode"
              checked={mode === "custom"}
              onChange={() => setMode("custom")}
              className="mt-0.5 accent-primary"
            />
            <span className="block w-full">
              <span className="block font-medium">自定义端点</span>
              <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">
                手动指定命名管道或 Unix Socket，仅使用该端点连接 Docker Engine。
              </span>
            </span>
          </label>
          {mode === "custom" && (
            <div className="space-y-1.5 pl-1">
              <Input
                aria-label="Docker 端点"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="npipe:////./pipe/docker_engine"
                disabled={save.isPending}
                className="font-mono"
              />
              <p className="text-[11px] leading-5 text-muted-foreground">
                Windows 示例：npipe:////./pipe/docker_engine 或 npipe:////./pipe/dockerDesktopLinuxEngine；macOS/Linux 示例：unix:///var/run/docker.sock。暂不支持 TCP 远程 Docker 引擎。
              </p>
            </div>
          )}
        </fieldset>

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
