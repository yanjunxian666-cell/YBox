import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Copy, Download, FolderOpen, Hammer, LoaderCircle, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Input, Textarea } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { cn, formatBytes } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { dockerApi, type DockerBuildResult, type DockerImage } from "./docker-api";
import { copyText, errorText, formatUnixTime, shortId } from "./utils";

function PullImageDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [reference, setReference] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const pull = useMutation({
    mutationFn: (value: string) => dockerApi.pullImage(value),
    onSuccess: (result, value) => {
      setCancelling(false);
      setProgress(result);
      toast.success(`镜像 ${value} 已拉取`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (reason) => {
      const message = errorText(reason);
      setCancelling(false);
      if (message.includes("已取消")) {
        setProgress("已取消拉取镜像");
        setError(null);
        toast.info("已取消拉取镜像");
        return;
      }
      setProgress("");
      setError(message);
      toast.error("拉取镜像失败", { description: message });
    },
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    setReference("");
    setProgress("");
    setError(null);
    setCancelling(false);
    pull.reset();
    void listen<{ reference: string; status: string }>("docker-pull-progress", (event) => {
      if (alive) setProgress(event.payload.status);
    })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
    // Reset the dialog only when it opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = reference.trim();
    if (!value) return;
    setError(null);
    setProgress("正在联系镜像仓库…");
    pull.mutate(value);
  };
  const cancel = async () => {
    setCancelling(true);
    try {
      await dockerApi.cancelPull();
    } catch (reason) {
      setCancelling(false);
      toast.error("无法取消镜像拉取", { description: errorText(reason) });
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!pull.isPending) onOpenChange(next); }}
      title="拉取镜像"
      description="从镜像仓库拉取镜像到本机 Docker 引擎，例如 nginx:latest、postgres:16。"
      className="max-w-[560px]"
      footer={
        pull.isPending ? (
          <Button variant="ghost" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "正在取消…" : "取消拉取"}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>关闭</Button>
            <Button type="submit" form="docker-pull-form" disabled={!reference.trim()}>
              <Download className="size-3.5" />开始拉取
            </Button>
          </>
        )
      }
    >
      <form id="docker-pull-form" onSubmit={submit} className="space-y-3">
        <label className="block space-y-1.5 text-xs">
          <span className="text-muted-foreground">镜像名称</span>
          <Input
            aria-label="镜像名称"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="nginx:latest"
            disabled={pull.isPending}
            className="font-mono"
            autoFocus
          />
        </label>
        <p className="text-[11px] leading-5 text-muted-foreground">拉取私有仓库镜像需要本机 Docker 已登录对应仓库；拉取过程只显示近期进度。</p>
        {progress && (
          <pre aria-label="拉取进度" className="max-h-32 overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] break-all whitespace-pre-wrap">
            {progress}
          </pre>
        )}
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </form>
    </Modal>
  );
}

function BuildImageDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [context, setContext] = useState("");
  const [dockerfile, setDockerfile] = useState("");
  const [tag, setTag] = useState("");
  const [target, setTarget] = useState("");
  const [buildArgs, setBuildArgs] = useState("");
  const [noCache, setNoCache] = useState(false);
  const [result, setResult] = useState<DockerBuildResult | null>(null);
  const [liveOutput, setLiveOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const build = useMutation({
    mutationFn: () => dockerApi.buildImage({
      context: context.trim(),
      dockerfile: dockerfile.trim() || undefined,
      tag: tag.trim() || undefined,
      target: target.trim() || undefined,
      buildArgs: buildArgs.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      noCache,
    }),
    onSuccess: (value) => {
      setCancelling(false);
      setResult(value);
      setLiveOutput("");
      if (value.success) {
        toast.success("镜像构建完成");
        void queryClient.invalidateQueries({ queryKey: ["docker"] });
      } else {
        toast.error("镜像构建失败", { description: "请查看构建输出中的错误信息" });
      }
    },
    onError: (reason) => {
      const message = errorText(reason);
      setCancelling(false);
      if (message.includes("已取消")) {
        setError(null);
        toast.info("已取消构建镜像");
        return;
      }
      setError(message);
      toast.error("镜像构建失败", { description: message });
    },
  });

  useEffect(() => {
    if (!open) return;
    setContext("");
    setDockerfile("");
    setTag("");
    setTarget("");
    setBuildArgs("");
    setNoCache(false);
    setResult(null);
    setLiveOutput("");
    setError(null);
    setCancelling(false);
    build.reset();
    // Reset the dialog only when it opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<{ text: string }>("docker-build-progress", (event) => {
      if (!alive || typeof event.payload?.text !== "string") return;
      setLiveOutput((current) => (current + event.payload.text).slice(-200_000));
    })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [open]);

  const chooseContext = async () => {
    if (!native) {
      toast.error("请在 YBox 桌面应用中选择本地目录");
      return;
    }
    try {
      const selected = await openDialog({ directory: true, multiple: false });
      if (typeof selected === "string") setContext(selected);
    } catch (reason) {
      toast.error("无法选择目录", { description: errorText(reason) });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!context.trim()) return;
    setError(null);
    setResult(null);
    setLiveOutput("");
    build.mutate();
  };
  const cancel = async () => {
    setCancelling(true);
    try {
      await dockerApi.cancelBuild();
    } catch (reason) {
      setCancelling(false);
      toast.error("无法取消镜像构建", { description: errorText(reason) });
    }
  };
  const busy = build.isPending;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title="构建镜像"
      description="使用本机 Docker CLI 从本地目录构建镜像（docker build），构建过程会实时显示输出并支持取消。"
      className="max-w-[680px]"
      footer={
        busy ? (
          <Button variant="ghost" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "正在取消…" : "取消构建"}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>关闭</Button>
            <Button type="submit" form="docker-build-form" disabled={!context.trim()}>
              <Hammer className="size-3.5" />开始构建
            </Button>
          </>
        )
      }
    >
      <form id="docker-build-form" onSubmit={submit} className="space-y-3 text-xs">
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">构建上下文目录</span>
          <div className="flex gap-2">
            <Input
              aria-label="构建上下文目录"
              value={context}
              onChange={(event) => setContext(event.target.value)}
              placeholder="C:\projects\my-app"
              disabled={busy}
              className="font-mono"
              autoFocus
            />
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void chooseContext()}>
              <FolderOpen className="size-3.5" />选择目录
            </Button>
          </div>
        </label>
        <div className="grid gap-3 min-[620px]:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">Dockerfile（可选）</span>
            <Input
              aria-label="Dockerfile"
              value={dockerfile}
              onChange={(event) => setDockerfile(event.target.value)}
              placeholder="Dockerfile"
              disabled={busy}
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">镜像标签（可选）</span>
            <Input
              aria-label="镜像标签"
              value={tag}
              onChange={(event) => setTag(event.target.value)}
              placeholder="my-app:latest"
              disabled={busy}
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">目标阶段（可选）</span>
            <Input
              aria-label="目标阶段"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder="builder"
              disabled={busy}
              className="font-mono"
            />
          </label>
          <label className="flex items-end gap-2 pb-1.5 text-muted-foreground">
            <input
              type="checkbox"
              checked={noCache}
              onChange={(event) => setNoCache(event.target.checked)}
              disabled={busy}
              className="size-3.5 accent-primary"
            />
            不使用构建缓存
          </label>
        </div>
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">构建参数（可选，每行一个 KEY=VALUE）</span>
          <Textarea
            aria-label="构建参数"
            value={buildArgs}
            onChange={(event) => setBuildArgs(event.target.value)}
            placeholder={"NODE_ENV=production\nVERSION=1.0.0"}
            disabled={busy}
            rows={3}
            className="font-mono"
          />
        </label>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
        {(busy || result || liveOutput) && (
          <div className="space-y-1.5">
            {result && (
              <p className={cn("text-[11px] font-medium", result.success ? "text-success" : "text-danger")}>
                {result.success ? "构建成功" : "构建失败"}
              </p>
            )}
            {!result && busy && <p className="text-[11px] text-muted-foreground">正在构建…</p>}
            <pre aria-label="构建输出" className="max-h-64 overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap">
              {result ? (result.output || "（无输出）") : (liveOutput || (busy ? "正在等待构建输出…" : "（无输出）"))}
            </pre>
          </div>
        )}
      </form>
    </Modal>
  );
}

export function DockerImages({ visible }: { visible: boolean }) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [removeFor, setRemoveFor] = useState<DockerImage | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [buildOpen, setBuildOpen] = useState(false);
  const images = useQuery({
    queryKey: ["docker", "images"],
    queryFn: dockerApi.images,
    retry: false,
    enabled: native && visible,
  });
  const remove = useMutation({
    mutationFn: (image: DockerImage) => dockerApi.removeImage(image.repoTags.find((tag) => tag && tag !== "<none>:<none>") ?? image.id),
    onSuccess: () => {
      toast.success("镜像已删除");
      setRemoveFor(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("删除镜像失败", { description: errorText(error) }),
  });
  const list = images.data ?? [];
  const stats = useMemo(() => {
    const size = list.reduce((total, image) => total + (image.size || 0), 0);
    const dangling = list.filter((image) => image.dangling).length;
    return { total: list.length, size, dangling };
  }, [list]);
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return list;
    return list.filter((image) =>
      [image.id, ...image.repoTags, ...image.repoDigests].some((value) => value.toLowerCase().includes(query)),
    );
  }, [list, keyword]);

  async function confirmRemove() {
    if (!removeFor) return;
    try {
      await remove.mutateAsync(removeFor);
    } catch {
      // The mutation error toast explains the failure.
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-4">
        <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-3">
          {[
            { label: "镜像总数", value: stats.total },
            { label: "占用空间", value: formatBytes(stats.size) },
            { label: "悬空镜像", value: stats.dangling },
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
              aria-label="搜索镜像"
              placeholder="按标签、仓库摘要或镜像 ID 搜索"
              className="h-9 pl-8"
            />
          </div>
          <Button variant="secondary" size="sm" disabled={!native || images.isFetching} onClick={() => void images.refetch()}>
            <RefreshCw className={cn("size-3.5", images.isFetching && "animate-spin")} />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setPullOpen(true)}>
            <Download className="size-3.5" />拉取镜像
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setBuildOpen(true)}>
            <Hammer className="size-3.5" />构建镜像
          </Button>
        </div>

        {images.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <p className="break-all">无法读取 Docker 镜像：{errorText(images.error)}</p>
            <Button variant="secondary" size="sm" onClick={() => void images.refetch()}>重试</Button>
          </div>
        ) : images.isLoading ? (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取镜像…
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
            {list.length === 0 ? "当前 Docker 环境没有镜像，可以拉取或构建镜像" : "没有匹配的镜像，请调整搜索条件"}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-panel">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead className="bg-panel-subtle text-muted-foreground">
                <tr>
                  {["镜像", "镜像 ID", "大小", "创建时间", "容器", "操作"].map((title) => (
                    <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((image) => {
                  const label = image.repoTags.find((tag) => tag && tag !== "<none>:<none>");
                  return (
                    <tr key={image.id} className="border-t border-border align-top">
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          {label ? (
                            <>
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium">{image.repoTags[0]}</span>
                              {image.repoTags.slice(1).map((tag) => (
                                <span key={tag} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{tag}</span>
                              ))}
                            </>
                          ) : (
                            <span className="font-mono text-muted-foreground">&lt;none&gt;</span>
                          )}
                          {image.dangling && (
                            <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] text-warning">悬空</span>
                          )}
                        </div>
                        {image.repoDigests.length > 0 && (
                          <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={image.repoDigests.join(", ")}>
                            {image.repoDigests[0]}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          aria-label={`复制镜像 ${label ?? shortId(image.id)} 的 ID`}
                          title="复制完整镜像 ID"
                          onClick={() => copyText(image.id, "已复制镜像 ID")}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Copy className="size-3" />{shortId(image.id)}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{formatBytes(image.size)}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{formatUnixTime(image.created)}</td>
                      <td className="px-3 py-2.5 tabular-nums">{image.containers > 0 ? image.containers : "—"}</td>
                      <td className="px-3 py-2.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`删除镜像 ${label ?? shortId(image.id)}`}
                          onClick={() => setRemoveFor(image)}
                        >
                          <Trash2 className="size-3" />删除
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <p className="text-[11px] leading-5 text-muted-foreground">
          说明：镜像列表与删除通过 Docker Engine API 执行；拉取镜像使用 Engine API；构建镜像使用本机 Docker CLI（docker build），需要本机可用的 Docker CLI。
        </p>
      </div>

      <PullImageDialog open={pullOpen} onOpenChange={setPullOpen} />
      <BuildImageDialog open={buildOpen} onOpenChange={setBuildOpen} />
      <ConfirmDialog
        open={Boolean(removeFor)}
        onOpenChange={(open) => { if (!open) setRemoveFor(null); }}
        title="删除镜像"
        description={removeFor
          ? `确定要删除镜像 ${removeFor.repoTags.find((tag) => tag && tag !== "<none>:<none>") ?? shortId(removeFor.id)} 吗？删除标签仅移除该标签，不会影响正在运行的容器；如果镜像没有其他标签且被容器使用，Docker 会拒绝删除。`
          : ""}
        confirmText="确认删除"
        loading={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
