import { useState, type FormEvent } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation } from "@tanstack/react-query";
import { Folder, Plus, Search, Server, SquareTerminal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { cn } from "../lib/utils";
import { ops, readSavedList, type RemoteMode, type SshEndpoint } from "../components/operations/operations-api";
import { Field, reportFailure } from "../components/operations/OperationsUi";
import {
  CertificateWorkspace, DeploymentWorkspace, DockerWorkspace, MonitorWorkspace, TunnelWorkspace,
} from "../components/operations/OperationPanes";

const modules = [
  { id: "servers", label: "服务器" },
  { id: "docker", label: "Docker" },
  { id: "deploy", label: "网站部署" },
  { id: "monitor", label: "网页监控" },
  { id: "certificates", label: "SSL 证书" },
  { id: "tunnels", label: "内网穿透" },
] as const;

const serverDefaults = { id: "", name: "", host: "", port: 22, username: "" };

export type OperationsTab = (typeof modules)[number]["id"];

export function OperationsPage({ initialTab = "servers", visible = true, tab, onTabChange }: {
  initialTab?: OperationsTab;
  visible?: boolean;
  tab?: OperationsTab;
  onTabChange?: (tab: OperationsTab) => void;
} = {}) {
  const [servers, setServers] = useState(() => readSavedList<SshEndpoint>("ybox.ops.servers"));
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SshEndpoint | null>(null);
  const updateServers = (entries: SshEndpoint[]) => {
    try {
      localStorage.setItem("ybox.ops.servers", JSON.stringify(entries));
      setServers(entries);
      return true;
    } catch (error) {
      reportFailure(error);
      return false;
    }
  };
  const saveServer = (endpoint: SshEndpoint) => {
    const next = { ...endpoint, id: endpoint.id || crypto.randomUUID() };
    const entries = endpoint.id
      ? servers.map((server) => server.id === endpoint.id ? next : server)
      : [...servers, next];
    if (updateServers(entries)) {
      setSelectedId(next.id);
      setDraft(null);
    }
  };

  return (
    <Tabs.Root
      {...(tab
        ? { value: tab, onValueChange: (value) => onTabChange?.(value as OperationsTab) }
        : { defaultValue: initialTab })}
      className="flex h-full min-h-0 flex-col bg-panel"
      aria-label="运维"
    >
      <Tabs.List className="flex min-h-11 shrink-0 items-stretch gap-6 overflow-x-auto border-b border-border px-5" aria-label="运维功能">
        {modules.map(({ id, label }) => (
          <Tabs.Trigger
            value={id}
            key={id}
            className="shrink-0 border-b-2 border-transparent px-1 text-xs text-muted-foreground hover:text-foreground data-[state=active]:border-foreground data-[state=active]:font-semibold data-[state=active]:text-foreground"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value="servers" className="min-h-0 flex-1 data-[state=active]:flex">
        <ServerWorkspace
          servers={servers}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onEdit={setDraft}
          onDelete={(endpoint) => {
            if (updateServers(servers.filter(({ id }) => id !== endpoint.id))) setSelectedId("");
          }}
        />
      </Tabs.Content>
      <Tabs.Content value="docker" className="min-h-0 flex-1 overflow-auto"><DockerWorkspace /></Tabs.Content>
      <Tabs.Content value="deploy" className="min-h-0 flex-1 overflow-auto"><DeploymentWorkspace servers={servers} selectedId={selectedId} /></Tabs.Content>
      <Tabs.Content value="monitor" className="min-h-0 flex-1 overflow-auto">{visible && <MonitorWorkspace />}</Tabs.Content>
      <Tabs.Content value="certificates" className="min-h-0 flex-1 overflow-auto"><CertificateWorkspace /></Tabs.Content>
      <Tabs.Content value="tunnels" className="min-h-0 flex-1 overflow-auto"><TunnelWorkspace servers={servers} selectedId={selectedId} /></Tabs.Content>
      {draft && <ServerEditor draft={draft} onChange={setDraft} onSave={saveServer} />}
    </Tabs.Root>
  );
}

function ServerWorkspace({ servers, selectedId, onSelect, onEdit, onDelete }: {
  servers: SshEndpoint[];
  selectedId: string;
  onSelect: (id: string) => void;
  onEdit: (endpoint: SshEndpoint) => void;
  onDelete: (endpoint: SshEndpoint) => void;
}) {
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<RemoteMode>("terminal");
  const term = filter.trim().toLowerCase();
  const visible = servers.filter((server) => [server.name, server.host, server.username].some((value) => value.toLowerCase().includes(term)));
  const selected = servers.find((server) => server.id === selectedId);
  const session = useMutation({
    mutationFn: (endpoint: SshEndpoint) => ops.openSession(endpoint, mode),
    onSuccess: () => toast.success("已打开系统终端窗口"),
    onError: reportFailure,
  });

  return (
    <>
      <aside className="flex w-[210px] shrink-0 flex-col border-r border-border">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-2 left-2 size-3 text-muted-foreground" />
            <Input className="h-7 pl-6" aria-label="搜索服务器连接" placeholder="搜索连接" value={filter} onChange={(event) => setFilter(event.target.value)} />
          </div>
          <Button variant="ghost" size="sm" onClick={() => onEdit(serverDefaults)}>
            <Plus className="size-3.5" />新建
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto p-2">
          {!servers.length && (
            <button type="button" onClick={() => onEdit(serverDefaults)} className="mt-6 w-full rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-4 text-xs text-muted-foreground hover:text-foreground">
              新建 SSH 连接
            </button>
          )}
          {servers.length > 0 && !visible.length && <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的连接</p>}
          {visible.map((server) => (
            <button
              key={server.id}
              type="button"
              onClick={() => onSelect(server.id)}
              onDoubleClick={() => session.mutate(server)}
              aria-pressed={selectedId === server.id}
              className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted", selectedId === server.id && "bg-muted")}
            >
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">{server.name}</span>
                <span className="block truncate font-mono text-[10px] text-muted-foreground">{server.host}:{server.port}</span>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3">
          <span className="truncate text-xs text-muted-foreground">{selected ? selected.name : "选择服务器连接"}</span>
          <div className="flex overflow-hidden rounded-lg border border-border" role="group" aria-label="远程操作模式">
            {([{ value: "terminal", icon: SquareTerminal, label: "终端" }, { value: "files", icon: Folder, label: "文件" }] as const).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                aria-pressed={mode === value}
                className={cn("flex h-7 items-center gap-1.5 px-3 text-xs text-muted-foreground", mode === value && "bg-primary text-primary-foreground")}
              >
                <Icon className="size-3.5" />{label}
              </button>
            ))}
          </div>
        </div>
        <div className="m-3 mt-2 flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto rounded-lg border border-dashed border-border p-5 text-center">
          {mode === "terminal" ? <SquareTerminal className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} /> : <Folder className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} />}
          {selected ? (
            <>
              <h2 className="text-sm font-semibold">{selected.name}</h2>
              <p className="mt-1.5 max-w-full break-all font-mono text-xs text-muted-foreground">{selected.username}@{selected.host}:{selected.port}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button variant="default" disabled={session.isPending} onClick={() => session.mutate(selected)}>
                  {mode === "terminal" ? "打开 SSH 终端" : "打开 SFTP 会话"}
                </Button>
                <Button onClick={() => onEdit(selected)}>编辑连接</Button>
                <Button variant="danger-ghost" onClick={() => onDelete(selected)} title="删除已保存的连接" aria-label="删除已保存的连接">
                  <Trash2 className="size-4" />
                </Button>
              </div>
              <p className="mt-3 text-[11px] text-muted-foreground">在系统终端中验证主机身份并登录。</p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">{servers.length ? "点击左侧连接，开始远程操作" : "添加 SSH 连接后打开远程终端或 SFTP"}</p>
          )}
        </div>
      </div>
    </>
  );
}

function ServerEditor({ draft, onChange, onSave }: {
  draft: SshEndpoint;
  onChange: (endpoint: SshEndpoint | null) => void;
  onSave: (endpoint: SshEndpoint) => void;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const host = draft.host.trim();
    const username = draft.username.trim();
    if (!host || !username || host.startsWith("-") || !/^[\w.:-]+$/.test(host) || !/^[\w.-]+$/.test(username)) {
      toast.error("请输入有效的主机名和 SSH 用户名");
      return;
    }
    onSave({ ...draft, name: draft.name.trim() || host, host, username });
  };
  return (
    <Modal open onOpenChange={(open) => { if (!open) onChange(null); }} title={draft.id ? "编辑服务器连接" : "新建服务器连接"}
      description="使用系统 OpenSSH 登录。YBox 仅保存连接配置。"
      className="max-w-[510px]"
      footer={<><Button onClick={() => onChange(null)}>取消</Button><Button variant="default" type="submit" form="ssh-endpoint-editor">保存</Button></>}
    >
      <form id="ssh-endpoint-editor" onSubmit={submit} className="grid grid-cols-[minmax(0,1fr)_90px] gap-4">
        <Field label="连接名称" className="col-span-2"><Input value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} placeholder="例如 开发服务器" /></Field>
        <Field label="主机"><Input required value={draft.host} onChange={(event) => onChange({ ...draft, host: event.target.value })} placeholder="server.example.com" /></Field>
        <Field label="端口"><Input required type="number" min={1} max={65535} value={draft.port || ""} onChange={(event) => onChange({ ...draft, port: Number(event.target.value) })} /></Field>
        <Field label="用户名" className="col-span-2"><Input required value={draft.username} onChange={(event) => onChange({ ...draft, username: event.target.value })} autoComplete="off" /></Field>
      </form>
    </Modal>
  );
}
