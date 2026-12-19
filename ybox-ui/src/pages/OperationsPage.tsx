import { lazy, Suspense, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation } from "@tanstack/react-query";
import { Folder, Plus, Search, Server, SquareTerminal, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ServerEditor } from "../components/operations/ServerEditor";
import {
  createProfile,
  normalizeProfile,
  profileKey,
  protocols,
  supportsFiles,
  type Profile,
  type Protocol,
} from "../components/operations/profiles";
import { cn } from "../lib/utils";
import { ops, readSavedList, type RemoteMode, type SshEndpoint } from "../components/operations/operations-api";
import { reportFailure } from "../components/operations/OperationsUi";
import {
  CertificateWorkspace,
  DeploymentWorkspace,
  DockerWorkspace,
  MonitorWorkspace,
  TunnelWorkspace,
} from "../components/operations/OperationPanes";

import type { SessionTab } from "../components/operations/EmbeddedTerminal";
const EmbeddedTerminal = lazy(() => import("../components/operations/EmbeddedTerminal"));

const modules = [
  { id: "servers", label: "服务器" },
  { id: "docker", label: "Docker" },
  { id: "deploy", label: "网站部署" },
  { id: "monitor", label: "网页监控" },
  { id: "certificates", label: "SSL 证书" },
  { id: "tunnels", label: "内网穿透" },
] as const;

export type OperationsTab = (typeof modules)[number]["id"];

export function OperationsPage({
  initialTab = "servers",
  visible = true,
  tab,
  onTabChange,
}: {
  initialTab?: OperationsTab;
  visible?: boolean;
  tab?: OperationsTab;
  onTabChange?: (tab: OperationsTab) => void;
} = {}) {
  const [servers, setServers] = useState(() => readSavedList<SshEndpoint>(profileKey).map(normalizeProfile));
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<Profile | null>(null);
  const ssh = servers.filter((s) => s.protocol === "ssh");
  const updateServers = async (entries: Profile[], old?: string, next?: string) => {
    try {
      localStorage.setItem(profileKey, JSON.stringify(entries));
    } catch (error) {
      if (next && next !== old) await ops.forget(next).catch(reportFailure);
      throw error;
    }
    setServers(entries);
    if (old && old !== next) await ops.forget(old).catch(reportFailure);
  };
  const saveServer = async (next: Profile) => {
    const previous = servers.find((s) => s.id === next.id);
    await updateServers(
      previous ? servers.map((s) => (s.id === next.id ? next : s)) : [...servers, next],
      previous?.credential,
      next.credential,
    );
    setSelectedId(next.id);
    setDraft(null);
  };

  return (
    <Tabs.Root
      {...(tab
        ? { value: tab, onValueChange: (value) => onTabChange?.(value as OperationsTab) }
        : { defaultValue: initialTab })}
      className="flex h-full min-h-0 flex-col bg-panel"
      aria-label="运维"
    >
      <Tabs.List
        className="flex min-h-11 shrink-0 items-stretch gap-6 overflow-x-auto border-b border-border px-5"
        aria-label="运维功能"
      >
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
      <Tabs.Content forceMount value="servers" className="hidden min-h-0 flex-1 data-[state=active]:flex">
        <ServerWorkspace
          servers={servers}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onEdit={setDraft}
          onDelete={(endpoint) => {
            void updateServers(
              servers.filter(({ id }) => id !== endpoint.id),
              endpoint.credential,
            )
              .then(() => setSelectedId(""))
              .catch(reportFailure);
          }}
        />
      </Tabs.Content>
      <Tabs.Content value="docker" className="min-h-0 flex-1 overflow-auto">
        <DockerWorkspace />
      </Tabs.Content>
      <Tabs.Content value="deploy" className="min-h-0 flex-1 overflow-auto">
        <DeploymentWorkspace servers={ssh.filter(supportsFiles)} selectedId={selectedId} />
      </Tabs.Content>
      <Tabs.Content value="monitor" className="min-h-0 flex-1 overflow-auto">
        {visible && <MonitorWorkspace />}
      </Tabs.Content>
      <Tabs.Content value="certificates" className="min-h-0 flex-1 overflow-auto">
        <CertificateWorkspace />
      </Tabs.Content>
      <Tabs.Content value="tunnels" className="min-h-0 flex-1 overflow-auto">
        <TunnelWorkspace servers={ssh} selectedId={selectedId} />
      </Tabs.Content>
      {draft && <ServerEditor draft={draft} onClose={() => setDraft(null)} onSave={saveServer} />}
    </Tabs.Root>
  );
}

function ServerWorkspace({
  servers,
  selectedId,
  onSelect,
  onEdit,
  onDelete,
}: {
  servers: Profile[];
  selectedId: string;
  onSelect: (id: string) => void;
  onEdit: (endpoint: Profile) => void;
  onDelete: (endpoint: Profile) => void;
}) {
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<RemoteMode>("terminal");
  const [sessions, setSessions] = useState<SessionTab[]>([]);
  const [active, activate] = useState("");
  const [record, setRecord] = useState(false);
  const term = filter.trim().toLowerCase();
  const visible = servers.filter((server) =>
    [server.name, server.host, server.username, server.note, protocols[server.protocol]].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );
  const selected = servers.find((server) => server.id === selectedId);
  const session = useMutation({
    mutationFn: (endpoint: Profile) => ops.openSession(endpoint, supportsFiles(endpoint) ? mode : "terminal"),
    onSuccess: () => toast.success("已启动系统客户端"),
    onError: reportFailure,
  });

  const start = (endpoint: Profile, requested = mode, recording = record, replace = "") => {
    if (endpoint.protocol === "rdp") {
      session.mutate(endpoint);
      return;
    }
    if (!replace && sessions.length >= 12) {
      toast.error("最多同时打开 12 个终端");
      return;
    }
    const next: SessionTab = {
      id: crypto.randomUUID(),
      endpoint,
      mode: supportsFiles(endpoint) ? requested : "terminal",
      record: recording,
    };
    setSessions((previous) =>
      replace ? previous.map((item) => (item.id === replace ? next : item)) : [...previous, next],
    );
    activate(next.id);
    setRecord(false);
  };
  const close = (id: string) => {
    const rest = sessions.filter((item) => item.id !== id);
    setSessions(rest);
    if (active === id) {
      const next = rest.at(-1);
      activate(next?.id ?? "");
      if (next) onSelect(next.endpoint.id);
    }
  };
  return (
    <>
      <aside className="flex w-[210px] shrink-0 flex-col border-r border-border">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-2 left-2 size-3 text-muted-foreground" />
            <Input
              className="h-7 pl-6"
              aria-label="搜索服务器连接"
              placeholder="搜索连接"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
          <Menu.Root>
            <Menu.Trigger asChild>
              <Button size="sm" variant="ghost">
                <Plus className="size-3.5" />
                新建
              </Button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                align="start"
                sideOffset={4}
                className="z-50 min-w-36 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg"
              >
                {(Object.keys(protocols) as Protocol[]).map((key) => (
                  <Menu.Item
                    key={key}
                    className="cursor-pointer rounded-md px-3 py-2 outline-none data-[highlighted]:bg-muted"
                    onSelect={() => {
                      activate("");
                      setRecord(false);
                      onEdit(createProfile(key));
                    }}
                  >
                    {protocols[key]}
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto p-2">
          {!servers.length && (
            <button
              type="button"
              onClick={() => onEdit(createProfile("ssh"))}
              className="mt-6 w-full rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-4 text-xs text-muted-foreground hover:text-foreground"
            >
              新建 SSH 连接
            </button>
          )}
          {servers.length > 0 && !visible.length && (
            <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的连接</p>
          )}
          {visible.map((server) => (
            <button
              key={server.id}
              type="button"
              onClick={() => {
                if (selectedId !== server.id) setRecord(false);
                onSelect(server.id);
                activate("");
              }}
              onDoubleClick={() => start(server, mode, selectedId === server.id && record)}
              aria-pressed={selectedId === server.id}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted",
                selectedId === server.id && "bg-muted",
              )}
            >
              <Server
                style={{ color: server.color || undefined }}
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">{server.name}</span>
                <span className="block truncate font-mono text-[10px] text-muted-foreground">
                  {protocols[server.protocol]} · {server.host}
                  {server.protocol !== "serial" && ":" + server.port}
                </span>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {!!sessions.length && (
          <div
            className="flex shrink-0 items-center overflow-x-auto border-b border-border bg-panel-subtle text-xs"
            aria-label="终端会话"
          >
            <button
              className={cn(
                "shrink-0 border-b-2 border-transparent px-4 py-3",
                !active && "border-primary bg-panel",
              )}
              onClick={() => activate("")}
            >
              连接详情
            </button>
            {sessions.map((item) => (
              <div
                key={item.id}
                className={cn(
                  "flex shrink-0 items-center gap-2 border-b-2 border-transparent pr-2",
                  active === item.id && "border-primary bg-panel",
                )}
              >
                <button
                  className="flex max-w-52 items-center gap-2 py-3 pl-3"
                  ref={(el) => {
                    if (el && item.id === active) el.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }}
                  aria-pressed={item.id === active}
                  onClick={() => {
                    activate(item.id);
                    onSelect(item.endpoint.id);
                    setRecord(false);
                  }}
                >
                  {item.mode === "files" ? <Folder size={14} /> : <SquareTerminal size={14} />}
                  <span className="truncate">{item.endpoint.name}</span>
                </button>
                <button
                  aria-label={"关闭会话 " + item.endpoint.name}
                  className="rounded p-1 text-muted-foreground hover:bg-muted"
                  onClick={() => close(item.id)}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
        {sessions.map((item) => (
          <Suspense
            key={item.id}
            fallback={active === item.id ? <div className="p-5 text-xs">正在加载终端…</div> : null}
          >
            <EmbeddedTerminal
              tab={item}
              active={active === item.id}
              onRestart={() => {
                const server = servers.find((s) => s.id === item.endpoint.id);
                if (server) start(server, item.mode, false, item.id);
                else toast.error("连接已删除");
              }}
            />
          </Suspense>
        ))}
        {!active && (
          <>
            <div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3">
              <span className="truncate text-xs text-muted-foreground">
                {selected ? selected.name : "选择服务器连接"}
              </span>
              {(!selected || supportsFiles(selected)) && (
                <div
                  className="flex overflow-hidden rounded-lg border border-border"
                  role="group"
                  aria-label="远程操作模式"
                >
                  {(
                    [
                      { value: "terminal", icon: SquareTerminal, label: "终端" },
                      { value: "files", icon: Folder, label: "文件" },
                    ] as const
                  ).map(({ value, label, icon: Icon }) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setMode(value)}
                      aria-pressed={mode === value}
                      className={cn(
                        "flex h-7 items-center gap-1.5 px-3 text-xs text-muted-foreground",
                        mode === value && "bg-primary text-primary-foreground",
                      )}
                    >
                      <Icon className="size-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="m-3 mt-2 flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto rounded-lg border border-dashed border-border p-5 text-center">
              {mode === "terminal" || (selected && !supportsFiles(selected)) ? (
                <SquareTerminal className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} />
              ) : (
                <Folder className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} />
              )}
              {selected ? (
                <>
                  <h2 className="text-sm font-semibold">{selected.name}</h2>
                  <p className="mt-1.5 max-w-full break-all font-mono text-xs text-muted-foreground">
                    {["ssh", "tunnel"].includes(selected.protocol) && selected.username + "@"}
                    {selected.host} · {selected.protocol === "serial" ? selected.baud + " baud" : selected.port}
                  </p>
                  {selected.note && <p className="mt-2 max-w-full break-all text-xs">{selected.note}</p>}
                  {selected.expires && (
                    <p className="mt-2 text-xs text-muted-foreground">到期时间 {selected.expires}</p>
                  )}
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <Button variant="default" disabled={session.isPending} onClick={() => start(selected)}>
                      {selected.protocol !== "ssh"
                        ? "启动 " + protocols[selected.protocol]
                        : mode === "terminal" || !supportsFiles(selected)
                          ? "打开 SSH 终端"
                          : "打开 SFTP 会话"}
                    </Button>
                    {selected.protocol !== "rdp" && (
                      <Button disabled={session.isPending} onClick={() => session.mutate(selected)}>
                        系统窗口打开
                      </Button>
                    )}
                    <Button onClick={() => onEdit(selected)}>编辑连接</Button>
                    <Button
                      variant="danger-ghost"
                      onClick={() => {
                        if (sessions.some((item) => item.endpoint.id === selected.id))
                          return toast.error("请先关闭此连接的会话标签");
                        onDelete(selected);
                      }}
                      title="删除已保存的连接"
                      aria-label="删除已保存的连接"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  {selected.protocol !== "rdp" && (
                    <label className="mt-5 flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} />
                      录制本次内置终端输出
                    </label>
                  )}
                  {record && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      输出可能含敏感信息，将以明文写入本机 YBox 日志目录。
                    </p>
                  )}
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    {selected.protocol === "tunnel"
                      ? "保持会话开启，断开或关闭标签即可停止转发。"
                      : "双击左侧连接也可启动客户端。"}
                  </p>
                </>
              ) : (
                <div>
                  <h2 className="mb-2 text-sm font-semibold">远程终端</h2>
                  <p className="text-xs text-muted-foreground">
                    {servers.length ? "点击左侧连接，开始远程操作" : "添加 SSH 连接后打开远程终端或 SFTP"}
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
