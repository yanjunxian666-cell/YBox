import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, LoaderCircle, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { dockerApi, type DockerNetwork } from "./docker-api";
import { errorText, formatTime, shortId } from "./utils";

const builtinNetworks = new Set(["bridge", "host", "none"]);
const drivers = ["bridge", "overlay", "macvlan", "ipvlan"] as const;

function CreateNetworkDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [driver, setDriver] = useState<string>("bridge");
  const [subnet, setSubnet] = useState("");
  const [internal, setInternal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => dockerApi.createNetwork({
      name: name.trim(),
      driver,
      internal,
      subnet: subnet.trim() || undefined,
    }),
    onSuccess: () => {
      toast.success(`网络 ${name.trim()} 已创建`);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
      onOpenChange(false);
    },
    onError: (reason) => {
      setError(errorText(reason));
      toast.error("创建网络失败", { description: errorText(reason) });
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
      title="新建网络"
      description="创建一个 Docker 网络，可指定驱动、子网与是否隔离外网。"
      className="max-w-[520px]"
      footer={
        <>
          <Button variant="ghost" disabled={create.isPending} onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="submit" form="docker-network-form" disabled={create.isPending || !name.trim()}>
            {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {create.isPending ? "正在创建…" : "创建网络"}
          </Button>
        </>
      }
    >
      <form id="docker-network-form" onSubmit={submit} className="space-y-3 text-xs">
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">网络名称</span>
          <Input
            aria-label="网络名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="app_net"
            disabled={create.isPending}
            className="font-mono"
            autoFocus
          />
        </label>
        <div className="grid gap-3 min-[480px]:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">驱动</span>
            <Select
              aria-label="网络驱动"
              value={driver}
              onChange={(event) => setDriver(event.target.value)}
              disabled={create.isPending}
              className="w-full"
            >
              {drivers.map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">子网（可选）</span>
            <Input
              aria-label="子网"
              value={subnet}
              onChange={(event) => setSubnet(event.target.value)}
              placeholder="172.30.0.0/16"
              disabled={create.isPending}
              className="font-mono"
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-muted-foreground">
          <input
            type="checkbox"
            checked={internal}
            onChange={(event) => setInternal(event.target.checked)}
            disabled={create.isPending}
            className="size-3.5 accent-primary"
          />
          内部网络（禁止外部访问）
        </label>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </form>
    </Modal>
  );
}

function NetworkDetailDialog({
  network,
  onOpenChange,
}: {
  network: DockerNetwork | null;
  onOpenChange: (open: boolean) => void;
}) {
  const detail = useQuery({
    queryKey: ["docker", "network", network?.id ?? ""],
    queryFn: () => dockerApi.network(network!.id),
    enabled: Boolean(network),
    retry: false,
  });
  const rows: Array<[string, string]> = detail.data
    ? [
      ["网络名称", detail.data.name || "—"],
      ["网络 ID", detail.data.id || "—"],
      ["驱动", detail.data.driver || "—"],
      ["范围", detail.data.scope || "—"],
      ["内部网络", detail.data.internal ? "是" : "否"],
      ["可手动连接", detail.data.attachable ? "是" : "否"],
      ["IPv6", detail.data.ipv6 ? "已启用" : "未启用"],
      ["创建时间", formatTime(detail.data.created)],
      ["Compose 项目", detail.data.composeProject || "—"],
    ]
    : [];

  return (
    <Modal
      open={Boolean(network)}
      onOpenChange={onOpenChange}
      title="网络详情"
      description={network?.name}
      className="max-w-[680px]"
    >
      {detail.isLoading ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />正在读取网络详情…
        </p>
      ) : detail.isError ? (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">
          读取网络详情失败：{errorText(detail.error)}
        </p>
      ) : detail.data ? (
        <div className="space-y-4 text-xs">
          <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border bg-panel-subtle p-3 min-[520px]:grid-cols-[auto_minmax(0,1fr)]">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 font-mono break-all">{value}</dd>
              </div>
            ))}
          </dl>
          <section>
            <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">IPAM 配置</h3>
            {detail.data.ipam.length ? (
              <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px]">
                {detail.data.ipam.map((config, index) => (
                  <p key={`${config.subnet}-${config.gateway}-${index}`} className="break-all">
                    子网 {config.subnet || "—"} · 网关 {config.gateway || "—"}
                  </p>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">无 IPAM 配置</p>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">关联容器</h3>
            {detail.data.containers.length ? (
              <div className="overflow-x-auto rounded-lg border border-border bg-panel-subtle">
                <table className="w-full min-w-[520px] text-left text-[11px]">
                  <thead className="text-muted-foreground">
                    <tr>
                      {["容器", "IPv4", "IPv6", "MAC 地址", "端点 ID"].map((title) => (
                        <th key={title} className="px-3 py-2 font-medium">{title}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.data.containers.map((container) => (
                      <tr key={container.id} className="border-t border-border align-top">
                        <td className="px-3 py-2">
                          <span className="block font-medium">{container.name || "—"}</span>
                          <span className="block font-mono text-[10px] text-muted-foreground" title={container.id}>{shortId(container.id)}</span>
                        </td>
                        <td className="px-3 py-2 font-mono break-all">{container.ipv4Address || "—"}</td>
                        <td className="px-3 py-2 font-mono break-all">{container.ipv6Address || "—"}</td>
                        <td className="px-3 py-2 font-mono break-all">{container.macAddress || "—"}</td>
                        <td className="px-3 py-2 font-mono break-all">{container.endpointId || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-2 text-muted-foreground">当前没有容器连接到该网络</p>
            )}
          </section>
          {detail.data.labels.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">标签</h3>
              <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px]">
                {detail.data.labels.map(([key, value]) => (
                  <p key={key} className="break-all">{key}: {value}</p>
                ))}
              </div>
            </section>
          )}
          {detail.data.options.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-semibold text-muted-foreground">驱动选项</h3>
              <div className="space-y-1 rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px]">
                {detail.data.options.map(([key, value]) => (
                  <p key={key} className="break-all">{key}: {value}</p>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

export function DockerNetworks({ visible }: { visible: boolean }) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [pruneOpen, setPruneOpen] = useState(false);
  const [removeFor, setRemoveFor] = useState<DockerNetwork | null>(null);
  const [detailFor, setDetailFor] = useState<DockerNetwork | null>(null);
  const networks = useQuery({
    queryKey: ["docker", "networks"],
    queryFn: dockerApi.networks,
    retry: false,
    enabled: native && visible,
    refetchInterval: visible && native ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const remove = useMutation({
    mutationFn: (network: DockerNetwork) => dockerApi.removeNetwork(network.id),
    onSuccess: () => {
      toast.success("网络已删除");
      setRemoveFor(null);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("删除网络失败", { description: errorText(error) }),
  });
  const prune = useMutation({
    mutationFn: () => dockerApi.prune(false, false, { networks: true }),
    onSuccess: (report) => {
      toast.success(report || "已清理未使用网络");
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
    },
    onError: (error) => toast.error("清理网络失败", { description: errorText(error) }),
  });
  const list = networks.data ?? [];
  const stats = useMemo(() => ({
    total: list.length,
    custom: list.filter((item) => !builtinNetworks.has(item.name)).length,
    internal: list.filter((item) => item.internal).length,
  }), [list]);
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const keywords = query ? query.split(/\s+/) : [];
    if (!keywords.length) return list;
    return list.filter((item) => {
      const haystack = [item.id, item.name, item.driver, item.scope, item.subnet, item.gateway, ...item.containers]
        .join(" ")
        .toLowerCase();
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
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "网络总数", value: stats.total },
            { label: "自定义网络", value: stats.custom },
            { label: "内部网络", value: stats.internal },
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
              aria-label="搜索网络"
              placeholder="按名称、驱动、子网或关联容器搜索"
              className="h-9 pl-8"
            />
          </div>
          <Button variant="secondary" size="sm" disabled={!native || networks.isFetching} onClick={() => void networks.refetch()}>
            <RefreshCw className={cn("size-3.5", networks.isFetching && "animate-spin")} />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />新建网络
          </Button>
          <Button
            variant="secondary"
            size="sm"
            aria-label="清理未使用网络"
            title="删除所有未被容器使用的网络"
            disabled={!native || prune.isPending}
            onClick={() => setPruneOpen(true)}
          >
            {prune.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}清理未使用
          </Button>
        </div>

        {networks.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <p className="break-all">无法读取 Docker 网络：{errorText(networks.error)}</p>
            <Button variant="secondary" size="sm" onClick={() => void networks.refetch()}>重试</Button>
          </div>
        ) : networks.isLoading ? (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取网络…
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
            {list.length === 0 ? "当前 Docker 环境没有网络" : "没有匹配的网络，请调整搜索条件"}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-panel">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="bg-panel-subtle text-muted-foreground">
                <tr>
                  {["名称", "驱动", "范围", "子网 / 网关", "关联容器", "创建时间", "操作"].map((title) => (
                    <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((network) => {
                  const builtin = builtinNetworks.has(network.name);
                  return (
                    <tr key={network.id} className="border-t border-border align-top">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium">{network.name}</span>
                          {builtin && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">内置</span>}
                          {network.internal && <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] text-warning">内部</span>}
                          {network.ipv6 && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">IPv6</span>}
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground" title={network.id}>{shortId(network.id)}</p>
                      </td>
                      <td className="px-3 py-2.5 font-mono">{network.driver}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{network.scope || "—"}</td>
                      <td className="px-3 py-2.5 font-mono break-all">
                        {network.subnet || "—"}
                        {network.gateway && <span className="block text-[10px] text-muted-foreground">网关 {network.gateway}</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        {network.containerCount > 0 ? (
                          <span title={network.containers.join(", ")}>{network.containerCount} 个容器</span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{formatTime(network.created)}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`查看网络 ${network.name} 的详情`}
                            onClick={() => setDetailFor(network)}
                          >
                            <Info className="size-3" />详情
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`删除网络 ${network.name}`}
                            disabled={builtin}
                            title={builtin ? "内置网络不可删除" : undefined}
                            onClick={() => setRemoveFor(network)}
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
          说明：内置网络 bridge、host、none 不可删除；存在关联容器或活动端点的网络需要先断开容器后才能删除。
        </p>
      </div>

      <CreateNetworkDialog open={createOpen} onOpenChange={setCreateOpen} />
      <NetworkDetailDialog network={detailFor} onOpenChange={(open) => { if (!open) setDetailFor(null); }} />
      <ConfirmDialog
        open={Boolean(removeFor)}
        onOpenChange={(open) => { if (!open) setRemoveFor(null); }}
        title="删除网络"
        description={removeFor ? `确定要删除网络 ${removeFor.name} 吗？此操作无法撤销。` : ""}
        confirmText="确认删除"
        loading={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
      <ConfirmDialog
        open={pruneOpen}
        onOpenChange={setPruneOpen}
        title="清理未使用网络"
        description="确定要清理所有未被容器使用的网络吗？内置网络与仍被容器或活动端点使用的网络不会被删除。"
        confirmText="确认清理"
        loading={prune.isPending}
        onConfirm={() => {
          prune.mutate(undefined, { onSettled: () => setPruneOpen(false) });
        }}
      />
    </div>
  );
}
