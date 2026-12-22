import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Boxes, Cable, Copy, FileUp, Folder, LoaderCircle, Plus, RefreshCw, Search, ShieldCheck, Trash2, Upload } from "lucide-react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { EmptyMessage, Field, ModulePanel, reportFailure, ServerSelector } from "./OperationsUi";
import { ops, type SshEndpoint, type Tunnel } from "./operations-api";
import { readMonitors, writeMonitors, type MonitorTarget } from "./saved-records";
import { monitorsChangedEvent } from "./profiles";

export function DockerWorkspace() {
  const containers = useQuery({ queryKey: ["operations", "docker"], queryFn: ops.containers, retry: false, enabled: isTauri() });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const logs = useQuery({ queryKey: ["operations", "docker", selectedId], queryFn: () => ops.logs(selectedId!), retry: false, enabled: selectedId !== null });
  return (
    <ModulePanel icon={Boxes} title="Docker 容器" actions={<Button disabled={containers.isFetching} onClick={() => void containers.refetch()}><RefreshCw className={cn("size-3.5", containers.isFetching && "animate-spin")} />读取容器</Button>}>
      {containers.isError ? <EmptyMessage>{String(containers.error)}</EmptyMessage> : containers.data?.length ? (
        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full min-w-[480px] text-left text-xs">
            <thead className="bg-panel-subtle text-muted-foreground">
              <tr>{["容器", "镜像", "状态", "端口", "操作"].map((item) => <th className="px-3 py-2.5 font-medium" key={item}>{item}</th>)}</tr>
            </thead>
            <tbody>
              {containers.data.map((container) => (
                <tr key={container.id} className="border-t border-border">
                  <td className="px-3 py-2">{container.names}</td>
                  <td className="px-3 py-2 font-mono">{container.image}</td>
                  <td className="px-3 py-2">{container.status}</td>
                  <td className="px-3 py-2 text-muted-foreground">{container.ports || "—"}</td>
                  <td className="px-3 py-2"><Button size="sm" onClick={() => setSelectedId(container.id)}>查看日志</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <EmptyMessage>{containers.isFetching ? "正在读取容器…" : containers.isSuccess ? "当前 Docker 环境没有容器" : "在桌面应用中通过 Docker Engine API 读取容器"}</EmptyMessage>}
      {selectedId && (
        <Modal open onOpenChange={(open) => { if (!open) setSelectedId(null); }} title="容器日志" description="最近 200 行" className="max-w-[780px]">
          <pre className="max-h-96 overflow-auto rounded bg-panel-subtle p-3 text-[11px] leading-5">{logs.isFetching ? "读取中…" : logs.isError ? String(logs.error) : logs.data || "没有日志"}</pre>
        </Modal>
      )}
    </ModulePanel>
  );
}

interface ServerOptions { servers: SshEndpoint[]; selectedId: string }

export function DeploymentWorkspace({ servers, selectedId }: ServerOptions) {
  const [serverId, setServerId] = useState(servers.find((server) => server.id === selectedId)?.id || servers[0]?.id || "");
  const [remoteDirectory, setRemoteDirectory] = useState("");
  const [localPath, setLocalPath] = useState("");
  const endpoint = servers.find((server) => server.id === serverId);
  const directory = remoteDirectory.trim();
  const upload = useMutation({
    mutationFn: (server: SshEndpoint) => ops.uploadFile(server, directory, localPath),
    onSuccess: () => toast.success("文件已上传到远端目录"),
    onError: reportFailure,
  });
  const session = useMutation({
    mutationFn: (server: SshEndpoint) => ops.openSession(server, "files", directory),
    onSuccess: () => toast.success("已打开站点目录的 SFTP 会话"),
    onError: reportFailure,
  });

  const chooseFile = async () => {
    if (!isTauri()) {
      toast.error("请在 YBox 桌面应用中选择本地文件");
      return;
    }
    try {
      const path = await openFile({ multiple: false, directory: false });
      if (typeof path === "string") setLocalPath(path);
    } catch (error) {
      reportFailure(error);
    }
  };

  return (
    <ModulePanel icon={Upload} title="通过 SFTP 部署文件">
      <div className="max-w-xl space-y-4 rounded-lg border border-border p-4">
        <ServerSelector servers={servers} selected={serverId} onSelect={setServerId} />
        <Field label="远程站点目录"><Input value={remoteDirectory} onChange={(event) => setRemoteDirectory(event.target.value)} placeholder="/var/www/site" /></Field>
        <div className="flex items-end gap-2">
          <Field label="本地文件" className="flex-1"><Input readOnly value={localPath} placeholder="选择要上传的文件" /></Field>
          <Button onClick={() => void chooseFile()}><Folder className="size-3.5" />选择文件</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="default" disabled={!endpoint || !directory || !localPath || upload.isPending} onClick={() => { if (endpoint) upload.mutate(endpoint); }}><FileUp className="size-3.5" />{upload.isPending ? "正在上传…" : "上传文件"}</Button>
          <Button disabled={!endpoint || !directory || session.isPending} onClick={() => { if (endpoint) session.mutate(endpoint); }}>打开远程目录</Button>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">同名文件会被替换。直接上传需要已验证的主机和可用于非交互登录的凭据。可在交互式 SFTP 会话中使用密码登录。</p>
      </div>
    </ModulePanel>
  );
}

export function MonitorWorkspace({ visible = true }: { visible?: boolean } = {}) {
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [targets, setTargets] = useState(readMonitors);
  const [url, setUrl] = useState("");
  const [pollingId, setPollingId] = useState<string | null>(null);
  useEffect(() => {
    const reload = () => setTargets(readMonitors());
    window.addEventListener(monitorsChangedEvent, reload);
    return () => window.removeEventListener(monitorsChangedEvent, reload);
  }, []);
  const save = async (entries: MonitorTarget[]) => {
    const stored = await writeMonitors(entries);
    if (!stored) {
      reportFailure(new Error("监控地址无法保存到本机。"));
      return false;
    }
    setTargets(entries);
    return true;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const value = new URL(url.trim());
      if (!["https:", "http:"].includes(value.protocol) || value.username || value.password) {
        throw new Error("请输入不含用户名和密码的 HTTP 或 HTTPS 地址");
      }
      if (targets.some((target) => target.url === value.href)) {
        toast.info("该地址已保存");
      } else if (await save([...targets, { id: crypto.randomUUID(), url: value.href, allowPrivate }])) {
        setAllowPrivate(false);
        setUrl("");
      }
    } catch (error) {
      reportFailure(error);
    }
  };

  return (
    <ModulePanel icon={Activity} title="网页状态检查">
      <form className="mb-4 flex max-w-xl items-end gap-2" onSubmit={add}>
        <Field label="监控地址" className="flex-1"><Input required type="url" placeholder="https://example.com" value={url} onChange={(event) => setUrl(event.target.value)} /></Field>
        <Button variant="default" type="submit"><Plus className="size-3.5" />添加地址</Button>
      </form>
      <label className="mb-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={allowPrivate} onChange={e => setAllowPrivate(e.target.checked)} />允许新地址访问本机和内网</label>
      {!targets.length && <EmptyMessage>添加地址后可检查 HTTP 状态和响应耗时</EmptyMessage>}
      {targets.length > 0 && (
        <>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {targets.map((target) => (
              <MonitorRow
                key={target.id}
                target={target}
                polling={pollingId === target.id}
                visible={visible}
                onToggle={() => setPollingId(pollingId === target.id ? null : target.id)}
                onRemove={() => {
                  void save(targets.filter(({ id }) => id !== target.id)).then((stored) => {
                    if (stored && pollingId === target.id) setPollingId(null);
                  });
                }}
              />
            ))}
          </ul>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">可在此页面对一个地址启用每分钟检查。离开页面后停止。</p>
        </>
      )}
    </ModulePanel>
  );
}

function MonitorRow({ target, polling, visible, onToggle, onRemove }: {
  target: MonitorTarget;
  polling: boolean;
  visible: boolean;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const pollingEnabled = polling && visible;
  const check = useQuery({
    queryKey: ["operations", "website", target.url, target.allowPrivate],
    queryFn: () => ops.website(target.url, target.allowPrivate),
    enabled: pollingEnabled,
    refetchInterval: pollingEnabled ? 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
      <div className="min-w-0">
        <p className="break-all font-medium">{target.url}</p>
        <p className="mt-1 break-words text-muted-foreground">
          {check.isError ? String(check.error) : check.data ? "HTTP " + check.data.statusCode + " · " + check.data.durationMs + " ms" : "未检查"}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button size="sm" onClick={() => void check.refetch()} disabled={check.isFetching}>{check.isFetching ? "检查中…" : "立即检查"}</Button>
        <Button size="sm" variant={polling ? "default" : "secondary"} disabled={!isTauri()} onClick={onToggle} aria-pressed={polling}>{polling ? "停止监控" : "开始监控"}</Button>
        <Button size="icon-sm" variant="danger-ghost" onClick={onRemove} aria-label={"移除 " + target.url}><Trash2 className="size-3.5" /></Button>
      </div>
    </li>
  );
}

export function CertificateWorkspace() {
  const [url, setUrl] = useState("");
  const inspection = useMutation({ mutationFn: ops.certificate });
  const result = inspection.data;
  return (
    <ModulePanel icon={ShieldCheck} title="HTTPS 证书检查">
      <form className="mb-4 flex max-w-xl items-end gap-2" onSubmit={(event) => { event.preventDefault(); inspection.mutate(url.trim()); }}>
        <Field label="HTTPS 地址" className="flex-1"><Input required type="url" placeholder="https://example.com" value={url} onChange={(event) => setUrl(event.target.value)} /></Field>
        <Button variant="default" type="submit" disabled={inspection.isPending}><Search className="size-3.5" />{inspection.isPending ? "正在检查…" : "检查证书"}</Button>
      </form>
      {inspection.isError ? <EmptyMessage>{String(inspection.error)}</EmptyMessage> : result ? (
        <dl className="divide-y divide-border rounded-lg border border-border">
          {[
            ["请求地址", inspection.variables],
            ["主题", result.subject],
            ["颁发者", result.issuer],
            ["生效时间", result.startsAt],
            ["到期时间", result.expiresAt],
          ].map(([label, value]) => <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 px-4 py-3 text-xs" key={label}><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{value || "—"}</dd></div>)}
        </dl>
      ) : <EmptyMessage>读取通过系统 TLS 校验的站点证书和到期时间</EmptyMessage>}
      <p className="mt-3 text-xs text-muted-foreground">证书详情由系统 curl 提供。</p>
    </ModulePanel>
  );
}

const tunnelKey = ["operations", "ssh-tunnels"];

const tunnelPresets = [
  { label: "HTTP 80", port: 80 },
  { label: "HTTPS 443", port: 443 },
  { label: "MySQL 3306", port: 3306 },
  { label: "PostgreSQL 5432", port: 5432 },
  { label: "Redis 6379", port: 6379 },
];

function parsePortNumber(value: string) {
  if (!/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

function isValidTunnelHost(value: string) {
  if (!value || value.length > 253 || value.startsWith("-")) return false;
  if (value.includes(":")) return /^[0-9a-fA-F:]+$/.test(value);
  return /^[A-Za-z0-9._-]+$/.test(value);
}

export function TunnelWorkspace({ servers, selectedId, visible = true }: ServerOptions & { visible?: boolean }) {
  const queryClient = useQueryClient();
  const [serverId, setServerId] = useState(servers.find((server) => server.id === selectedId)?.id || servers[0]?.id || "");
  const [localPort, setLocalPort] = useState("8080");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("80");
  const previousRef = useRef<Map<number, Tunnel>>(new Map());
  const stoppingRef = useRef<Set<number>>(new Set());
  const tunnels = useQuery({
    queryKey: tunnelKey,
    queryFn: ops.tunnels,
    retry: false,
    enabled: visible && isTauri(),
    refetchInterval: visible && isTauri() ? 4000 : false,
    refetchIntervalInBackground: false,
  });
  const endpoint = servers.find((server) => server.id === serverId);
  const localPortValue = parsePortNumber(localPort);
  const targetPortValue = parsePortNumber(targetPort);
  const trimmedHost = targetHost.trim();
  const localPortInvalid = localPortValue === null;
  const targetPortInvalid = targetPortValue === null;
  const hostInvalid = !isValidTunnelHost(trimmedHost);
  const runningPorts = useMemo(() => new Set((tunnels.data ?? []).map((tunnel) => tunnel.localPort)), [tunnels.data]);
  const duplicateLocalPort = localPortValue !== null && runningPorts.has(localPortValue);
  const validationErrors = [
    localPortInvalid ? "本地端口需为 1–65535 的整数" : "",
    targetPortInvalid ? "目标端口需为 1–65535 的整数" : "",
    hostInvalid ? "目标主机需为有效的主机名或 IP 地址（不含用户名）" : "",
  ].filter(Boolean);
  const canStart = Boolean(endpoint) && validationErrors.length === 0 && !duplicateLocalPort;

  useEffect(() => {
    if (!tunnels.data) return;
    const current = new Map(tunnels.data.map((tunnel) => [tunnel.localPort, tunnel]));
    for (const [port, previous] of previousRef.current) {
      if (!current.has(port) && !stoppingRef.current.has(port)) {
        toast.warning(`本地转发 127.0.0.1:${port} 已断开`, {
          description: `${previous.sshHost} → ${previous.targetHost}:${previous.targetPort}`,
        });
      }
    }
    for (const port of Array.from(stoppingRef.current)) {
      if (!current.has(port)) stoppingRef.current.delete(port);
    }
    previousRef.current = current;
  }, [tunnels.data]);

  const start = useMutation({
    mutationFn: ({ server, port, host, target }: { server: SshEndpoint; port: number; host: string; target: number }) =>
      ops.startTunnel(server, port, host, target),
    onSuccess: (tunnel) => {
      toast.success("SSH 本地转发已启动", {
        description: `127.0.0.1:${tunnel.localPort} → ${tunnel.targetHost}:${tunnel.targetPort}`,
      });
      queryClient.setQueryData<Tunnel[]>(tunnelKey, (current) => {
        const others = (current ?? []).filter((item) => item.localPort !== tunnel.localPort);
        return [...others, tunnel].sort((left, right) => left.localPort - right.localPort);
      });
      void queryClient.invalidateQueries({ queryKey: tunnelKey });
    },
    onError: reportFailure,
  });

  const stop = useMutation({
    mutationFn: (port: number) => {
      stoppingRef.current.add(port);
      return ops.stopTunnel(port);
    },
    onSuccess: (_data, port) => {
      queryClient.setQueryData<Tunnel[]>(tunnelKey, (current) => (current ?? []).filter((item) => item.localPort !== port));
      toast.success(`已停止本地转发 127.0.0.1:${port}`);
      void queryClient.invalidateQueries({ queryKey: tunnelKey });
    },
    onError: (error, port) => {
      stoppingRef.current.delete(port);
      reportFailure(error);
      void queryClient.invalidateQueries({ queryKey: tunnelKey });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!endpoint || !canStart || start.isPending || localPortValue === null || targetPortValue === null) return;
    start.mutate({ server: endpoint, port: localPortValue, host: trimmedHost, target: targetPortValue });
  };

  const copyLocalAddress = async (port: number) => {
    try {
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(`127.0.0.1:${port}`);
      toast.success(`已复制本地地址 127.0.0.1:${port}`);
    } catch (error) {
      reportFailure(error);
    }
  };

  return (
    <ModulePanel
      icon={Cable}
      title="SSH 本地端口转发"
      actions={
        <Button size="sm" variant="secondary" disabled={tunnels.isFetching} onClick={() => void tunnels.refetch()}>
          <RefreshCw className={cn("size-3.5", tunnels.isFetching && "animate-spin")} />刷新
        </Button>
      }
    >
      <form onSubmit={submit} className="max-w-xl space-y-4 rounded-lg border border-border p-4">
        <ServerSelector servers={servers} selected={serverId} onSelect={setServerId} />
        <div className="grid grid-cols-[1fr_1.5fr_1fr] gap-3">
          <Field label="本地端口">
            <Input
              inputMode="numeric"
              value={localPort}
              placeholder="8080"
              aria-invalid={localPortInvalid}
              className={cn(localPortInvalid && "border-danger focus:border-danger")}
              onChange={(event) => setLocalPort(event.target.value.replace(/\D/g, "").slice(0, 5))}
            />
          </Field>
          <Field label="目标主机">
            <Input
              value={targetHost}
              placeholder="127.0.0.1"
              aria-invalid={hostInvalid}
              className={cn(hostInvalid && "border-danger focus:border-danger")}
              onChange={(event) => setTargetHost(event.target.value)}
            />
          </Field>
          <Field label="目标端口">
            <Input
              inputMode="numeric"
              value={targetPort}
              placeholder="80"
              aria-invalid={targetPortInvalid}
              className={cn(targetPortInvalid && "border-danger focus:border-danger")}
              onChange={(event) => setTargetPort(event.target.value.replace(/\D/g, "").slice(0, 5))}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          <span>常用目标：</span>
          {tunnelPresets.map((preset) => (
            <button
              key={preset.port}
              type="button"
              aria-pressed={targetPortValue === preset.port}
              onClick={() => setTargetPort(String(preset.port))}
              className={cn(
                "rounded-lg border px-2.5 py-1 text-caption transition-colors",
                targetPortValue === preset.port
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-panel text-foreground hover:border-border-strong hover:bg-muted/60",
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
        {validationErrors.length > 0 && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
            {validationErrors.join("；")}
          </p>
        )}
        {duplicateLocalPort && (
          <p className="text-xs text-warning">本地端口 {localPortValue} 已有运行中的转发，请更换本地端口或先停止现有转发。</p>
        )}
        {endpoint && !localPortInvalid && !targetPortInvalid && !hostInvalid && (
          <p className="rounded-lg bg-panel-subtle px-3 py-2 text-xs leading-5 text-muted-foreground">
            启动后可在本机访问 <span className="font-mono text-foreground">127.0.0.1:{localPortValue}</span>，流量将经 {endpoint.name || endpoint.host} 转发至{" "}
            <span className="font-mono text-foreground">{trimmedHost}:{targetPortValue}</span>。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="default" type="submit" disabled={!canStart || start.isPending}>
            {start.isPending && <LoaderCircle className="size-3.5 animate-spin" />}
            {start.isPending ? "正在连接…" : "启动转发"}
          </Button>
          <span className="text-xs leading-5 text-muted-foreground">本地监听 127.0.0.1，目标地址以 SSH 服务器为准。需要已验证的主机和可用于非交互登录的凭据。</span>
        </div>
      </form>
      <div className="mt-6">
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold">
          运行中的转发
          {tunnels.data?.length ? (
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-micro tabular-nums text-muted-foreground">{tunnels.data.length}</span>
          ) : null}
        </h3>
        {tunnels.isError ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <span className="break-all">{String(tunnels.error)}</span>
            <Button size="sm" variant="secondary" disabled={tunnels.isFetching} onClick={() => void tunnels.refetch()}>重试</Button>
          </div>
        ) : tunnels.isLoading ? (
          <EmptyMessage>正在读取转发状态…</EmptyMessage>
        ) : tunnels.data?.length ? (
          <ul className="space-y-2">
            {tunnels.data.map((tunnel) => {
              const stopping = stop.isPending && stop.variables === tunnel.localPort;
              const server = servers.find((item) => item.host === tunnel.sshHost);
              const serverLabel = server?.name && server.name !== tunnel.sshHost ? `${server.name} · ${tunnel.sshHost}` : tunnel.sshHost;
              return (
                <li key={tunnel.localPort} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-panel px-4 py-3 text-xs">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-success-soft px-2 py-0.5 text-micro font-medium text-success">
                        <span className="size-1.5 rounded-full bg-success" />运行中
                      </span>
                      <span className="break-all font-mono font-medium">127.0.0.1:{tunnel.localPort} → {tunnel.targetHost}:{tunnel.targetPort}</span>
                    </div>
                    <p className="text-caption text-muted-foreground">SSH 服务器：{serverLabel}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`复制本地地址 127.0.0.1:${tunnel.localPort}`}
                      title="复制本地地址"
                      onClick={() => void copyLocalAddress(tunnel.localPort)}
                    >
                      <Copy className="size-3.5" />复制地址
                    </Button>
                    <Button size="sm" disabled={stopping} onClick={() => stop.mutate(tunnel.localPort)}>
                      {stopping && <LoaderCircle className="size-3.5 animate-spin" />}
                      {stopping ? "正在停止…" : "停止"}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyMessage>暂无运行中的转发。填写上方参数并点击「启动转发」后，会在这里显示运行状态。</EmptyMessage>
        )}
      </div>
    </ModulePanel>
  );
}
