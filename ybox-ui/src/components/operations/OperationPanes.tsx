import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Boxes, Cable, FileUp, Folder, Plus, RefreshCw, Search, ShieldCheck, Trash2, Upload } from "lucide-react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { cn } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { EmptyMessage, Field, ModulePanel, reportFailure, ServerSelector } from "./OperationsUi";
import { ops, readSavedList, type SshEndpoint } from "./operations-api";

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
      ) : <EmptyMessage>{containers.isFetching ? "正在读取容器…" : containers.isSuccess ? "当前 Docker 环境没有容器" : "在桌面应用中使用系统 Docker CLI 读取容器"}</EmptyMessage>}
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

interface MonitorTarget { id: string; url: string; allowPrivate?: boolean }

export function MonitorWorkspace() {
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [targets, setTargets] = useState(() => readSavedList<MonitorTarget>("ybox.ops.monitors"));
  const [url, setUrl] = useState("");
  const [pollingId, setPollingId] = useState<string | null>(null);
  const save = (entries: MonitorTarget[]) => {
    try {
      localStorage.setItem("ybox.ops.monitors", JSON.stringify(entries));
      setTargets(entries);
      return true;
    } catch (error) {
      reportFailure(error);
      return false;
    }
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    try {
      const value = new URL(url.trim());
      if (!["https:", "http:"].includes(value.protocol) || value.username || value.password) {
        throw new Error("请输入不含用户名和密码的 HTTP 或 HTTPS 地址");
      }
      if (targets.some((target) => target.url === value.href)) {
        toast.info("该地址已保存");
      } else if (save([...targets, { id: crypto.randomUUID(), url: value.href, allowPrivate }])) {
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
                onToggle={() => setPollingId(pollingId === target.id ? null : target.id)}
                onRemove={() => {
                  if (save(targets.filter(({ id }) => id !== target.id)) && pollingId === target.id) setPollingId(null);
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

function MonitorRow({ target, polling, onToggle, onRemove }: {
  target: MonitorTarget;
  polling: boolean;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const check = useQuery({
    queryKey: ["operations", "website", target.url, target.allowPrivate],
    queryFn: () => ops.website(target.url, target.allowPrivate),
    enabled: polling,
    refetchInterval: polling ? 60_000 : false,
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

export function TunnelWorkspace({ servers, selectedId }: ServerOptions) {
  const queryClient = useQueryClient();
  const [serverId, setServerId] = useState(servers.find((server) => server.id === selectedId)?.id || servers[0]?.id || "");
  const [localPort, setLocalPort] = useState("8080");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("80");
  const tunnels = useQuery({ queryKey: tunnelKey, queryFn: ops.tunnels, retry: false, enabled: isTauri(), refetchInterval: 4000 });
  const endpoint = servers.find((server) => server.id === serverId);
  const syncList = () => void queryClient.invalidateQueries({ queryKey: tunnelKey });
  const start = useMutation({
    mutationFn: (server: SshEndpoint) => ops.startTunnel(server, Number(localPort), targetHost.trim(), Number(targetPort)),
    onSuccess: () => { toast.success("SSH 本地转发已启动"); syncList(); },
    onError: reportFailure,
  });
  const stop = useMutation({ mutationFn: ops.stopTunnel, onSuccess: syncList, onError: reportFailure });
  return (
    <ModulePanel icon={Cable} title="SSH 本地端口转发">
      <form onSubmit={(event) => { event.preventDefault(); if (endpoint) start.mutate(endpoint); }} className="max-w-xl space-y-4 rounded-lg border border-border p-4">
        <ServerSelector servers={servers} selected={serverId} onSelect={setServerId} />
        <div className="grid grid-cols-[1fr_1.5fr_1fr] gap-3">
          <Field label="本地端口"><Input required type="number" min={1} max={65535} value={localPort} onChange={(event) => setLocalPort(event.target.value)} /></Field>
          <Field label="目标主机"><Input required value={targetHost} onChange={(event) => setTargetHost(event.target.value)} /></Field>
          <Field label="目标端口"><Input required type="number" min={1} max={65535} value={targetPort} onChange={(event) => setTargetPort(event.target.value)} /></Field>
        </div>
        <Button variant="default" type="submit" disabled={!endpoint || start.isPending}>{start.isPending ? "正在连接…" : "启动转发"}</Button>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">本地监听 127.0.0.1，目标地址以 SSH 服务器为准。需要已验证的主机和可用于非交互登录的凭据。</p>
      </form>
      <h3 className="mt-6 mb-2 text-xs font-semibold">运行中的转发</h3>
      {tunnels.isError ? <EmptyMessage>{String(tunnels.error)}</EmptyMessage> : tunnels.data?.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {tunnels.data.map((tunnel) => (
            <li key={tunnel.localPort} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
              <span className="break-all font-mono">127.0.0.1:{tunnel.localPort} → {tunnel.targetHost}:{tunnel.targetPort} <span className="text-muted-foreground">· {tunnel.sshHost}</span></span>
              <Button size="sm" disabled={stop.isPending} onClick={() => stop.mutate(tunnel.localPort)}>停止</Button>
            </li>
          ))}
        </ul>
      ) : <EmptyMessage>暂无运行中的转发</EmptyMessage>}
    </ModulePanel>
  );
}
