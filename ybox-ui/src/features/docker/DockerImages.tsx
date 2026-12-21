import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Copy, Download, FolderOpen, Hammer, History, LoaderCircle, RefreshCw, Search, Tag, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input, Textarea } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn, formatBytes } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { dockerApi, type DockerBuildResult, type DockerImage } from "./docker-api";
import { copyText, errorText, formatUnixTime, shortId } from "./utils";

export function splitImageLabel(label: string): [string, string] {
  const lastSlash = label.lastIndexOf("/");
  const colon = label.lastIndexOf(":");
  if (colon > lastSlash) {
    return [label.slice(0, colon), label.slice(colon + 1)];
  }
  return [label, ""];
}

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

function ImageHistoryDialog({
  image,
  onOpenChange,
}: {
  image: DockerImage | null;
  onOpenChange: (open: boolean) => void;
}) {
  const label = image?.repoTags.find((tag) => tag && tag !== "<none>:<none>");
  const reference = label ?? (image ? shortId(image.id) : "");
  const history = useQuery({
    queryKey: ["docker", "image-history", reference],
    queryFn: () => dockerApi.imageHistory(reference),
    enabled: Boolean(image),
    retry: false,
  });
  const rows = history.data ?? [];

  return (
    <Modal
      open={Boolean(image)}
      onOpenChange={onOpenChange}
      title="镜像构建历史"
      description={image ? `${reference} · ${rows.length} 个分层` : undefined}
      className="max-w-[720px]"
    >
      {history.isLoading ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />正在读取镜像历史…
        </p>
      ) : history.isError ? (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">
          读取镜像历史失败：{errorText(history.error)}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-xs text-muted-foreground">
          该镜像没有可显示的构建历史
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead className="bg-panel-subtle text-muted-foreground">
              <tr>
                {["层", "大小", "创建时间", "说明"].map((title) => (
                  <th key={title} className="px-3 py-2 font-medium">{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.id}-${index}`} className="border-t border-border align-top">
                  <td className="px-3 py-2 font-mono text-[10px]">{row.id ? shortId(row.id, 10) : "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">{formatBytes(row.size)}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{formatUnixTime(row.created)}</td>
                  <td className="px-3 py-2 break-all font-mono text-[10px]">{row.comment || row.createdBy || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function ImageTagDialog({
  image,
  onOpenChange,
  onTagged,
}: {
  image: DockerImage | null;
  onOpenChange: (open: boolean) => void;
  onTagged: () => void;
}) {
  const queryClient = useQueryClient();
  const [repo, setRepo] = useState("");
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const label = image?.repoTags.find((item) => item && item !== "<none>:<none>");
  const source = label ?? (image ? shortId(image.id) : "");

  useEffect(() => {
    if (!image) return;
    const [defaultRepo, defaultTag] = label ? splitImageLabel(label) : ["", ""];
    setRepo(defaultRepo);
    setTag(defaultTag);
    setError(null);
  }, [image, label]);

  const tagImage = useMutation({
    mutationFn: () => dockerApi.tagImage(source, repo.trim(), tag.trim() || undefined),
    onSuccess: () => {
      toast.success(`已为镜像 ${source} 添加标签`);
      setError(null);
      onTagged();
      onOpenChange(false);
    },
    onError: (reason) => setError(errorText(reason)),
  });

  const untag = useMutation({
    mutationFn: (reference: string) => dockerApi.untagImage(reference),
    onSuccess: (_data, reference) => {
      toast.success(`已移除标签 ${reference}`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (reason) => toast.error("移除标签失败", { description: errorText(reason) }),
  });

  const tags = (image?.repoTags ?? []).filter((item) => item && item !== "<none>:<none>");

  return (
    <Modal
      open={Boolean(image)}
      onOpenChange={onOpenChange}
      title="镜像标签"
      description={image ? `为 ${source} 添加或移除标签` : undefined}
      className="max-w-[560px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>关闭</Button>
          <Button
            variant="default"
            disabled={tagImage.isPending || !repo.trim()}
            onClick={() => tagImage.mutate()}
          >
            {tagImage.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Tag className="size-3.5" />}
            {tagImage.isPending ? "正在添加…" : "添加标签"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <section>
          <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">现有标签</h3>
          {tags.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">
              该镜像没有标签
            </p>
          ) : (
            <div className="space-y-1.5">
              {tags.map((reference) => (
                <div key={reference} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2">
                  <span className="min-w-0 truncate font-mono text-[11px]">{reference}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`移除标签 ${reference}`}
                    disabled={untag.isPending}
                    onClick={() => untag.mutate(reference)}
                  >
                    <X className="size-3" />移除
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
            移除标签不会删除镜像本身，镜像仍有其他标签时不受影响。
          </p>
        </section>

        <section className="space-y-2.5 border-t border-border pt-3">
          <h3 className="text-[11px] font-semibold text-muted-foreground">添加新标签</h3>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">仓库名</span>
            <Input
              aria-label="镜像仓库名"
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
              placeholder="my-registry/app"
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">标签（可选）</span>
            <Input
              aria-label="镜像标签名"
              value={tag}
              onChange={(event) => setTag(event.target.value)}
              placeholder="latest"
              className="font-mono"
            />
          </label>
        </section>

        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </div>
    </Modal>
  );
}

export function DockerImages({ visible }: { visible: boolean }) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [removeFor, setRemoveFor] = useState<DockerImage | null>(null);
  const [tagFor, setTagFor] = useState<DockerImage | null>(null);
  const [historyFor, setHistoryFor] = useState<DockerImage | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [buildOpen, setBuildOpen] = useState(false);
  const [pruneOpen, setPruneOpen] = useState(false);
  const images = useQuery({
    queryKey: ["docker", "images"],
    queryFn: dockerApi.images,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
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
  const prune = useMutation({
    mutationFn: () => dockerApi.prune(false, true),
    onSuccess: (report) => {
      toast.success(report || "已清理悬空镜像");
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("清理镜像失败", { description: errorText(error) }),
  });
  const list = images.data ?? [];
  const stats = useMemo(() => {
    const size = list.reduce((total, image) => total + (image.size || 0), 0);
    const dangling = list.filter((image) => image.dangling).length;
    return { total: list.length, size, dangling };
  }, [list]);
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const keywords = query ? query.split(/\s+/) : [];
    if (!keywords.length) return list;
    return list.filter((image) => {
      const haystack = [image.id, ...image.repoTags, ...image.repoDigests].join(" ").toLowerCase();
      return keywords.every((keyword) => haystack.includes(keyword));
    });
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
          <Button
            variant="secondary"
            size="sm"
            aria-label="清理悬空镜像"
            title="删除所有未被容器使用的悬空镜像"
            disabled={!native || prune.isPending}
            onClick={() => setPruneOpen(true)}
          >
            {prune.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}清理悬空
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
                  const extraTags = image.repoTags.filter((tag) => tag && tag !== "<none>:<none>" && tag !== label);
                  return (
                    <tr key={image.id} className="border-t border-border align-top">
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          {label ? (
                            <>
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium">{label}</span>
                              {extraTags.map((tag) => (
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
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`为镜像 ${label ?? shortId(image.id)} 添加标签`}
                            onClick={() => setTagFor(image)}
                          >
                            <Tag className="size-3" />标签
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`查看镜像 ${label ?? shortId(image.id)} 的构建历史`}
                            onClick={() => setHistoryFor(image)}
                          >
                            <History className="size-3" />历史
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`删除镜像 ${label ?? shortId(image.id)}`}
                            onClick={() => setRemoveFor(image)}
                          >
                            <Trash2 className="size-3" />删除
                          </Button>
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
          说明：镜像列表与删除通过 Docker Engine API 执行；拉取镜像使用 Engine API；构建镜像使用本机 Docker CLI（docker build），需要本机可用的 Docker CLI；清理悬空会删除所有未被容器使用的悬空镜像。
        </p>
      </div>

      <PullImageDialog open={pullOpen} onOpenChange={setPullOpen} />
      <BuildImageDialog open={buildOpen} onOpenChange={setBuildOpen} />
      <ImageHistoryDialog image={historyFor} onOpenChange={(open) => { if (!open) setHistoryFor(null); }} />
      <ImageTagDialog
        image={tagFor}
        onOpenChange={(open) => { if (!open) setTagFor(null); }}
        onTagged={() => void queryClient.invalidateQueries({ queryKey: ["docker"] })}
      />
      <ConfirmDialog
        open={pruneOpen}
        onOpenChange={setPruneOpen}
        title="清理悬空镜像"
        description="确定要清理所有未被容器使用的悬空镜像吗？此操作会永久删除这些镜像及其占用的磁盘空间，无法恢复。"
        confirmText="确认清理"
        loading={prune.isPending}
        onConfirm={() => {
          prune.mutate(undefined, { onSettled: () => setPruneOpen(false) });
        }}
      />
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
