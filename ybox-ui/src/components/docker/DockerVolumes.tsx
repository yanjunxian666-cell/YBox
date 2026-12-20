import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { cn, formatBytes } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { dockerApi, type DockerVolume } from "./docker-api";
import { errorText, formatTime } from "./utils";

function CreateVolumeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [driver, setDriver] = useState("local");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => dockerApi.createVolume(name.trim(), driver.trim() || undefined),
    onSuccess: (created) => {
      toast.success(`卷 ${created || name.trim()} 已创建`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
      onOpenChange(false);
    },
    onError: (reason) => {
      setError(errorText(reason));
      toast.error("创建卷失败", { description: errorText(reason) });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError(null);
    create.mutate();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!create.isPending) { if (next) setError(null); onOpenChange(next); } }}
      title="新建数据卷"
      description="创建一个可供容器挂载的 Docker 数据卷。"
      className="max-w-[480px]"
      footer={
        <>
          <Button variant="ghost" disabled={create.isPending} onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="submit" form="docker-volume-form" disabled={create.isPending || !name.trim()}>
            {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {create.isPending ? "正在创建…" : "创建卷"}
          </Button>
        </>
      }
    >
      <form id="docker-volume-form" onSubmit={submit} className="space-y-3 text-xs">
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">卷名称</span>
          <Input
            aria-label="卷名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="pgdata"
            disabled={create.isPending}
            className="font-mono"
            autoFocus
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">卷驱动</span>
          <Input
            aria-label="卷驱动"
            value={driver}
            onChange={(event) => setDriver(event.target.value)}
            placeholder="local"
            disabled={create.isPending}
            className="font-mono"
          />
        </label>
        <p className="text-[11px] leading-5 text-muted-foreground">默认使用 local 驱动，也可填写本机已安装的 Docker 卷驱动插件名称。</p>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </form>
    </Modal>
  );
}

export function DockerVolumes({ visible }: { visible: boolean }) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [removeFor, setRemoveFor] = useState<DockerVolume | null>(null);
  const volumes = useQuery({
    queryKey: ["docker", "volumes"],
    queryFn: dockerApi.volumes,
    retry: false,
    enabled: native && visible,
  });
  const remove = useMutation({
    mutationFn: (volume: DockerVolume) => dockerApi.removeVolume(volume.name),
    onSuccess: () => {
      toast.success("卷已删除");
      setRemoveFor(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("删除卷失败", { description: errorText(error) }),
  });
  const list = volumes.data ?? [];
  const stats = useMemo(() => ({
    total: list.length,
    inUse: list.filter((item) => item.inUse).length,
    size: list.reduce((total, item) => total + Math.max(0, item.size ?? 0), 0),
    knownSize: list.some((item) => item.size !== null && item.size !== undefined),
  }), [list]);
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return list;
    return list.filter((item) =>
      [item.name, item.driver, item.mountpoint, item.scope].some((value) => value.toLowerCase().includes(query)),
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
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "卷总数", value: stats.total },
            { label: "使用中", value: stats.inUse },
            { label: "已知占用空间", value: stats.knownSize ? formatBytes(stats.size) : "—" },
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
              aria-label="搜索卷"
              placeholder="按名称、驱动或挂载点搜索"
              className="h-9 pl-8"
            />
          </div>
          <Button variant="secondary" size="sm" disabled={!native || volumes.isFetching} onClick={() => void volumes.refetch()}>
            <RefreshCw className={cn("size-3.5", volumes.isFetching && "animate-spin")} />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />新建卷
          </Button>
        </div>

        {volumes.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <p className="break-all">无法读取 Docker 卷：{errorText(volumes.error)}</p>
            <Button variant="secondary" size="sm" onClick={() => void volumes.refetch()}>重试</Button>
          </div>
        ) : volumes.isLoading ? (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取数据卷…
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
            {list.length === 0 ? "当前 Docker 环境没有数据卷" : "没有匹配的数据卷，请调整搜索条件"}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-panel">
            <table className="w-full min-w-[920px] text-left text-xs">
              <thead className="bg-panel-subtle text-muted-foreground">
                <tr>
                  {["名称", "驱动", "大小", "使用状态", "挂载点", "创建时间", "操作"].map((title) => (
                    <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((volume) => (
                  <tr key={volume.name} className="border-t border-border align-top">
                    <td className="px-3 py-2.5 font-medium break-all">{volume.name}</td>
                    <td className="px-3 py-2.5 font-mono">{volume.driver}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                      {volume.size !== null && volume.size !== undefined ? formatBytes(Math.max(0, volume.size)) : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      {volume.inUse ? (
                        <span className="inline-flex rounded bg-success-soft px-1.5 py-0.5 text-[10px] font-medium text-success">
                          使用中{volume.refCount !== null && volume.refCount !== undefined ? ` · ${volume.refCount}` : ""}
                        </span>
                      ) : volume.refCount !== null && volume.refCount !== undefined ? (
                        <span className="inline-flex rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">未使用</span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] break-all text-muted-foreground">{volume.mountpoint || "—"}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{formatTime(volume.createdAt)}</td>
                    <td className="px-3 py-2.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`删除卷 ${volume.name}`}
                        disabled={volume.inUse}
                        title={volume.inUse ? "卷正在被容器使用，无法删除" : undefined}
                        onClick={() => setRemoveFor(volume)}
                      >
                        <Trash2 className="size-3" />删除
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="text-[11px] leading-5 text-muted-foreground">
          说明：正在被容器使用的数据卷无法删除；必须先停止并删除挂载该卷的容器。卷大小与引用数来自 Docker Engine 的卷使用统计。
        </p>
      </div>

      <CreateVolumeDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ConfirmDialog
        open={Boolean(removeFor)}
        onOpenChange={(open) => { if (!open) setRemoveFor(null); }}
        title="删除数据卷"
        description={removeFor ? `确定要删除数据卷 ${removeFor.name} 吗？卷内的数据将永久丢失，此操作无法撤销。` : ""}
        confirmText="确认删除"
        loading={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
